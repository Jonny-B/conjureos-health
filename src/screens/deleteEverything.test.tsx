// @vitest-environment jsdom
/**
 * Settings → Reset health data, over the real repository (bug hunt D8 H13,
 * H14): Delete everything asks first and leaves nothing but what the person
 * agreed to, a failure is named instead of "Cleared", and clearing the plan
 * takes its daily targets with it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetRepository, getRepository } from "../data/repository";
import { vfs } from "../bridge/vfs";
import { DEFAULT_GOALS, DEFAULT_PROFILE, type FoodItem, type Plan } from "../types";
import { loadCorrections, rememberCorrection } from "../features/foods/foodSearch";
import { SettingsSheet } from "./SettingsSheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = "2026-08-02";
const soup: FoodItem = {
  id: "9", source: "usda", name: "Soup", servingSize: "1 bowl", servingGrams: 300,
  perServing: { calories: 100, protein: 5, carbs: 10, fat: 3 },
};
const FILES = ["ask-health.json", "coach-chat.json", "coach.json", "plan-archive.json", "custom-foods.json", "nutrition-summary.json"];
const AGREED = JSON.stringify({ version: 5, acceptedAt: "2026-08-01T00:00:00.000Z", includeNotes: false });

let container: HTMLDivElement;
let root: Root;
const onDataCleared = vi.fn();

beforeEach(async () => {
  await vfs.rm("store.json").catch(() => {});
  localStorage.clear();
  __resetRepository();
  onDataCleared.mockClear();
  const repo = await getRepository();
  await repo.saveProfile({ ...DEFAULT_PROFILE, units: "imperial", weightKg: 81 });
  await repo.saveGoals({ calories: 1500, protein: 120, carbs: 130, fat: 50 });
  await repo.savePlan({ id: "p", mode: "eat_better", goals: [], targets: { dailyCalories: 1500 } } as unknown as Plan);
  await repo.addDiaryEntry({ date: DAY, meal: "lunch", food: soup, quantity: 1 });
  await repo.upsertWeight({ date: DAY, weightKg: 81 });
  await repo.addWater({ date: DAY, ml: 250 });
  await repo.addSymptom({ date: DAY, label: "Hives" });
  await repo.saveDayLog(DAY, {});
  for (const f of FILES) await vfs.write(f, "[]");
  for (const f of ["ai-consent.json", "health-consent.json"]) await vfs.write(f, AGREED);
  await rememberCorrection(soup, { ...soup, perServing: { ...soup.perServing, calories: 250 } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <SettingsSheet
        goals={await repo.getGoals()}
        profile={await repo.getProfile()}
        onClose={() => {}}
        onSave={() => {}}
        onDataCleared={onDataCleared}
      />,
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const row = (label: string) =>
  [...container.querySelectorAll<HTMLElement>(".reset-row")].find(
    (r) => r.querySelector(".reset-row-label")?.textContent === label,
  )!;
const tap = async (label: string, selector = ".reset-btn") => {
  await act(async () => row(label).querySelector<HTMLButtonElement>(selector)!.click());
  await settle();
};
const stored = () => JSON.parse(localStorage.getItem("conjure-fitness:store:v2")!) as Record<string, unknown>;

it("asks, then deletes the whole store and every file but the agreements", async () => {
  await tap("Delete everything");
  expect(row("Delete everything").textContent).toContain("This can't be undone.");
  expect(stored().profile).not.toBeNull();
  await tap("Delete everything");
  expect(row("Delete everything").textContent).toContain("Deleted");
  const { v, updatedAt, sync, ...rest } = stored();
  expect(rest).toEqual({
    profile: null, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [],
  });
  for (const f of [...FILES, "food-cache.json"]) expect(await vfs.exists(f), f).toBe(false);
  expect(await vfs.read("ai-consent.json")).toBe(AGREED);
  expect(await vfs.read("health-consent.json")).toBe(AGREED);
  // Not only the file: the copy in memory would be written back.
  expect((await loadCorrections())(soup)).toBe(soup);
  expect(container.querySelector(".chip.active")?.textContent).toMatch(/^Metric/);
  expect(onDataCleared).toHaveBeenCalled();
});

it("the second tap of a double tap does not answer", async () => {
  const press = (label: string) =>
    act(async () => void row(label).querySelector(".reset-btn")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })));
  for (const label of ["Delete everything", "Clear all history"]) {
    await press(label);
    await press(label);
    await settle();
    expect((stored().diary as unknown[]).length, label).toBe(1);
  }
  await act(async () => new Promise((r) => setTimeout(r, 520)));
  await press("Clear all history");
  await settle();
  expect(stored().diary).toEqual([]);
});

it("deletes nothing when the answer is no", async () => {
  await tap("Delete everything");
  await tap("Delete everything", ".link-btn");
  expect(row("Delete everything").textContent).not.toContain("undone");
  expect((stored().diary as unknown[]).length).toBe(1);
});

it("names what could not be deleted, and tries again", async () => {
  const rm = vfs.rm;
  vi.spyOn(console, "error").mockImplementation(() => {});
  const spy = vi.spyOn(vfs, "rm").mockImplementation(async (p) => {
    if (p === "custom-foods.json") throw new Error("disk full");
    return rm(p);
  });
  await tap("Delete everything");
  await tap("Delete everything");
  expect(row("Delete everything").querySelector('[role="alert"]')?.textContent).toBe(
    "Could not delete: Saved foods. Try again.",
  );
  spy.mockRestore();
  await tap("Delete everything");
  await tap("Delete everything");
  expect(row("Delete everything").querySelector('[role="alert"]')).toBeNull();
  expect(await vfs.exists("custom-foods.json")).toBe(false);
});

it("says when it is not gone from the account yet, and that it will be (Health review 9)", async () => {
  const write = vfs.write;
  const spy = vi.spyOn(vfs, "write").mockImplementation(async (p, text) => {
    if (p === "store.json") throw new Error("vfs.write timed out");
    return write(p, text);
  });
  const there = await vfs.read("store.json");
  for (const [label, did] of [["Water", "Cleared"], ["Delete everything", "Deleted"]] as const) {
    await tap(label);
    await tap(label);
    expect(row(label).querySelector('[role="status"]')?.textContent).toBe(
      `${did} on this device. It leaves your account the next time Conjure Health is open and online.`,
    );
    expect(row(label).querySelector(".reset-btn")!.textContent).toBe(did === "Cleared" ? "Clear" : "Delete");
  }
  expect(await vfs.read("store.json")).toBe(there);
  // Opened again once it can be written.
  spy.mockRestore();
  __resetRepository();
  await getRepository();
  expect(JSON.parse(await vfs.read("store.json"))).toMatchObject({ profile: null, plan: null, diary: [], symptoms: [] });
  await tap("Water");
  await tap("Water");
  expect(row("Water").textContent).toContain("Cleared ✓");
  expect(row("Water").querySelector('[role="status"]')).toBeNull();
  // Written, and not sent.
  const offline = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await tap("Sleep");
  await tap("Sleep");
  expect(row("Sleep").textContent).toContain("Cleared on this device.");
  offline.mockRestore();
});

it("does not say Cleared when a clear failed", async () => {
  vi.spyOn(vfs, "rm").mockRejectedValue(new Error("disk full"));
  await tap("Past plans");
  await tap("Past plans");
  expect(row("Past plans").textContent).toContain("Could not delete: Past plans.");
  expect(row("Past plans").textContent).not.toContain("Cleared");
});

it("clears the plan's daily targets with the plan (H14)", async () => {
  await tap("Current plan");
  await tap("Current plan");
  expect(await (await getRepository()).getGoals()).toEqual(DEFAULT_GOALS);
  expect(stored().profile).not.toBeNull();
});

it("keeps a correction through Clear all history", async () => {
  await tap("Clear all history");
  await tap("Clear all history");
  expect(stored().diary).toEqual([]);
  expect((await loadCorrections())(soup).perServing.calories).toBe(250);
});
