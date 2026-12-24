// @vitest-environment jsdom
/**
 * What another device saved shows in an app that is already open (bug hunt D8,
 * Health H2): when it comes back to the front, and while it stays there. The
 * real store runs over a stand-in for the host's files.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { __resetRepository } from "./data/repository";
import { changeTime, draftOf, mergeStores, noteChanges } from "./data/mergeStores";
import type { StoreShape } from "./data/mockRepository";
import { DISCLOSURE_VERSION } from "./features/aiConsent";
import { todayISO } from "./features/diary";
import type { Plan } from "./types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const files = new Map<string, string>();
let mtime = 0;
let reads = 0;
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  localStorage.clear();
  files.clear();
  reads = 0;
  const empty = { v: 3, profile: null, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [] };
  files.set("store.json", JSON.stringify(empty));
  files.set("health-consent.json", JSON.stringify({ version: 1, acceptedAt: "2026-01-01T00:00:00.000Z" }));
  (window as unknown as { __vfs?: unknown }).__vfs = {
    read: async (p: string) => {
      if (p === "store.json") reads++;
      const text = files.get(p);
      if (text === undefined) throw new Error(`Not a file: "${p}"`);
      return text;
    },
    write: async (p: string, text: string) => void (files.set(p, text), mtime++),
    exists: async (p: string) => files.has(p),
    ls: async () => [...files.keys()],
    mkdir: async () => {},
    rm: async (p: string) => void files.delete(p),
    stat: async (p: string) => ({ type: "file", size: files.get(p)!.length, modifiedAt: new Date(mtime).toISOString() }),
  };
  __resetRepository();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await start();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as unknown as { __vfs?: unknown }).__vfs;
  vi.useRealTimers();
});

async function start(): Promise<void> {
  await act(async () => root.render(<App />));
  await settle();
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

/** The same for a change made there to what this device has too. */
function changedThere(fn: (s: StoreShape) => void): void {
  const here = JSON.parse(files.get("store.json")!) as StoreShape;
  const there = draftOf(here);
  fn(there);
  noteChanges(here, there, changeTime(here, Date.now()));
  files.set("store.json", JSON.stringify(there));
  mtime++;
}
const stored = () => JSON.parse(files.get("store.json")!) as StoreShape;

const tap = async (words: string) => {
  const b = [...document.querySelectorAll("button")].find((x) => `${x.textContent} ${x.getAttribute("aria-label") ?? ""}`.includes(words));
  if (!b) throw new Error(`no button "${words}" in: ${document.body.textContent}`);
  await act(async () => b.click());
  await settle();
};
const comeBack = async () => {
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await settle();
};

/** ConjureOS brings the file another device saved. */
function arrives(saved: object): void {
  const here = JSON.parse(files.get("store.json")!);
  files.set("store.json", JSON.stringify(mergeStores(here, { ...here, sync: undefined, updatedAt: new Date().toISOString(), ...saved })));
  mtime++;
}

const food = (calories: number) => ({
  id: `${calories}`, date: todayISO(), loggedAt: new Date().toISOString(), meal: "lunch", quantity: 1,
  food: { id: "x", source: "custom", name: "Soup", perServing: { calories, protein: 6, carbs: 1, fat: 5 }, servingSize: "1" },
});

it("shows what arrived when it comes back to the front", async () => {
  expect(host.textContent).not.toContain("70 eaten");
  arrives({ diary: [food(70)] });
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await settle();
  expect(host.textContent).toContain("70 eaten");
});

it("shows what arrives while it stays there, and reads the file only when it changed", async () => {
  arrives({ diary: [food(90)] });
  await act(async () => void vi.advanceTimersByTime(15_000));
  await settle();
  expect(host.textContent).toContain("90 eaten");
  reads = 0;
  for (let i = 0; i < 4; i++) {
    await act(async () => void vi.advanceTimersByTime(15_000));
    await settle();
  }
  // One more look at what this app itself may have written, then none.
  expect(reads).toBeLessThanOrEqual(1);
});

const planOf = (id: string): Plan => ({
  id, mode: "eat_better", durationWeeks: 4, startDate: "2026-12-01", endDate: "2026-12-28", goalText: `plan ${id}`,
  goals: [{ id: "g", label: "Keep going", kind: "habit" }],
  targets: { dailyCalories: null },
  safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" },
  liability: { acknowledged: true, acceptedAt: "2026-12-01T00:00:00Z" },
  createdAt: "2026-12-01T00:00:00Z",
});
const profile = { sex: "male", age: 44, heightCm: 180, weightKg: 80, activityLevel: "light", direction: "maintain", units: "metric" } as const;

it("takes a target to lose weight away when a weigh-in is below the healthy range (ConjureOS bug hunt D11, SW1)", async () => {
  const losing = { ...profile, sex: "female", heightCm: 170, weightKg: 58, goalWeightKg: 54, direction: "lose" };
  changedThere((s) => Object.assign(s, { plan: { ...planOf("p"), targets: { dailyCalories: 1350, protein: 90, carbs: 140, fat: 40 } }, profile: losing }));
  await comeBack();
  expect(host.textContent).toMatch(/1,?350/);
  changedThere((s) => s.weights.push({ date: "2026-12-20", weightKg: 53 }));
  await comeBack();
  expect(host.textContent).not.toMatch(/1,?350/);
  expect(host.textContent).toContain("Log everything you eat");
  expect(stored().plan!.targets!.dailyCalories).toBe(1350);
});

it("takes it away at once for a weigh-in here, on both tabs and in what Chat reads (review H2)", async () => {
  const losing = { ...profile, sex: "female", heightCm: 170, weightKg: 58, goalWeightKg: 54, direction: "lose" };
  files.set("ai-consent.json", JSON.stringify({ version: DISCLOSURE_VERSION, acceptedAt: "2026-12-01T00:00:00.000Z" }));
  const target = { targets: { dailyCalories: 1350, protein: 90, carbs: 140, fat: 40 } };
  // Opened on it, not come back to: the tests above still listen for that here.
  act(() => root.unmount());
  __resetRepository();
  changedThere((s) => Object.assign(s, { plan: { ...planOf("p"), ...target }, profile: losing }));
  root = createRoot(host);
  await start();
  const forChat = async () => {
    await act(async () => void (await new Promise((r) => setTimeout(r, 1700))));
    return JSON.parse(files.get("nutrition-summary.json")!) as { tracksCalories: boolean };
  };
  expect(await forChat()).toMatchObject({ tracksCalories: true });
  const weighIn = async (typed: string) => {
    const box = [...host.querySelectorAll<HTMLInputElement>("input")].find((i) => i.getAttribute("aria-label")?.startsWith("Today's weight"))!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, typed);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => box.closest<HTMLElement>(".weigh-in")!.querySelector("button")!.click());
    await settle();
  };
  expect(host.textContent).toMatch(/1,?350/);
  await weighIn("53");
  expect(host.textContent).not.toMatch(/1,?350/);
  expect(await forChat()).toMatchObject({ tracksCalories: false });
  await tap("Plan");
  expect(host.textContent).toContain("Weight now 53 kg.");
  await weighIn("58");
  expect(host.textContent).toMatch(/1,?350/);
  await weighIn("53");
  expect(host.textContent).not.toMatch(/1,?350/);
});

it("says on the Plan tab why the target is gone, and opens the answer that did it", async () => {
  changedThere((s) => Object.assign(s, { plan: planOf("p"), profile }));
  await comeBack();
  await tap("Plan");
  expect(host.textContent).not.toContain("safety answers");
  const answeredAt = new Date().toISOString();
  changedThere((s) => (s.plan = { ...s.plan!, safety: { ...s.plan!.safety!, cardiacFlag: true, answeredAt, times: { cardiacFlag: answeredAt } } }));
  await comeBack();
  expect(host.textContent).toContain("That is because of your safety answers.");
  await tap("Change my answers");
  const box = [...document.querySelectorAll("label")].find((l) => l.textContent!.includes("A heart condition"))!;
  expect(box.querySelector("input")!.checked).toBe(true);
  // Edit plan itself opens on its first step.
  await tap("Close");
  await tap("Edit plan");
  expect(host.textContent).toContain("What's your goal?");
});

describe("a plan open in the editor", () => {
  beforeEach(async () => {
    changedThere((s) => Object.assign(s, { plan: planOf("p"), profile }));
    await comeBack();
    await tap("Plan");
  });
  const editToTheEnd = async () => {
    for (const words of ["Edit plan", "Continue", "Continue", "Review changes"]) await tap(words);
  };
  const notice = () => document.querySelector('[role="alert"]')?.textContent;

  it("is not written into the one that took its place on another device, and the person is told", async () => {
    await editToTheEnd();
    changedThere((s) => (s.plan = { ...planOf("q"), endDate: "2027-01-31" }));
    await tap("Save changes");
    expect(notice()).toContain("A new plan took the place of this one on another device while you were editing it. Your changes to it were not saved.");
    expect(stored().plan).toMatchObject({ id: "q", endDate: "2027-01-31" });
    await tap("OK");
    expect(notice()).toBeUndefined();
    // The new one can be edited.
    await editToTheEnd();
    await tap("Save changes");
    expect(notice()).toBeUndefined();
    expect(stored().plan!.id).toBe("q");
  });

  it("is not brought back when another device ended it, and the person is told", async () => {
    await editToTheEnd();
    changedThere((s) => (s.plan = null));
    await comeBack();
    await tap("Save changes");
    expect(notice()).toContain("This plan was ended on another device while you were editing it. Your changes to it were not saved.");
    expect(stored().plan).toBeNull();
  });
});

it("sends and takes in nothing once the agreement is withdrawn, and all of it when it is given again", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  await tap("Settings");
  await tap("Withdraw consent to collect health data");
  const before = files.get("store.json");
  const mine = JSON.parse(localStorage.getItem("conjure-fitness:store:v2")!) as StoreShape;
  arrives({ diary: [food(70)] });
  const there = files.get("store.json");
  // Closed and opened again behind the agreement screen, and left there.
  await act(async () => root.unmount());
  root = createRoot(host);
  __resetRepository();
  await start();
  for (let i = 0; i < 12; i++) await act(async () => void vi.advanceTimersByTime(15_000));
  await comeBack();
  expect(there).not.toBe(before);
  expect(files.get("store.json")).toBe(there);
  expect(JSON.parse(localStorage.getItem("conjure-fitness:store:v2")!)).toEqual(mine);
  await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await tap("Agree and continue");
  await settle();
  expect(host.textContent).toContain("70 eaten");
});
