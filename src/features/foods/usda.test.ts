/**
 * USDA text search goes through ConjureOS's usda-proxy and says when it did
 * not answer (conjureos-fitness#70).
 *
 * Before this, the app called api.nal.usda.gov itself on the shared DEMO_KEY
 * (30 requests an hour per IP, shared with everyone else on that key) and
 * turned every failure into an empty list, so a rate-limited search told the
 * person the food did not exist.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FoodItem } from "../../types";
import { offerAgain, searchText } from "./usda";

const PROXY = "https://proj.supabase.co/functions/v1/usda-proxy";

const BANANA = {
  fdcId: 1105314,
  description: "BANANAS, RAW",
  dataType: "SR Legacy",
  foodNutrients: [
    { nutrientName: "Energy", unitName: "KCAL", value: 89 },
    { nutrientName: "Protein", value: 1.1 },
    { nutrientName: "Total lipid (fat)", value: 0.3 },
    { nutrientName: "Carbohydrate, by difference", value: 22.8 },
  ],
};

/** Shipped source, tests excluded, by path relative to this folder. */
const SHIPPED = import.meta.glob(["../../**/*.{ts,tsx}", "!../../**/*.test.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const fetchMock = vi.fn();
const host = globalThis as unknown as { window?: { __conjureos?: unknown } };

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  host.window = { __conjureos: { env: { usdaProxyUrl: PROXY } } };
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete host.window;
});

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("USDA search", () => {
  it("asks ConjureOS's usda-proxy, with no key of its own", async () => {
    fetchMock.mockResolvedValue(ok({ foods: [BANANA] }));
    const foods = await searchText("banana", 5);

    expect(foods.map((f) => f.name)).toEqual(["Bananas, Raw"]);
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(`${url.origin}${url.pathname}`).toBe(PROXY);
    expect(url.searchParams.get("query")).toBe("banana");
    expect(url.searchParams.has("api_key")).toBe(false);
  });

  it("reports a rate-limited search instead of finding nothing", async () => {
    fetchMock.mockResolvedValue(new Response('{"error":"OVER_RATE_LIMIT"}', { status: 429 }));
    await expect(searchText("banana", 5)).rejects.toMatchObject({ provider: "usda", status: 429 });
  });

  it("reports a proxy it could not reach", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(searchText("banana", 5)).rejects.toMatchObject({ provider: "usda" });
  });

  it("reports a build that has nowhere to send the search, without calling USDA", async () => {
    host.window = { __conjureos: {} };
    vi.stubEnv("VITE_SUPABASE_URL", "");
    await expect(searchText("banana", 5)).rejects.toMatchObject({ provider: "usda" });
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("falls back to the build's own project when the host names no proxy", async () => {
    host.window = { __conjureos: {} };
    vi.stubEnv("VITE_SUPABASE_URL", "https://build.supabase.co");
    fetchMock.mockResolvedValue(ok({ foods: [] }));
    await searchText("banana", 5);
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(`${url.origin}${url.pathname}`).toBe("https://build.supabase.co/functions/v1/usda-proxy");
    vi.unstubAllEnvs();
  });

  it("treats a search the caller cancelled as no answer wanted, not a failure", async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(searchText("banana", 5, controller.signal)).resolves.toEqual([]);
  });

  it("ships no USDA key and no direct call to USDA", () => {
    const offenders = Object.entries(SHIPPED)
      .filter(([, text]) => /DEMO_KEY|VITE_USDA_API_KEY|api\.nal\.usda\.gov/.test(text))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
    expect(Object.keys(SHIPPED).filter((p) => /usda/.test(p))).toEqual(["./usda.ts"]);
  });
});

/** A nutrient row as USDA sends it. */
const n = (nutrientName: string, unitName: string, value: number) => ({ nutrientName, unitName, value });
const macroRows = (protein: number, carbs: number, fat: number) => [
  n("Protein", "G", protein),
  n("Carbohydrate, by difference", "G", carbs),
  n("Total lipid (fat)", "G", fat),
];
const one = async (food: Record<string, unknown>): Promise<FoodItem> => {
  fetchMock.mockResolvedValue(ok({ foods: [{ fdcId: 1, description: "Food", ...food }] }));
  return (await searchText("food", 5))[0]!;
};

describe("USDA calories (bug hunt D8 H1)", () => {
  it("takes the kcal row wherever it comes, never the kilojoules", async () => {
    // The real "Bananas, raw": kJ first.
    const banana = await one({
      foodNutrients: [n("Energy", "kJ", 371), n("Energy", "KCAL", 89), ...macroRows(1.09, 22.8, 0.33)],
    });
    expect(banana.perServing.calories).toBe(89);
    const overripe = await one({ foodNutrients: [n("Energy", "KCAL", 85), n("Energy", "kJ", 357)] });
    expect(overripe.perServing.calories).toBe(85);
  });

  it("reads the Atwater row newer foods carry instead", async () => {
    const f = await one({
      foodNutrients: [n("Energy (Atwater General Factors)", "KCAL", 100), ...macroRows(16.7, 2.2, 2.6)],
    });
    expect(f.perServing.calories).toBe(100);
  });

  it("works it out from the macros when there is no kcal row", async () => {
    const f = await one({ foodNutrients: [n("Energy", "kJ", 460), ...macroRows(22, 0, 2)] });
    expect(f.perServing.calories).toBe(106);
    expect(f.caloriesUnknown).toBeUndefined();
  });

  it("says calories are not known when a macro is missing too, never a plain 0", async () => {
    const f = await one({ foodNutrients: [n("Protein", "G", 22)] });
    expect(f.caloriesUnknown).toBe(true);
    const label = await one({ servingSize: 30, servingSizeUnit: "g", labelNutrients: { protein: { value: 5 } } });
    expect(label.caloriesUnknown).toBe(true);
  });

  it("keeps a real 0", async () => {
    const f = await one({ foodNutrients: [n("Energy", "KCAL", 0), ...macroRows(0, 0, 0.1)] });
    expect(f.perServing.calories).toBe(0);
    expect(f.caloriesUnknown).toBeUndefined();
  });
});

describe("a USDA food offered again from the diary (bug hunt D8 H1)", () => {
  const old = (calories: number, protein: number, carbs: number, fat: number): FoodItem => ({
    id: "1",
    source: "usda",
    name: "Food",
    perServing: { calories, protein, carbs, fat },
    servingSize: "100 g",
  });

  it("turns saved kilojoules into calories and fills in a saved 0", () => {
    expect(offerAgain(old(371, 1, 23, 0))!.perServing.calories).toBe(89);
    expect(offerAgain(old(1160, 11, 53, 2))!.perServing.calories).toBe(277);
    expect(offerAgain(old(0, 22, 0, 2))!.perServing.calories).toBe(106);
  });

  it("leaves right numbers alone, high-fibre ones included", () => {
    for (const f of [old(89, 1, 23, 0), old(216, 16, 65, 4), old(884, 0, 0, 100)]) {
      expect(offerAgain(f)).toBe(f);
    }
  });

  it("drops one that fits neither", () => {
    expect(offerAgain(old(346, 0, 3, 0))).toBeNull();
    expect(offerAgain(old(0, 0, 0, 0))).toBeNull();
  });

  // Health review 7: right figures that look like kJ, because no macro holds them.
  it("does not guess at alcohol, whose calories are in none of the macros", () => {
    for (const [name, calories, carbs] of [["Alcoholic Beverage", 85, 3], ["Alcoholic Beverage", 231, 0], ["Vanilla extract", 288, 13], ["Alcoholic Beverage", 0, 3]] as const) {
      expect(offerAgain({ ...old(calories, 0, carbs, 0), name })).toBeNull();
    }
  });

  it("trusts foods read since, and other people's foods", async () => {
    const wine = await one({ foodNutrients: [n("Energy", "KCAL", 83), ...macroRows(0.1, 2.7, 0)] });
    expect(offerAgain(wine)).toBe(wine);
    const mine = { ...old(900, 1, 1, 1), source: "custom" as const };
    expect(offerAgain(mine)).toBe(mine);
  });
});

describe("USDA names (bug hunt D8 H17)", () => {
  it("keeps the whole description and shows the brand", async () => {
    expect((await one({ description: "Rice, white, cooked", foodNutrients: [n("Energy", "KCAL", 97)] })).name).toBe(
      "Rice, white, cooked",
    );
    const egg = await one({
      description: "EGG",
      brandName: "SNICKERS",
      brandOwner: "Mars Chocolate North America LLC",
      foodNutrients: [n("Energy", "KCAL", 513)],
    });
    expect(egg).toMatchObject({ name: "Egg", brand: "Snickers" });
    const spread = await one({
      description: "BANANA",
      brandName: "BETTER'N PEANUT BUTTER",
      foodNutrients: [n("Energy", "KCAL", 312)],
    });
    expect(spread.brand).toBe("Better'n Peanut Butter");
    const owner = await one({
      description: "X",
      brandOwner: "Riviana Foods Inc.",
      foodNutrients: [n("Energy", "KCAL", 370)],
    });
    expect(owner.brand).toBe("Riviana Foods Inc.");
  });
});
