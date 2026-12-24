/**
 * Unified food lookup across providers.
 *
 *   - Text search fans out to Open Food Facts (branded) AND USDA (whole foods)
 *     in parallel, interleaving results so the list isn't dominated by one
 *     source. Either provider failing is non-fatal: we return what we got,
 *     and name the provider that did not answer so the screen can say so.
 *     Each provider's answer is remembered for ten minutes, and Add food asks
 *     only once the query has settled, because USDA's quota is one key shared
 *     across the platform (conjureos-fitness#70).
 *   - Barcode lookup tries Conjure Health DB FIRST (server-side, which itself
 *     falls through to OFF + backfills our DB on hit), then OFF directly as a
 *     fallback for the DEMO / offline / unconfigured cases. Caches positive
 *     hits to the app's VFS so the same pantry items don't re-roundtrip.
 */

import type { FoodItem } from "../../types";
import { removeFile, vfs, writeJsonOrThrow } from "../../bridge/vfs";
import { newId } from "../../data/id";
import { persist } from "../../data/saveFailure";
import * as off from "./openFoodFacts";
import * as usda from "./usda";
import * as conjure from "./conjureHealthDb";
import { replaceCustomFood, searchCustomFoods } from "./customFoods";
import { LookupUnansweredError, type SearchProvider } from "./http";

const CACHE_PATH = "food-cache.json";
const CACHE_VERSION = 2 as const;

interface BarcodeCache {
  v: typeof CACHE_VERSION;
  // barcode -> FoodItem, or null when every database answered and none knew it.
  entries: Record<string, FoodItem | null>;
  /** Set once `entries` holds only what the note on `readCache` allows. */
  checked?: true;
  /**
   * The user's own corrected foods, from the "Looks wrong" flow, under every
   * key `correctionKeys` gives for the food each one replaces.
   *
   * Kept apart from `entries` and consulted ahead of it because these are the
   * only numbers in the cache the user vouched for personally. They must
   * outlive any provider refresh: a correction we push to the community DB is
   * not served until it is approved, and the next lookup brings the bad
   * upstream figures back. So this copy is what makes a fix stick for the
   * person who made it, whatever the server decides to do with it.
   */
  corrections?: Record<string, FoodItem>;
}

/**
 * The food file as it is now. Read every time and never kept in memory: another
 * open copy of the app or another device changes it too, and what they deleted
 * or corrected must not come back from here.
 *
 * Older versions also kept a null for a lookup that got no answer, and a food
 * at 0 calories when the database had no figure for it. Neither can be told
 * from the real thing afterwards, so both are forgotten once and asked again.
 *
 * Throws when the file is there and cannot be read.
 */
async function readCache(): Promise<BarcodeCache> {
  const empty: BarcodeCache = { v: CACHE_VERSION, entries: {}, checked: true };
  if (!(await vfs.exists(CACHE_PATH))) return empty;
  const text = await vfs.read(CACHE_PATH);
  let loaded: BarcodeCache;
  try {
    loaded = JSON.parse(text) as BarcodeCache;
  } catch {
    return empty;
  }
  if (loaded?.v !== CACHE_VERSION || typeof loaded.entries !== "object") return empty;
  if (!loaded.checked) {
    for (const [code, food] of Object.entries(loaded.entries)) {
      if (!food || !food.perServing.calories) delete loaded.entries[code];
    }
    loaded.checked = true;
  }
  return loaded;
}

/** The same for a lookup, which goes on without what it cannot read. */
const loadCache = (): Promise<BarcodeCache> =>
  readCache().catch(() => ({ v: CACHE_VERSION, entries: {}, checked: true }));

let turn: Promise<unknown> = Promise.resolve();

/** Changes to the food file, one at a time. */
function inTurn(run: () => Promise<void>): Promise<void> {
  const mine = turn.then(run);
  turn = mine.catch(() => {});
  return mine;
}

/** Lay one change on the food file as it is now. */
const changeCache = (change: (c: BarcodeCache) => void): Promise<void> =>
  inTurn(async () => {
    const c = await readCache();
    change(c);
    await writeJsonOrThrow(CACHE_PATH, c);
  });

/** Keep a barcode's answer. Best effort: it can be looked up again. */
const rememberBarcode = (code: string, food: FoodItem | null): Promise<void> =>
  changeCache((c) => {
    c.entries[code] = food;
  }).catch(() => {});

/**
 * Resolve a barcode to a food across every provider, newest cache first.
 *
 * Order: the VFS cache (including remembered misses, so a repeat scan of an
 * unknown item doesn't re-roundtrip), then the Conjure Health DB, then Open
 * Food Facts directly. Null means both answered and neither knows it. Throws
 * `LookupUnansweredError` when one of them did not answer and the other had
 * nothing; that is not remembered, so the next try asks again.
 */
export async function lookupBarcode(barcode: string, signal?: AbortSignal): Promise<FoodItem | null> {
  const code = barcode.replace(/\D/g, "");
  if (!code) return null;

  const c = await loadCache();
  const fixed = c.corrections?.[code];
  if (fixed) return fixed;
  if (Object.prototype.hasOwnProperty.call(c.entries, code)) {
    return c.entries[code] ?? null;
  }

  // The Conjure Health DB first (the Edge Function itself checks OFF and
  // backfills on a hit), then OFF directly: for a build with no database, one
  // that did not answer, and a barcode ours holds but does not serve.
  let unanswered = false;
  for (const provider of [conjure, off]) {
    try {
      const food = await provider.lookupBarcode(code, signal);
      if (!food) continue;
      await rememberBarcode(code, food);
      return food;
    } catch {
      unanswered = true;
    }
  }
  if (unanswered) throw new LookupUnansweredError(code);
  await rememberBarcode(code, null);
  return null;
}

/** A food as it reads on screen: same name, brand, serving and numbers. */
export function literalKey(f: FoodItem): string {
  const p = f.perServing;
  return [
    f.name.trim().toLowerCase(),
    (f.brand ?? "").trim().toLowerCase(),
    f.servingSize.trim().toLowerCase(),
    Math.round(p.calories),
    Math.round(p.protein),
    Math.round(p.carbs),
    Math.round(p.fat),
  ].join("|");
}

/**
 * Forget every food looked up, here and on disk. The user's own corrections
 * stay unless they are to go too: they are not history.
 */
export async function forgetFoods(withCorrections = false): Promise<void> {
  answers.clear();
  await inTurn(async () => {
    const corrections = withCorrections ? undefined : (await readCache()).corrections;
    if (!corrections) return removeFile(CACHE_PATH);
    await writeJsonOrThrow(CACHE_PATH, { v: CACHE_VERSION, entries: {}, checked: true, corrections });
  });
}

const digits = (barcode: string | undefined) => (barcode ?? "").replace(/\D/g, "");

/** Every way a food comes back: scanned, searched, or out of the diary. */
const correctionKeys = (f: FoodItem): string[] =>
  [digits(f.barcode), `${f.source}:${f.id}`, `as:${literalKey(f)}`].filter(Boolean);

/**
 * Keep the user's corrected version of `wrong` and use it from now on, and
 * return it. Foods without a barcode are kept by who listed them and under
 * what id (bug hunt D8 H19).
 *
 * This is separate from `contribute()`, which offers the same correction to
 * everyone else and may be queued or refused. One person fixing their own
 * pantry must not depend on that.
 */
export async function rememberCorrection(wrong: FoodItem, fixed: FoodItem): Promise<FoodItem> {
  // The numbers are the user's now, so the food is too.
  const own = wrong.source === "custom";
  const mine: FoodItem = { ...fixed, id: own ? wrong.id : newId(), source: "custom" };
  // One they typed in themselves is changed where it is saved, so a new name
  // is searchable.
  if (own) await replaceCustomFood(mine);
  await persist(
    "your correction",
    changeCache((c) => {
      const corrections = { ...(c.corrections ?? {}) };
      // Correcting a correction replaces it wherever it stood in.
      for (const [key, food] of Object.entries(corrections)) {
        if (food.id === wrong.id && food.source === wrong.source) corrections[key] = mine;
      }
      for (const key of [...correctionKeys(wrong), digits(fixed.barcode)]) {
        if (key) corrections[key] = mine;
      }
      c.corrections = corrections;
      // Drop any stale provider answer for the same code so there is one truth.
      delete c.entries[digits(mine.barcode)];
    }),
  );
  return mine;
}

/** The user's corrected version of a food, or the food itself. */
export async function loadCorrections(): Promise<(f: FoodItem) => FoodItem> {
  const { corrections = {} } = await loadCache();
  return (f) => {
    const key = correctionKeys(f).find((k) => Object.prototype.hasOwnProperty.call(corrections, k));
    return key ? corrections[key]! : f;
  };
}

/**
 * The same for a food out of the diary, matched only as it was logged, since a
 * logged food can have been edited by hand. Null when the corrected serving
 * differs, because the logged amount no longer means the same.
 */
export async function correctionsAsLogged(): Promise<(f: FoodItem) => FoodItem | null> {
  const { corrections = {} } = await loadCache();
  return (f) => {
    const fixed = corrections[`as:${literalKey(f)}`];
    if (!fixed) return f;
    return fixed.servingSize === f.servingSize ? fixed : null;
  };
}

/** Each food once, by its first place in the list. */
const unique = (foods: FoodItem[]): FoodItem[] =>
  foods.filter((f, i) => foods.findIndex((o) => o.id === f.id && o.source === f.source) === i);

/**
 * Weighted merge that front-loads `primary`, taking `pw` from it for every `sw`
 * from `secondary`. Used to bias results toward USDA (a US database) over Open
 * Food Facts' noisy global catalog, while still surfacing OFF's branded items.
 * Leftovers from either list are appended once the other runs dry.
 */
function mergeUsFirst<T>(primary: T[], secondary: T[], pw = 2, sw = 1): T[] {
  const out: T[] = [];
  let i = 0;
  let j = 0;
  while (i < primary.length || j < secondary.length) {
    for (let p = 0; p < pw && i < primary.length; p++) out.push(primary[i++]!);
    for (let s = 0; s < sw && j < secondary.length; s++) out.push(secondary[j++]!);
  }
  return out;
}

/** A text search's answer. */
export interface FoodSearchResult {
  foods: FoodItem[];
  /**
   * Providers that did not answer: offline, timed out, rate-limited or down.
   * Their foods are missing from `foods`, so an empty `foods` is a real "no
   * match" only when this is empty too (conjureos-fitness#70). In a fixed
   * order, USDA first.
   */
  unanswered: SearchProvider[];
}

const PROVIDER_ORDER: SearchProvider[] = ["usda", "openfoodfacts"];

/** How the providers are named to the person. */
export const PROVIDER_NAMES: Record<SearchProvider, string> = {
  usda: "USDA",
  openfoodfacts: "Open Food Facts",
};

/**
 * How long a provider's answer to a text search is reused instead of asked
 * again. USDA is asked through ConjureOS's usda-proxy on one key shared by
 * every Health and Recipes user, at 1000 requests an hour
 * (conjureos-fitness#70), so a query typed again, backspaced to, or asked by
 * the assistant after the screen must not spend it twice.
 */
export const SEARCH_ANSWER_TTL_MS = 10 * 60_000;
const SEARCH_ANSWER_MAX = 100;

/** Answers that came back, by provider, size asked and query. Never a failure. */
const answers = new Map<string, { at: number; foods: FoodItem[] }>();

const answerKey = (provider: SearchProvider, want: number, q: string) =>
  `${provider}|${want}|${q.toLowerCase()}`;

function answerFor(key: string): FoodItem[] | undefined {
  const hit = answers.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > SEARCH_ANSWER_TTL_MS) {
    answers.delete(key);
    return undefined;
  }
  return hit.foods;
}

function rememberAnswer(key: string, foods: FoodItem[]): void {
  answers.delete(key);
  answers.set(key, { at: Date.now(), foods });
  while (answers.size > SEARCH_ANSWER_MAX) {
    const oldest = answers.keys().next().value;
    if (oldest === undefined) break;
    answers.delete(oldest);
  }
}

/** Forget every remembered answer. For tests. */
export function clearSearchAnswers(): void {
  answers.clear();
}

/** Resolves true after `ms`, or false as soon as `signal` aborts. */
function settle(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(ok);
    };
    const onAbort = () => done(false);
    const timer = setTimeout(() => done(true), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface SearchFoodsOptions {
  /**
   * Wait this long after the user's own foods are shown before asking the
   * providers, and ask nothing if `signal` aborts in that time. Add food passes
   * it so a query still being typed costs no USDA request; an answer already
   * remembered is shown without waiting.
   */
  settleMs?: number;
}

/**
 * Text search across Open Food Facts (branded) + USDA (whole foods), run in
 * parallel and merged USDA-first to bias toward US results (see mergeUsFirst).
 *
 * `onPartial`, when given, fires with the merged list as each provider lands so
 * the UI can paint the fast provider's hits (USDA is usually sub-second) without
 * waiting on the slow one (OFF's search endpoint often takes seconds). Both
 * requests are individually timed out, so a dead provider can't stall the other.
 *
 * A provider's answer is reused for `SEARCH_ANSWER_TTL_MS`; a provider that did
 * not answer, or a search that was cancelled, is asked again next time.
 *
 * Never throws. A provider that did not answer is named in `unanswered`, never
 * passed off as having found nothing; a search the caller cancelled names
 * nobody, since nobody is waiting for it.
 */
export async function searchFoods(
  query: string,
  limit = 20,
  signal?: AbortSignal,
  onPartial?: (foods: FoodItem[]) => void,
  opts: SearchFoodsOptions = {},
): Promise<FoodSearchResult> {
  const q = query.trim();
  if (q.length < 3) return { foods: [], unanswered: [] };
  // US bias: pull more from USDA (a US database) than OFF, and front-load it in
  // the merge. OFF still contributes branded items USDA lacks.
  const usdaWant = Math.ceil(limit * 0.7);
  const offWant = Math.ceil(limit * 0.5);

  let offResults: FoodItem[] = [];
  let usdaResults: FoodItem[] = [];
  const failed = new Set<SearchProvider>();
  // The user's own foods lead: they are the only numbers the user vouched for.
  let mine: FoodItem[] = [];
  try {
    mine = await searchCustomFoods(q);
  } catch {
    mine = [];
  }
  const corrected = await loadCorrections();
  const own = (foods: FoodItem[]) => unique(foods.map(corrected));
  if (mine.length > 0 && !signal?.aborted) onPartial?.(own(mine));
  const merged = () => own([...mine, ...mergeUsFirst(usdaResults, offResults, 2, 1)]).slice(0, limit);

  // One wait shared by both providers, started only if one of them has to be
  // asked.
  let settled: Promise<boolean> | null = null;
  const ask = async (
    provider: SearchProvider,
    want: number,
    run: () => Promise<FoodItem[]>,
    land: (foods: FoodItem[]) => void,
  ): Promise<void> => {
    const key = answerKey(provider, want, q);
    let foods = answerFor(key);
    if (!foods) {
      settled ??= settle(opts.settleMs ?? 0, signal);
      if (!(await settled)) return;
      try {
        foods = await run();
      } catch {
        failed.add(provider);
        return;
      }
      // A cancelled search resolves [] without having asked; never keep that.
      if (signal?.aborted) return;
      rememberAnswer(key, foods);
    }
    land(foods);
    if (!signal?.aborted) onPartial?.(merged());
  };

  await Promise.all([
    ask("openfoodfacts", offWant, () => off.searchText(q, offWant, signal), (r) => (offResults = r)),
    ask("usda", usdaWant, () => usda.searchText(q, usdaWant, signal), (r) => (usdaResults = r)),
  ]);
  return {
    foods: merged(),
    unanswered: signal?.aborted ? [] : PROVIDER_ORDER.filter((p) => failed.has(p)),
  };
}

/**
 * The providers worth naming to another app or the assistant after a search.
 *
 * With nothing found, every provider that did not answer, since "no matches"
 * would be untrue. Beside a list, only USDA: it supplies most of the list and
 * answers reliably, so its silence (the platform key's hourly quota,
 * conjureos-fitness#70) means foods really are missing. Open Food Facts'
 * search endpoint is often slow or 503s, about one search in three or more.
 * The person searching is told of that too (`unansweredNote`), since they can
 * try again; an assistant's answer about one food is not worth it.
 */
export function providersToName(unanswered: SearchProvider[], foundAny: boolean): SearchProvider[] {
  return foundAny ? unanswered.filter((p) => p === "usda") : unanswered;
}

/**
 * What Add food says about providers that did not answer, beside its Try again
 * button, or null when all of them did. With nothing found it stands in for
 * "No matches", which would be untrue; with foods found it says what the list
 * may be short of.
 */
export function unansweredNote(unanswered: SearchProvider[], foundAny: boolean): string | null {
  if (unanswered.length === 0) return null;
  const names = unanswered.map((p) => PROVIDER_NAMES[p]).join(" and ");
  if (!foundAny) return `${names} did not answer. Try again in a minute, or add it yourself.`;
  return unanswered.includes("usda")
    ? `${names} did not answer, so some foods may be missing.`
    : `${names} did not answer, so some brands may be missing.`;
}
