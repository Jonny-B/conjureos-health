/**
 * A barcode lookup tells "nobody answered" from "nobody knows it", and never
 * offers a product with no calorie figure as a food with 0 (bug hunt D8 H7,
 * H8, H28).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const files: Record<string, string> = {};
/** ConjureOS's file store, which every open copy of the app shares. */
const vfs = {
  exists: async (path: string) => path in files,
  read: async (path: string) => files[path]!,
  write: async (path: string, text: string) => void (files[path] = text),
  rm: async (path: string) => void delete files[path],
};

const NUTELLA = {
  status: 1,
  product: { product_name: "Nutella", nutriments: { "energy-kcal_100g": 539, proteins_100g: 6 } },
};
const NOT_FOUND = { status: 0, status_verbose: "product not found" };

const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let fs: typeof import("./foodSearch");
beforeEach(async () => {
  for (const k of Object.keys(files)) delete files[k];
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("window", { __vfs: vfs });
  vi.resetModules();
  fs = await import("./foodSearch");
});
afterEach(() => vi.unstubAllGlobals());

const unanswered = /did not answer/;

describe("a barcode lookup nobody answered (H8, H28)", () => {
  it("says so, and asks again next time", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(fs.lookupBarcode("3017620422003")).rejects.toThrow(unanswered);
    fetchMock.mockResolvedValueOnce(json(NUTELLA));
    expect((await fs.lookupBarcode("3017620422003"))?.name).toBe("Nutella");
  });

  it("counts a refusal, and a page that is not JSON, as no answer", async () => {
    fetchMock.mockResolvedValueOnce(json({}, 503));
    await expect(fs.lookupBarcode("3017620422003")).rejects.toThrow(unanswered);
    fetchMock.mockResolvedValueOnce(new Response("<html>Busy</html>", { status: 200 }));
    await expect(fs.lookupBarcode("3017620422003")).rejects.toThrow(unanswered);
  });

  it("gives up on a request that hangs", async () => {
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const real = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => real(5));
    await expect(fs.lookupBarcode("3017620422003")).rejects.toThrow(unanswered);
    spy.mockRestore();
  });

  it("remembers a real miss, on a 404 too", async () => {
    fetchMock.mockResolvedValueOnce(json(NOT_FOUND, 404));
    expect(await fs.lookupBarcode("3017620422003")).toBeNull();
    expect(await fs.lookupBarcode("3017620422003")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks again about misses kept by older versions, once", async () => {
    files["food-cache.json"] = JSON.stringify({
      v: 2,
      entries: { "3017620422003": null },
      corrections: { "111111": { name: "Mine" } },
    });
    fetchMock.mockResolvedValueOnce(json(NUTELLA));
    expect((await fs.lookupBarcode("3017620422003"))?.name).toBe("Nutella");
    // The person's own corrections stay.
    expect((await fs.lookupBarcode("111111"))?.name).toBe("Mine");
  });
});

describe("a product with no calorie figure (H7)", () => {
  const product = (nutriments: Record<string, unknown>) =>
    json({ status: 1, product: { product_name: "Mystery bar", nutriments } });

  it("is a miss, so the package photo is offered", async () => {
    fetchMock.mockResolvedValueOnce(product({}));
    expect(await fs.lookupBarcode("111111111111")).toBeNull();
  });

  it("is a miss when the figure is out of range", async () => {
    fetchMock.mockResolvedValueOnce(product({ "energy-kcal_serving": 53900 }));
    expect(await fs.lookupBarcode("111111111111")).toBeNull();
  });

  it("keeps a real 0", async () => {
    fetchMock.mockResolvedValueOnce(product({ "energy-kcal_100g": 0 }));
    expect((await fs.lookupBarcode("111111111111"))?.perServing.calories).toBe(0);
  });

  it("forgets one already remembered at 0", async () => {
    const mystery = { id: "1", source: "openfoodfacts", name: "Mystery bar", servingSize: "100 g" };
    files["food-cache.json"] = JSON.stringify({
      v: 2,
      entries: { "111111111111": { ...mystery, perServing: { calories: 0, protein: 0, carbs: 0, fat: 0 } } },
    });
    fetchMock.mockResolvedValueOnce(product({}));
    expect(await fs.lookupBarcode("111111111111")).toBeNull();
  });
});

describe("what a lookup sends (H29)", () => {
  it("is the barcode and nothing else", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://proj.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon");
    vi.resetModules();
    fs = await import("./foodSearch");
    fetchMock.mockImplementation(async () => json({ source: "miss", food: null }));
    await fs.lookupBarcode("3017620422003").catch(() => {});
    await new Promise((r) => setTimeout(r, 5));
    const bodies = fetchMock.mock.calls.map((c) => (c[1] as RequestInit).body).filter(Boolean);
    expect(bodies).toEqual([JSON.stringify({ action: "lookup", barcode: "3017620422003" })]);
    vi.unstubAllEnvs();
  });

  it("does not call our database's silence a miss", async () => {
    vi.stubEnv("VITE_SUPABASE_URL", "https://proj.supabase.co");
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon");
    vi.resetModules();
    fs = await import("./foodSearch");
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("openfoodfacts") ? json(NOT_FOUND, 404) : json({}, 500),
    );
    await expect(fs.lookupBarcode("3017620422003")).rejects.toThrow(unanswered);
    vi.unstubAllEnvs();
  });
});
