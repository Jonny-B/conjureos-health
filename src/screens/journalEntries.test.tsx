// @vitest-environment jsdom
/**
 * The Journal says what was recorded: a food opens with its own amount (bug
 * hunt D8 H5), a weigh-in shows its weight (H20), and a record added to an
 * earlier day has no clock time (H21). Through the real screen.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiaryEntry } from "../types";
import { shiftDate, todayISO } from "../features/diary";
import { summarizeRange, loadDayJournal } from "../features/journal";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const today = todayISO();
const yesterday = shiftDate(today, -1);
const noon = (date: string) => new Date(`${date}T12:30:00`).toISOString();
const rice = {
  id: "r", source: "custom" as const, name: "Rice", servingSize: "1 cup",
  perServing: { calories: 200, protein: 4, carbs: 44, fat: 0 },
};
let diary: DiaryEntry[] = [];
const updateDiaryEntry = vi.fn(async (id: string, patch: Partial<DiaryEntry>) => {
  diary = diary.map((e) => (e.id === id ? { ...e, ...patch } : e));
});
const symptoms = [
  { id: "s1", date: yesterday, label: "Headache", severity: 3, loggedAt: new Date().toISOString() },
  { id: "s2", date: yesterday, label: "Heartburn", loggedAt: noon(yesterday) },
];
vi.mock("../data/repository", () => ({
  getRepository: async () => ({
    listDiary: async (d: string) => diary.filter((e) => e.date === d),
    listWater: async (d: string) =>
      d === yesterday ? [{ id: "w", date: d, ml: 250, loggedAt: new Date().toISOString() }] : [],
    listSymptoms: async (d: string) => symptoms.filter((s) => s.date === d),
    listSleep: async () => [],
    listWeights: async () => [{ date: today, weightKg: 81.6 }],
    listWorkoutSessions: async () => [],
    getDiaryEntry: async (id: string) => diary.find((e) => e.id === id) ?? null,
    updateDiaryEntry,
  }),
}));
vi.mock("../features/exercise", () => ({ listCompletedWorkouts: async () => [], removeSession: async () => {} }));

const { JournalScreen } = await import("./JournalScreen");

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  updateDiaryEntry.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = async () => {
  await act(async () => root.render(<JournalScreen units="metric" nonce={0} />));
  await act(async () => new Promise((r) => setTimeout(r, 20)));
};
const tap = (label: string) =>
  act(async () => {
    const b = [...container.querySelectorAll("button")].find(
      (x) => x.textContent?.trim() === label || x.getAttribute("aria-label") === label,
    )!;
    b.click();
  });

describe("editing a food (H5)", () => {
  it.each([3, 0.067])("opens with the %s servings logged and keeps them", async (quantity) => {
    diary = [{ id: "e1", date: today, meal: "lunch", quantity, food: rice, loggedAt: noon(today) }];
    await render();
    await tap("Edit Rice");
    expect(Number(container.querySelector<HTMLInputElement>('input[aria-label="Servings"]')!.value)).toBeCloseTo(quantity, 1);
    const meal = container.querySelector<HTMLSelectElement>(".sheet select")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(meal, "dinner");
      meal.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await tap("Save");
    expect(diary[0]).toMatchObject({ quantity, meal: "dinner" });
  });
});

it("a weigh-in shows its weight (H20)", async () => {
  diary = [];
  await render();
  expect(container.querySelector(".tl-weight .tl-detail")?.textContent).toBe("81.6 kg");
});

describe("a record added to an earlier day (H21)", () => {
  it("has no time, on the timeline or in what the AI is sent", async () => {
    diary = [{ id: "e1", date: yesterday, meal: "dinner", quantity: 1, food: rice, loggedAt: new Date().toISOString() }];
    const day = await loadDayJournal(yesterday);
    expect(day.events.filter((e) => e.timed).map((e) => e.label)).toEqual(["Heartburn"]);
    const line = summarizeRange([day]);
    expect(line).toContain("Headache (3/5)");
    expect(line).toContain("Heartburn at 12:30");
  });
});
