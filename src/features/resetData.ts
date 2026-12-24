/**
 * "Reset health data" (settings) — itemized, permanent history clears.
 *
 * Each item wipes ONE history: the food diary, weight history, exercise
 * (entries + daily check-offs), sleep, water, symptoms, the Ask Health
 * conversation, the current plan, or archived plans. "Clear all history" runs
 * the lot. The profile, units, safety check answers and saved foods aren't
 * histories; only "Delete everything" removes those.
 *
 * Nothing here runs on its own: a user's stored data is only ever deleted by
 * the user, from these rows. That includes the files the removed trainer left:
 * `coach.json`, its memory, which the "Current plan" row removes, and
 * `coach-chat.json`, which the "Ask Health" row removes. Nothing reads
 * either, and "Clear all history" removes both.
 *
 * A failure in one store never blocks the others, and is always reported:
 * nothing says "Cleared" while part of it is still stored. Clearing an
 * already-empty history is a no-op.
 */

import { getRepository } from "../data/repository";
import { removeFile, vfs } from "../bridge/vfs";
import { CUSTOM_FOODS_PATH } from "./foods/customFoods";
import { forgetFoods } from "./foods/foodSearch";
import { keepSafetyAnswers } from "./plan/planService";
import { removeNutritionSummary, SUMMARY_PATH } from "./sharedSummary";

/** One independently clearable slice of the user's history. */
export type HistoryKind =
  | "diary"
  | "weights"
  | "workouts"
  | "askHealth"
  | "sleep"
  | "water"
  | "symptoms"
  | "planHistory"
  | "plan";

/** The clearable history slices with their user-facing copy, in the order
 *  Settings lists them. Drives the reset UI so labels live beside the logic. */
export const HISTORY_ITEMS: { kind: HistoryKind; label: string; desc: string }[] = [
  { kind: "diary", label: "Food diary", desc: "Every logged meal and snack" },
  { kind: "weights", label: "Weight history", desc: "All weigh-ins and the trend graph" },
  { kind: "workouts", label: "Exercise", desc: "Exercise you've added or corrected" },
  { kind: "sleep", label: "Sleep", desc: "Every night you've recorded" },
  { kind: "water", label: "Water", desc: "Every drink you've logged" },
  { kind: "symptoms", label: "Symptoms", desc: "Everything under \u201cHow you felt\u201d" },
  { kind: "askHealth", label: "Ask Health", desc: "Your questions and the answers, including Find patterns" },
  {
    kind: "plan",
    label: "Current plan",
    desc: "Your goal, dates, daily targets and plan notes. Weigh-ins, diary and safety check answers are kept.",
  },
  { kind: "planHistory", label: "Past plans", desc: "Only the archive of previous plans" },
];

/** Run every step, past any that fails, then reject if one did. */
async function every(...steps: (() => Promise<void>)[]): Promise<void> {
  const errors: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length) throw errors[0];
}

/** The same for named steps, giving back the names of what is still stored. */
async function whatIsLeft(steps: [label: string, step: () => Promise<void>][]): Promise<string[]> {
  const left: string[] = [];
  for (const [label, step] of steps) {
    try {
      await step();
    } catch (err) {
      console.error("[conjure-health] could not delete:", label, err);
      left.push(label);
    }
  }
  return left;
}

/**
 * Permanently delete one slice of the user's history. DESTRUCTIVE and not
 * undoable: callers must confirm first. Rejects when any part of it is still
 * stored, after trying every part.
 */
export async function clearHistory(kind: HistoryKind): Promise<void> {
  const repo = await getRepository();
  switch (kind) {
    case "diary":
      return repo.clearDiary();
    case "weights":
      return repo.clearWeights();
    case "workouts":
      return repo.clearWorkoutHistory();
    case "sleep":
      return repo.clearSleep();
    case "water":
      return repo.clearWater();
    case "symptoms":
      return repo.clearSymptoms();
    case "askHealth":
      // The Ask Health conversation, from the home card and Find patterns,
      // and `coach-chat.json`, where older versions kept the questions asked
      // in-app. Ask Health never reads that file, since it can also hold the
      // removed trainer's replies (see features/ask/ask.ts), and this row is
      // how a user wipes it.
      return every(
        () => removeFile("ask-health.json"),
        () => removeFile("coach-chat.json"),
      );
    case "planHistory":
      return removeFile("plan-archive.json");
    case "plan":
      return every(
        // The ACTIVE plan. Nothing here used to clear it — "Past plans" only ever
        // removed the archive — so a user who cleared everything still landed on
        // the Plan tab with their old plan intact. The safety check answers on it
        // stay, with the profile: they decide what may be shown without a plan.
        async () => {
          await keepSafetyAnswers();
          await repo.clearPlan();
        },
        // The plan's daily targets were copied into the stored goals.
        () => repo.clearGoals(),
        // `coach.json` is the memory the removed trainer kept: a narrative
        // ABOUT the plan, so it goes with the plan. Nothing reads it and it has
        // no row of its own, so this is how a user wipes it. The Ask Health
        // conversation is deliberately NOT cleared here: those are the user's
        // own questions, they have their own row, and they outlive any one plan.
        () => removeFile("coach.json"),
      );
  }
}

/** Clear every history above, with the foods looked up and the summary made
 *  from the diary. Returns the names of what could not be cleared. */
export function clearAllHistories(): Promise<string[]> {
  return whatIsLeft([...historySteps(), ["Foods you looked up", () => forgetFoods()], SUMMARY_STEP]);
}

/**
 * Delete everything the app keeps about the person: every history, the
 * profile and units, and the foods they typed in or corrected. Returns the
 * names of what could not be deleted.
 *
 * The two records of what the person agreed to stay as they are. They hold
 * no health data, and without them the app would ask again as if it had never
 * been answered.
 */
export async function deleteEverything(): Promise<string[]> {
  const repo = await getRepository();
  return whatIsLeft([
    ...historySteps(),
    ["Profile and units", () => repo.clearProfile()],
    ["Saved foods", () => every(() => removeFile(CUSTOM_FOODS_PATH), () => forgetFoods(true))],
    ["Older copies of your files", async () => every(...(await conflictCopies()).map((name) => () => removeFile(name)))],
    SUMMARY_STEP,
  ]);
}

/** ConjureOS keeps the losing copy of a file two devices changed beside it, as
 *  `store.json.conflict.<ms>` (`.conflict-<ms>` from older phones). */
const conflictCopies = async (): Promise<string[]> =>
  (await vfs.ls("")).filter((name) => /\.conflict[.-]\d+$/.test(name));

/** Whether the app keeps anything about the person, here or in the account's
 *  files. When that cannot be told, it says yes. */
export async function anythingStored(): Promise<boolean> {
  try {
    if (await (await getRepository()).holdsAnything()) return true;
    for (const f of ["ask-health.json", "coach-chat.json", "coach.json", "plan-archive.json", CUSTOM_FOODS_PATH, "food-cache.json", SUMMARY_PATH])
      if (await vfs.exists(f)) return true;
    // The store's copies it has looked into, and an agreement is not about them.
    return (await conflictCopies()).some((name) => !/^store\.json|-consent\.json/.test(name));
  } catch {
    return true;
  }
}

const historySteps = (): [string, () => Promise<void>][] =>
  HISTORY_ITEMS.map(({ kind, label }) => [label, () => clearHistory(kind)]);

/** Derived from the diary and read by ConjureOS Chat, so it goes with it (#1230). */
const SUMMARY_STEP: [string, () => Promise<void>] = [
  "Summary for ConjureOS Chat",
  async () => {
    if (!(await removeNutritionSummary())) throw new Error("not removed");
  },
];

/**
 * The history rows Settings should actually offer: every one. Each row is a
 * slice a visible feature produces, and the files no feature reads have no
 * row of their own (they go with "Current plan" and "Ask Health", above), so
 * nothing is hidden. "Clear all history" walks the same list, so it keeps
 * meaning all.
 */
export function visibleHistoryItems(): typeof HISTORY_ITEMS {
  return HISTORY_ITEMS;
}
