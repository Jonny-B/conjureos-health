// @vitest-environment jsdom
/**
 * Numbers people type stay as typed: decimals and commas in the calorie and
 * macro boxes (bug hunt D8 H9), the amount through a change of unit (H10), and
 * an entry saved with nothing changed (H25). Typed key by key into the real
 * screens.
 */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GOALS, type DiaryEntry, type FoodItem } from "../types";
import { NumberField, parseTyped } from "../components/NumberField";
import { AgeField } from "../components/PlanFields";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const granola: FoodItem = {
  id: "g",
  source: "openfoodfacts",
  name: "Granola",
  servingSize: "30 g",
  servingGrams: 30,
  perServing: { calories: 140, protein: 3, carbs: 20, fat: 0.4 },
};

let diary: DiaryEntry[] = [];
vi.mock("../data/repository", () => ({
  getRepository: async () => ({
    listDiary: async () => diary,
    addDiaryEntry: async (e: DiaryEntry) => void diary.push(e),
    getDiaryEntry: async (id: string) => diary.find((e) => e.id === id) ?? null,
    updateDiaryEntry: async (id: string, patch: Partial<DiaryEntry>) => {
      diary = diary.map((e) => (e.id === id ? { ...e, ...patch } : e));
    },
  }),
}));
vi.mock("../features/foods/foodSearch", async (orig) => ({
  ...(await orig<typeof import("../features/foods/foodSearch")>()),
  lookupBarcode: async () => granola,
}));
const contribute = vi.fn<(p: { food: FoodItem }) => Promise<unknown>>(async () => ({ ok: true, food: null }));
vi.mock("../features/foods/conjureHealthDb", () => ({ contribute: (p: { food: FoodItem }) => contribute(p) }));

const { AddFoodScreen } = await import("./AddFoodScreen");
const { MealDetailScreen } = await import("./MealDetailScreen");

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  diary = [];
  contribute.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const tap = (label: string) =>
  act(async () => {
    const b = [...container.querySelectorAll("button")].find(
      (x) => x.textContent?.trim().startsWith(label) || x.getAttribute("aria-label") === label,
    );
    if (!b) throw new Error(`no button ${label}`);
    b.click();
  });
const box = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
/** Focus, clear, press each key, leave. */
async function type(label: string, text: string) {
  const el = box(label);
  const put = (v: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await act(async () => el.focus());
  await put("");
  for (const ch of text) await put(el.value + ch);
  await act(async () => el.blur());
}
const openGranola = () =>
  act(async () =>
    root.render(
      <AddFoodScreen date="2026-10-20" defaultMeal="lunch" initialBarcode="123456" onLogged={() => {}} onCancel={() => {}} />,
    ),
  );
const pickUnit = (unit: string) =>
  act(async () => {
    const s = container.querySelector<HTMLSelectElement>('select[aria-label="Unit"]')!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(s, unit);
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });

describe("the calorie and macro boxes (H9)", () => {
  it("keep the point, and take a comma as one", async () => {
    await openGranola();
    await tap("Looks wrong?");
    await tap("Type in the right numbers");
    await type("Fat (g)", "1.5");
    expect(box("Fat (g)").value).toBe("1.5");
    await type("Protein (g)", "0.5");
    await type("Carbs (g)", "19,5");
    await type("Calories per serving", "135.5");
    await tap("Save my correction");
    expect(contribute.mock.calls[0]![0].food.perServing).toEqual({ calories: 135.5, protein: 0.5, carbs: 19.5, fat: 1.5 });
  });

  it("still read 1,200 as twelve hundred", () => {
    expect(parseTyped("1,200")).toBe(1200);
    expect(parseTyped("1,200.5")).toBe(1200.5);
    expect(parseTyped("82,5")).toBe(82.5);
    expect(parseTyped("1,20")).toBe(1.2);
  });
});

describe("a small amount with a comma, and pasted numbers (Health review 6, nits 1 and 2)", () => {
  it("reads 0,125 and 0,333 as less than one", async () => {
    await openGranola();
    for (const [typed, kept] of [["0,125", 0.125], ["0,333", 0.333]] as const) {
      expect(parseTyped(typed)).toBe(kept);
      await type("Servings", typed);
      // The box itself keeps two places.
      expect(Number(box("Servings").value)).toBeCloseTo(kept, 1);
    }
    await tap("Add to Lunch");
    expect(diary[0]!.quantity).toBeCloseTo(0.333, 2);
  });

  it("reads 1,250 servings as one and a quarter, and calories as before", async () => {
    await openGranola();
    for (const [typed, kept] of [["1,250", 1.25], ["1,333", 1.33], ["2,125", 2.13]] as const) {
      await type("Servings", typed);
      expect(Number(box("Servings").value)).toBeCloseTo(kept, 1);
    }
    expect(parseTyped("1,250", 99)).toBe(1.25);
    expect(parseTyped("1,250", 20000)).toBe(1250);
  });

  it.each([[" 1.5", 1.5], ["1.5 ", 1.5], ["1 200", 1200], ["1\u00a0200", 1200], ["1.234,5", 1234.5], ["1,200.5", 1200.5]])(
    "takes %j pasted in",
    async (pasted, value) => {
      const seen: (number | undefined)[] = [];
      await act(async () => root.render(<NumberField value={undefined} decimals={1} onChange={(n) => seen.push(n)} aria-label="n" />));
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box("n"), pasted);
        box("n").dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(seen).toEqual([value]);
    },
  );

  it("does not make someone of 17.9 eighteen", async () => {
    let age: number | undefined;
    const Field = () => {
      const [n, setN] = useState<number | undefined>();
      age = n;
      return <AgeField age={n} onChange={setN} />;
    };
    await act(async () => root.render(<Field />));
    await type("Age", "17,9");
    expect(age).toBe(17);
    expect(box("Age").value).toBe("17");
  });
});

describe("a change of unit (H10)", () => {
  it.each(["30", "28", "20", "2"])("keeps %s g the same amount in cups and back", async (grams) => {
    await openGranola();
    await pickUnit("g");
    await type("Amount in g", grams);
    await pickUnit("cup");
    expect(Number(box("Amount in cups").value)).toBeGreaterThan(0);
    // Looking at the box without typing changes nothing either.
    await act(async () => box("Amount in cups").focus());
    await act(async () => box("Amount in cups").blur());
    await pickUnit("g");
    expect(box("Amount in g").value).toBe(grams);
    await pickUnit("serving");
    await tap("Add to Lunch");
    expect(diary[0]!.quantity * 30).toBeCloseTo(Number(grams), 1);
  });
});

describe("Edit item (H25)", () => {
  const entry: DiaryEntry = {
    id: "e1",
    date: "2026-10-20",
    meal: "lunch",
    quantity: 0.067,
    loggedAt: "2026-10-20T12:00:00.000Z",
    food: { ...granola, perServing: { calories: 118.8, protein: 3.4, carbs: 20.2, fat: 0.4 } },
  };
  it("saves an unchanged entry as it was", async () => {
    diary = [entry];
    await act(async () =>
      root.render(
        <MealDetailScreen
          date="2026-10-20"
          meal="lunch"
          goals={DEFAULT_GOALS}
          nonce={0}
          onScan={() => {}}
          onSearch={() => {}}
          onAi={() => {}}
          onMutated={() => {}}
        />,
      ),
    );
    await tap("Edit");
    await tap("Save");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(diary[0]).toEqual(entry);
  });
});
