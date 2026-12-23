/**
 * "Looks wrong?": the person's version is used wherever the food comes back,
 * barcode or not (bug hunt D8 H19).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiaryEntry, FoodItem } from "../../types";

const files: Record<string, string> = {};
/** ConjureOS's file store, which every open copy of the app shares. */
const vfs = {
  exists: async (path: string) => path in files,
  read: async (path: string) => files[path]!,
  write: async (path: string, text: string) => void (files[path] = text),
  rm: async (path: string) => void delete files[path],
};
let usdaFoods: FoodItem[] = [];
let offFoods: FoodItem[] = [];
vi.mock("./usda", async (orig) => ({
  ...(await orig<typeof import("./usda")>()),
  searchText: async () => usdaFoods,
}));
vi.mock("./openFoodFacts", () => ({ searchText: async () => offFoods, lookupBarcode: async () => null }));
let diary: DiaryEntry[] = [];
vi.mock("../../data/repository", () => ({
  getRepository: async () => ({ listDiary: async (d: string) => diary.filter((e) => e.date === d) }),
}));

const food = (over: Partial<FoodItem>): FoodItem => ({
  id: "173944",
  source: "usda",
  name: "Bananas, raw",
  servingSize: "100 g",
  perServing: { calories: 120, protein: 1, carbs: 23, fat: 0 },
  provenance: { sourceTag: "usda" },
  ...over,
});
const banana = food({});
const fixed = (f: FoodItem, calories: number, over: Partial<FoodItem> = {}): FoodItem => ({
  ...f,
  perServing: { ...f.perServing, calories },
  ...over,
});

let fs: typeof import("./foodSearch");
/** A new page: nothing remembered but the files. */
async function reopen() {
  vi.resetModules();
  fs = await import("./foodSearch");
}
const found = async (q = "banana") => (await fs.searchFoods(q)).foods.map((f) => [f.name, f.perServing.calories]);

beforeEach(async () => {
  for (const k of Object.keys(files)) delete files[k];
  vi.stubGlobal("window", { __vfs: vfs });
  usdaFoods = [banana, food({ id: "9", name: "Banana chips", perServing: { calories: 519, protein: 2, carbs: 58, fat: 34 } })];
  offFoods = [];
  diary = [];
  await reopen();
});

describe("a corrected food without a barcode", () => {
  it("comes back corrected, once, in the next search and after a restart", async () => {
    const mine = await fs.rememberCorrection(banana, fixed(banana, 89));
    expect(mine.source).toBe("custom");
    expect(await found()).toEqual([["Bananas, raw", 89], ["Banana chips", 519]]);
    await reopen();
    expect(await found()).toEqual([["Bananas, raw", 89], ["Banana chips", 519]]);
  });

  it("takes a second correction", async () => {
    const first = await fs.rememberCorrection(banana, fixed(banana, 98));
    await fs.rememberCorrection(first, fixed(first, 89));
    await reopen();
    expect(await found()).toEqual([["Bananas, raw", 89], ["Banana chips", 519]]);
  });
});

it("a branded food corrected by barcode is right in a search too", async () => {
  const bar = food({ id: "111111", source: "openfoodfacts", barcode: "111111", name: "Banana bar" });
  usdaFoods = [];
  offFoods = [bar];
  await fs.rememberCorrection({ ...bar, id: "uuid", source: "conjure_health" }, fixed(bar, 200));
  await reopen();
  expect(await found()).toEqual([["Banana bar", 200]]);
  expect((await fs.lookupBarcode("111111"))?.perServing.calories).toBe(200);
});

it("a food the person typed in is changed where it is saved, new name included", async () => {
  const oats = food({ id: "u1", source: "custom", name: "Banan oats" });
  files["custom-foods.json"] = JSON.stringify({ v: 1, foods: [oats] });
  usdaFoods = [];
  await fs.rememberCorrection(oats, fixed(oats, 300, { name: "Banana oats" }));
  await reopen();
  expect(await found("banana oats")).toEqual([["Banana oats", 300]]);
});

// Health review 10.
describe("two open copies of the app", () => {
  const scan = (copy: typeof fs) => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ status: 0 })));
    return copy.lookupBarcode("222222").catch(() => null);
  };
  it("do not bring back what the other one deleted", async () => {
    const computer = fs;
    await computer.rememberCorrection(banana, fixed(banana, 89));
    await reopen();
    await fs.forgetFoods(true);
    expect(files["food-cache.json"]).toBeUndefined();
    await scan(computer);
    expect(files["food-cache.json"]).not.toContain("corrections");
    expect((await computer.searchFoods("banana")).foods[0]!.perServing.calories).toBe(120);
  });

  it("do not drop a correction the other one saved", async () => {
    const computer = fs;
    await computer.searchFoods("banana");
    await reopen();
    await fs.rememberCorrection(banana, fixed(banana, 89));
    await scan(computer);
    expect((await computer.searchFoods("banana")).foods[0]!.perServing.calories).toBe(89);
    await reopen();
    expect(await found()).toEqual([["Bananas, raw", 89], ["Banana chips", 519]]);
  });

  it("write nothing over a file that cannot be read", async () => {
    await fs.rememberCorrection(banana, fixed(banana, 89));
    const before = files["food-cache.json"];
    vi.stubGlobal("window", { __vfs: { ...vfs, read: async () => Promise.reject(new Error("offline")) } });
    await scan(fs);
    expect(files["food-cache.json"]).toBe(before);
  });
});

describe("Quick add", () => {
  const today = new Date();
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const entry = (f: FoodItem): DiaryEntry => ({
    id: f.name + f.perServing.calories, date, meal: "lunch", food: f, quantity: 1.2, loggedAt: today.toISOString(),
  });
  const recents = async () =>
    (await (await import("../recentFoods")).recentFoodsForMeal("lunch")).map((r) => r.food.perServing.calories);

  it("offers the corrected numbers, and leaves an entry edited by hand alone", async () => {
    diary = [entry(banana), entry(fixed(banana, 105))];
    await fs.rememberCorrection(banana, fixed(banana, 89));
    expect((await recents()).sort()).toEqual([105, 89]);
  });

  it("drops the wrong one when the serving changed, since the amount would not fit", async () => {
    diary = [entry(banana)];
    await fs.rememberCorrection(banana, fixed(banana, 105, { servingSize: "1 banana" }));
    expect(await recents()).toEqual([]);
  });
});
