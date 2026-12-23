// @vitest-environment jsdom
/**
 * The app's own sheets, over the real store: each is a dialog that Escape
 * closes (live finding L38), and an editor whose entry went meanwhile says so
 * instead of closing as if it had saved (Health review nit 3).
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GOALS, DEFAULT_PROFILE, type FoodItem } from "../types";
import { __resetRepository, getRepository } from "../data/repository";
import { vfs } from "../bridge/vfs";
import { loadDayJournal } from "../features/journal";
import { AiConsentSheet } from "../components/AiConsentSheet";
import { AskHealthSheet } from "../components/AskHealthSheet";
import { HealthDataPolicy } from "../components/HealthDataPolicy";
import { JournalEntrySheet } from "../components/JournalEntrySheet";
import { SleepSheet } from "../components/SleepSheet";
import { SymptomSheet } from "../components/SymptomSheet";
import { ExerciseScreen } from "./ExerciseScreen";
import { MealDetailScreen } from "./MealDetailScreen";
import { SettingsSheet } from "./SettingsSheet";
import { WizardScreen } from "./WizardScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = () => {};

const DAY = "2026-12-10";
const none = () => {};
const eggs: FoodItem = { id: "e", source: "custom", name: "Eggs", servingSize: "1 egg", perServing: { calories: 70, protein: 6, carbs: 1, fat: 5 } };

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  await vfs.rm("store.json").catch(() => {});
  localStorage.clear();
  __resetRepository();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const settle = () => act(async () => new Promise((r) => setTimeout(r, 15)));
const render = async (el: ReactElement) => {
  await act(async () => root.render(el));
  await settle();
};
const tap = async (label: string) => {
  const b = [...container.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === label || x.getAttribute("aria-label") === label,
  );
  if (!b) throw new Error(`no button ${label}`);
  await act(async () => b.click());
  await settle();
};
const dialogs = () => [...container.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute("aria-label"));
const escape = () => act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })));

it("every sheet in the source is one", () => {
  const files = import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx"], { query: "?raw", import: "default", eager: true });
  const layers = Object.values(files).flatMap((src) => src.match(/className="(sheet-backdrop|print-overlay)"[^\n]*/g) ?? []);
  expect(layers.length).toBeGreaterThan(12);
  for (const line of layers) expect(line).toMatch(/\{\.\.\.(layer|dialog)\}>$/);
});

describe("Escape closes", () => {
  const sheets: [string, (close: () => void) => ReactElement][] = [
    ["Settings", (close) => <SettingsSheet goals={DEFAULT_GOALS} profile={null} onClose={close} onSave={none} />],
    ["Consumer Health Data Privacy", (close) => <HealthDataPolicy onClose={close} />],
    ["Before anything goes to the AI", (close) => <AiConsentSheet purpose="ask" onAccept={none} onCancel={close} />],
    ["Ask Health", (close) => <AskHealthSheet initialQuestion={null} from={{ kind: "ask" }} onClose={close} />],
    ["Record sleep", (close) => <SleepSheet date={DAY} existing={null} onClose={close} onSaved={none} />],
    ["Record how you felt", (close) => <SymptomSheet date={DAY} onClose={close} onSaved={none} />],
    ["Edit drink", (close) => <JournalEntrySheet units="metric" event={{ id: "w", editable: true, at: 0, timed: true, kind: "water", label: "Water", rawValue: 250 }} onClose={close} onChanged={none} />],
  ];
  it.each(sheets)("%s", async (name, sheet) => {
    const close = vi.fn();
    await render(sheet(close));
    expect(dialogs()).toEqual([name]);
    expect(container.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true);
    await escape();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("the policy over Settings, and leaves Settings open", async () => {
    const close = vi.fn();
    await render(<SettingsSheet goals={DEFAULT_GOALS} profile={null} onClose={close} onSave={none} />);
    await tap("Consumer Health Data Privacy");
    expect(dialogs()).toEqual(["Settings", "Consumer Health Data Privacy"]);
    // A press beside the policy closed both.
    await act(async () => container.querySelectorAll<HTMLElement>(".sheet-backdrop")[1]!.click());
    expect(dialogs()).toEqual(["Settings"]);
    await tap("Consumer Health Data Privacy");
    await escape();
    expect(dialogs()).toEqual(["Settings"]);
    expect(close).not.toHaveBeenCalled();
  });

  it("nothing while the agreement is being saved", async () => {
    const close = vi.fn();
    await render(<AiConsentSheet purpose="ask" onAccept={none} onCancel={close} />);
    await tap("Send and ask");
    await escape();
    expect(close).not.toHaveBeenCalled();
  });
});

describe("an entry deleted while its editor is open", () => {
  const GONE = "This entry was deleted while you had it open, so your changes were not saved.";
  const alert = () => container.querySelector('[role="dialog"] [role="alert"]')?.textContent?.trim();

  it("a food, on the meal screen", async () => {
    const repo = await getRepository();
    const e = await repo.addDiaryEntry({ date: DAY, meal: "lunch", food: eggs, quantity: 2 });
    await render(
      <MealDetailScreen date={DAY} meal="lunch" goals={DEFAULT_GOALS} nonce={0} onScan={none} onSearch={none} onAi={none} onMutated={none} />,
    );
    await tap("Edit");
    expect(dialogs()).toEqual(["Edit item"]);
    await repo.removeDiaryEntry(e.id);
    await tap("Save");
    expect(alert()).toBe(GONE);
    expect(dialogs()).toEqual(["Edit item"]);
  });

  it.each(["food", "water", "symptom"] as const)("a %s, in the journal", async (kind) => {
    const repo = await getRepository();
    await repo.addDiaryEntry({ date: DAY, meal: "lunch", food: eggs, quantity: 2 });
    await repo.addWater({ date: DAY, ml: 250 });
    await repo.addSymptom({ date: DAY, label: "Headache" });
    const event = (await loadDayJournal(DAY, "metric")).events.find((x) => x.kind === kind)!;
    const changed = vi.fn();
    const sheet = <JournalEntrySheet key={kind} event={event} units="metric" onClose={none} onChanged={changed} />;
    await render(sheet);
    await tap("Save");
    expect(changed).toHaveBeenCalledTimes(1);
    if (kind === "food") await repo.removeDiaryEntry(event.id);
    if (kind === "water") await repo.removeWater(event.id);
    if (kind === "symptom") await repo.removeSymptom(event.id);
    await tap("Save");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(alert()).toBe(GONE);
  });

  it("an exercise", async () => {
    await render(<ExerciseScreen date={DAY} />);
    await tap("Add exercise");
    expect(dialogs()).toEqual(["Add exercise"]);
    const type = (label: string, v: string) =>
      act(async () => {
        const el = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
    await type("Exercise name", "Walk");
    await type("Calories burned", "120");
    await tap("Add");
    await tap("Edit");
    expect(dialogs()).toEqual(["Edit Walk"]);
    const repo = await getRepository();
    for (const s of await repo.listWorkoutSessions()) await repo.removeWorkoutSession(s.id);
    await tap("Save");
    expect(alert()).toBe(GONE);
  });
});

describe("buttons that stand for a choice say so (live finding L27)", () => {
  /** Every button drawn as a chip, with whether it says it is chosen. */
  const chips = () =>
    [...container.querySelectorAll('[class="chip"], [class="chip active"], .chip-btn')].map((b) => [
      b.closest('[role="group"]')?.getAttribute("aria-label"),
      b.textContent,
      b.getAttribute("aria-pressed"),
    ]);

  it("units, in Settings, each under its own name", async () => {
    await render(<SettingsSheet goals={DEFAULT_GOALS} profile={null} onClose={none} onSave={none} />);
    expect(chips()).toEqual([
      ["Units", "Metric (kg, cm)", "true"],
      ["Units", "Imperial (lb, in)", "false"],
    ]);
    expect(container.querySelector("label button")).toBeNull();
  });

  it("how rested, and how bad", async () => {
    await render(<SleepSheet date={DAY} existing={null} onClose={none} onSaved={none} />);
    await tap("3");
    expect(chips().map((c) => c[2])).toEqual(["false", "false", "true", "false", "false"]);
    await render(<SymptomSheet date={DAY} onClose={none} onSaved={none} />);
    await tap("Headache");
    expect(chips().filter((c) => c[2] === "true").map((c) => c[1])).toEqual(["Headache"]);
  });

  it("units, activity and days, in the plan wizard", async () => {
    const profile = { ...DEFAULT_PROFILE, age: 32, sex: "male" as const };
    await render(<WizardScreen onComplete={none} profile={profile} />);
    await tap("I understand");
    await tap("Continue");
    expect(chips()).toEqual([["Units", "Metric", "true"], ["Units", "Imperial", "false"]]);
    expect(container.querySelector("label button")).toBeNull();
    await tap("Continue");
    await tap("3\u00d7 a week");
    expect(chips().filter((c) => c[2] === "true").map((c) => c[0])).toEqual([
      "How active is a typical day?",
      "Want to move most days?",
    ]);
    expect(chips().every((c) => c[2] !== null)).toBe(true);
  });
});
