/**
 * USDA FoodData Central provider: generic whole foods ("banana", "chicken
 * breast", "white rice") where Open Food Facts skews toward branded packages.
 * Branded entries carry per-serving label nutrients; Foundation/SR Legacy
 * entries are per-100g, which we expose as a "100 g" serving the user can
 * scale.
 *
 * Searches go through ConjureOS's `usda-proxy` edge function, never to USDA
 * directly (conjureos-fitness#70). The proxy holds the FoodData Central key as
 * a server secret (`USDA_API_KEY`), so no key ships in this bundle and the
 * quota is the platform's to manage, instead of USDA's shared demo key at 30
 * requests an hour per IP. It passes USDA's search JSON and status through
 * unchanged, so a USDA 429 arrives here as a 429.
 *
 * A search that gets no answer throws `ProviderUnavailableError`; `[]` means
 * USDA answered and had nothing.
 *
 * Docs: https://fdc.nal.usda.gov/api-guide.html
 */

import type { FoodItem, Macros } from "../../types";
import { ProviderUnavailableError, SEARCH_TIMEOUT_MS, withTimeout } from "./http";

declare global {
  interface ConjureosBridge {
    /** Per-deploy values the host hands every app. */
    env?: {
      /** This deploy's usda-proxy, e.g. `https://<ref>.supabase.co/functions/v1/usda-proxy`. */
      usdaProxyUrl?: string;
    };
  }
}

const PROXY_PATH = "/functions/v1/usda-proxy";

/**
 * Where a USDA search goes: the proxy the host names for the deploy the app is
 * running in, else the one on the project this build was made for, else
 * nowhere (an unconfigured build, which the search reports).
 */
export function usdaProxyUrl(): string {
  const fromHost =
    typeof window !== "undefined" ? window.__conjureos?.env?.usdaProxyUrl : undefined;
  if (typeof fromHost === "string" && fromHost.trim()) return fromHost.trim();
  const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  return base ? `${base.replace(/\/+$/, "")}${PROXY_PATH}` : "";
}

interface FdcNutrient {
  nutrientName?: string;
  /** "KCAL", "kJ", "G"... Energy comes in both of the first two. */
  unitName?: string;
  value?: number;
}
interface FdcLabelNutrients {
  calories?: { value?: number };
  protein?: { value?: number };
  carbohydrates?: { value?: number };
  fat?: { value?: number };
}
interface FdcFood {
  fdcId: number;
  description?: string;
  brandName?: string;
  brandOwner?: string;
  dataType?: string;
  servingSize?: number;
  servingSizeUnit?: string;
  foodNutrients?: FdcNutrient[];
  labelNutrients?: FdcLabelNutrients;
}

const known = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const num = (v: unknown): number => (known(v) ? v : 0);

/** Calories from the macros: 4 a gram of protein or carbs, 9 a gram of fat. */
const fromMacros = (m: Omit<Macros, "calories">): number => 4 * m.protein + 4 * m.carbs + 9 * m.fat;

/**
 * Macros per 100 g. USDA lists "Energy" twice, in kcal and in kJ and in either
 * order, so the unit decides. Newer foods carry only an "Atwater" energy row.
 * With neither, all three macros give the figure; short of that `calories` is
 * null, never 0.
 */
function per100g(nutrients: FdcNutrient[] = []): Omit<Macros, "calories"> & { calories: number | null } {
  const find = (name: string, kcal = false): number | undefined =>
    nutrients.find(
      (n) => n.nutrientName === name && known(n.value) && (!kcal || n.unitName?.toUpperCase() === "KCAL"),
    )?.value;
  const protein = find("Protein");
  const fat = find("Total lipid (fat)");
  const carbs = find("Carbohydrate, by difference");
  const macros = { protein: num(protein), carbs: num(carbs), fat: num(fat) };
  const calories =
    find("Energy", true) ??
    find("Energy (Atwater Specific Factors)", true) ??
    find("Energy (Atwater General Factors)", true) ??
    (known(protein) && known(fat) && known(carbs) ? fromMacros(macros) : null);
  return { calories, ...macros };
}

function toFoodItem(f: FdcFood): FoodItem | null {
  const name = (f.description ?? "").trim();
  if (!name) return null;
  const brand = (f.brandName ?? "").trim() || (f.brandOwner ?? "").trim();

  // Branded label nutrients are already per labelled serving.
  const l = f.servingSize ? f.labelNutrients : undefined;
  const macros = l
    ? {
        calories: known(l.calories?.value)
          ? l.calories.value
          : known(l.protein?.value) && known(l.carbohydrates?.value) && known(l.fat?.value)
            ? fromMacros({ protein: l.protein.value, carbs: l.carbohydrates.value, fat: l.fat.value })
            : null,
        protein: num(l.protein?.value),
        carbs: num(l.carbohydrates?.value),
        fat: num(l.fat?.value),
      }
    : per100g(f.foodNutrients);
  // Nothing at all on file: not a food anyone can log.
  if (macros.calories === null && macros.protein === 0 && macros.carbs === 0 && macros.fat === 0) return null;

  const grams = !l || (f.servingSizeUnit ?? "g").toLowerCase() === "g";
  return {
    id: String(f.fdcId),
    source: "usda",
    name: readable(name),
    ...(brand ? { brand: readable(brand) } : {}),
    perServing: {
      calories: Math.round(macros.calories ?? 0),
      protein: Math.round(macros.protein),
      carbs: Math.round(macros.carbs),
      fat: Math.round(macros.fat),
    },
    ...(macros.calories === null ? { caloriesUnknown: true as const } : {}),
    servingSize: l ? `${f.servingSize} ${f.servingSizeUnit ?? "g"}` : "100 g",
    ...(grams ? { servingGrams: l ? f.servingSize : 100 } : {}),
    provenance: { sourceTag: USDA_KCAL },
  };
}

/** The whole description, since "raw" and "cooked" come after the comma. Only
 *  ALL CAPS is recased. */
function readable(s: string): string {
  if (s !== s.toUpperCase()) return s.charAt(0).toUpperCase() + s.slice(1);
  return s.toLowerCase().replace(/(^|[\s(/&-])(\p{L})/gu, (_, gap: string, c: string) => gap + c.toUpperCase());
}

/**
 * Marks a USDA food read since calories were told from kilojoules. Ones saved
 * before carry no mark and may hold kJ, or 0, as their calories.
 */
const USDA_KCAL = "usda";

/**
 * A food out of the diary, fit to be offered again. A USDA food saved without
 * the mark is checked against its own macros: kJ are turned into calories, a 0
 * is filled in, and one that fits neither is not offered (null). The diary
 * entry itself is never touched.
 */
export function offerAgain(food: FoodItem): FoodItem | null {
  if (food.source !== "usda" || food.provenance?.sourceTag === USDA_KCAL) return food;
  // Alcohol's calories are in none of the three macros, so a right figure and a
  // kJ one cannot be told apart. A new search gives the right one.
  if (/^(alcoholic|vanilla extract)/i.test(food.name)) return null;
  const { calories } = food.perServing;
  const expected = fromMacros(food.perServing);
  const withCalories = (n: number): FoodItem => ({
    ...food,
    perServing: { ...food.perServing, calories: Math.round(n) },
  });
  // Rounded macros and fibre make 4/4/9 loose, so only a wide miss counts.
  const fits = (n: number) => n <= expected * 1.5 + 20;
  if (calories === 0) return expected > 0 ? withCalories(expected) : null;
  if (fits(calories)) return food;
  const kcal = calories / 4.184;
  return fits(kcal) && kcal >= expected * 0.5 ? withCalories(kcal) : null;
}

/** Search USDA FoodData Central. Strong on whole/generic foods, weak on
 *  branded items (Open Food Facts covers those). Throws
 *  `ProviderUnavailableError` when USDA did not answer; resolves `[]` when it
 *  answered with nothing, or when the caller cancelled. */
export async function searchText(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<FoodItem[]> {
  const q = query.trim();
  if (!q) return [];
  let url: URL;
  try {
    url = new URL(usdaProxyUrl());
  } catch {
    // No proxy named and no project in this build: nowhere to ask.
    throw new ProviderUnavailableError("usda");
  }
  url.searchParams.set("query", q);
  url.searchParams.set("pageSize", String(Math.min(limit, 25)));
  url.searchParams.set("dataType", "Foundation,SR Legacy,Branded");
  let json: { foods?: FdcFood[] };
  try {
    const resp = await fetch(url.toString(), { signal: withTimeout(signal, SEARCH_TIMEOUT_MS) });
    // 429 is the key's hourly quota; anything else not ok is a refusal too.
    if (!resp.ok) throw new ProviderUnavailableError("usda", resp.status);
    json = (await resp.json()) as { foods?: FdcFood[] };
  } catch (err) {
    // A newer keystroke cancelled this search: nobody is waiting for it.
    if (signal?.aborted) return [];
    // Offline, timed out, refused, or an answer that was not JSON.
    if (err instanceof ProviderUnavailableError) throw err;
    throw new ProviderUnavailableError("usda");
  }
  const out: FoodItem[] = [];
  for (const f of json.foods ?? []) {
    const item = toFoodItem(f);
    if (item) out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
