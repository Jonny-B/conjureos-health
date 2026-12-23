/**
 * Plan service — the single API surface for the active plan.
 *
 * Everything that reads or writes a plan goes through here: the wizard (create
 * and edit) and the Plan tab (targets). Screens never call `getRepository()`
 * for plan ops or hand-spread `{ ...plan }` inline anymore — that glue lived in
 * three places and drifted. This module also owns the reconciliation between the three
 * previously-disjoint stores (Plan ↔ Profile ↔ Goals) so a plan actually
 * informs the diary and body stats aren't entered twice.
 *
 * A write that fails is reported through `persist` (logged, and the user is
 * told) and the returned in-memory plan stays authoritative for the session.
 */

import type { AgeBand, Goals, Plan, PlanGoal, PlanTargets, Profile, SafetyIntake } from "../../types";
import { DEFAULT_PROFILE } from "../../types";
import { getRepository } from "../../data/repository";
import { persist } from "../../data/saveFailure";
import { loggingGoals } from "./display";
import { modeTracksFood, planTracksCalories, safetyAnswers } from "./model";
import { recommendGoals } from "../goals";
import { requiresLoggingOnly } from "../safety/intakeGate";

/** Body stats the wizard collects, reconciled into the Profile on commit. */
export interface WizardBody {
  sex?: Profile["sex"];
  heightCm?: number;
  weightKg?: number;
  /** Null when the person left it empty; absent when it was not asked. */
  goalWeightKg?: number | null;
  /** Exact age (preferred); ageBand is the coarse fallback. */
  age?: number;
  ageBand?: AgeBand;
  activityLevel?: Profile["activityLevel"];
  direction?: Profile["direction"];
  units?: Profile["units"];
}

/** Coarse age bands → a representative age for Mifflin-based recompute later. */
const AGE_FOR_BAND: Record<AgeBand, number> = {
  under_18: 16,
  "18_39": 28,
  "40_59": 50,
  "60_plus": 68,
};

/** Load the active plan, or null (Supabase throws → treated as no plan). */
export async function loadPlan(): Promise<Plan | null> {
  const repo = await getRepository();
  return repo.getPlan().catch(() => null);
}

/** The same, with what other devices saved taken in first: for a change made to
 *  a plan that was opened a while ago. */
export async function latestPlan(): Promise<Plan | null> {
  await (await getRepository()).refresh();
  return loadPlan();
}

/**
 * The effective daily targets the diary should show: the plan's targets when it
 * tracks food, else the separately-stored Goals. Missing macros fall back to
 * the stored ones so a plan that only pinned calories still shows sane macros.
 */
export function targetsToGoals(plan: Plan | null, stored: Goals): Goals {
  const t = plan?.targets;
  if (t && t.dailyCalories != null) {
    return {
      calories: t.dailyCalories,
      protein: t.protein ?? stored.protein,
      carbs: t.carbs ?? stored.carbs,
      fat: t.fat ?? stored.fat,
    };
  }
  return stored;
}

/** Build PlanTargets from an explicit Goals object (settings edits). */
export function goalsToTargets(goals: Goals): PlanTargets {
  return {
    dailyCalories: goals.calories,
    protein: goals.protein,
    carbs: goals.carbs,
    fat: goals.fat,
  };
}

/** What a plan commit produced. All three are already persisted; they're
 *  returned so the caller can update React state without re-reading. */
export interface CommitResult {
  plan: Plan;
  profile: Profile | null;
  goals: Goals;
}

/**
 * Merge the wizard's body stats onto a profile (each field falls back to the
 * base when the wizard didn't collect it). Shared by plan creation and in-place
 * plan edits so both reconcile the profile identically. Storage stays metric —
 * the wizard's `PlanFields` already convert display→kg before we get here.
 */
export function mergeBodyIntoProfile(base: Profile, b: WizardBody): Profile {
  const { placeholderStats, ...known } = base;
  return {
    ...known,
    // Body stats are the person's own once they have given a weight.
    ...(placeholderStats && b.weightKg == null ? { placeholderStats } : {}),
    sex: b.sex ?? base.sex,
    heightCm: b.heightCm ?? base.heightCm,
    weightKg: b.weightKg ?? base.weightKg,
    goalWeightKg: b.goalWeightKg === undefined ? base.goalWeightKg : (b.goalWeightKg ?? undefined),
    // Prefer the exact age; fall back to the age-band's representative age.
    age: b.age ?? (b.ageBand ? AGE_FOR_BAND[b.ageBand] : base.age),
    activityLevel: b.activityLevel ?? base.activityLevel,
    direction: b.direction ?? base.direction,
    units: b.units ?? base.units,
  };
}

const SAFETY_ANSWERS = ["ageBand", "pregnant", "cardiacFlag", "ageGiven", "sexGiven"] as const;

/** The answers in force (`before`) with what the person changed of them. `seen`
 *  is what the wizard opened with, null when it opened with none: an answer given
 *  on another device since then is not taken back by a screen that never showed
 *  it. A change is dated after any this device has seen, so that a slow clock
 *  does not make it the older one. */
function editedAnswers(before: SafetyIntake | undefined, seen: SafetyIntake | null | undefined, edited: SafetyIntake): SafetyIntake {
  const said = (s: SafetyIntake | null | undefined, field: (typeof SAFETY_ANSWERS)[number]) => s?.[field] || false;
  const changed = SAFETY_ANSWERS.filter((field) => said(seen, field) !== said(edited, field));
  if (before && !changed.length) return { ...before, activityLevel: edited.activityLevel };
  const last = Date.parse(before?.answeredAt ?? "");
  return {
    ...(before ?? edited),
    activityLevel: edited.activityLevel,
    ...Object.fromEntries(changed.map((field) => [field, edited[field]])),
    answeredAt: new Date(Math.max(Date.now(), Number.isNaN(last) ? 0 : last + 1)).toISOString(),
  };
}

/** A plan the safety check gates: a log, with no calorie target. */
const withoutTarget = (): Pick<Plan, "mode" | "goals" | "targets"> => ({ mode: "logging_only", goals: loggingGoals(), targets: { dailyCalories: null } });

/** What a wizard's save starts from. */
export interface CommitContext {
  currentProfile: Profile | null;
  currentGoals: Goals;
  /** The safety answers the wizard opened with, null for none. Absent: those in force. */
  seen?: SafetyIntake | null;
}

/** The profile as stored by now: another device may have changed it since the
 *  screen that saves was opened. */
const storedProfile = async (ctx: CommitContext): Promise<Profile | null> =>
  (await (await getRepository()).getProfile().catch(() => null)) ?? ctx.currentProfile;

/**
 * The profile with the safety answers in force on it. Every save of a profile
 * goes through this or writes new answers: two devices merge the profile as one
 * value, so a later copy saved without them would win over one that has them.
 */
export function withSafetyAnswers(profile: Profile, plan: Plan | null): Profile {
  const safety = safetyAnswers(plan, profile);
  return safety && safety !== profile.safety ? { ...profile, safety } : profile;
}

/** Keep the plan's safety answers with the profile, so that they outlive it.
 *  Rejects when they could not be saved: the plan must not go before that. */
export async function keepSafetyAnswers(): Promise<void> {
  const repo = await getRepository();
  const [plan, profile] = await Promise.all([repo.getPlan(), repo.getProfile()]);
  if (!plan?.safety) return;
  const next = withSafetyAnswers(profile ?? { ...DEFAULT_PROFILE, placeholderStats: true }, plan);
  if (next !== profile) await repo.saveProfile(next);
}

/**
 * Persist a newly-created plan and reconcile the other two stores:
 *  - merge the wizard's body stats into the Profile (so Trends/BMI work and the
 *    user never re-enters height/weight in settings), and
 *  - project the plan's targets into stored Goals (so the diary rings match even
 *    on code paths that read Goals directly).
 * The safety answers go on both. When an answer from another device rules the
 * calorie target out, the plan is saved without one.
 */
export async function commitNewPlan(
  created: Plan,
  ctx: CommitContext & { body?: WizardBody },
): Promise<CommitResult> {
  const repo = await getRepository();
  const current = await storedProfile(ctx);
  const before = safetyAnswers(await loadPlan(), current);
  const safety = editedAnswers(before, ctx.seen === undefined ? before : ctx.seen, created.safety);
  const plan: Plan = { ...created, safety, ...(created.mode !== "logging_only" && requiresLoggingOnly(safety) ? withoutTarget() : {}) };
  await persist("your plan", repo.savePlan(plan));

  let profile = current;
  const b = ctx.body;
  if (b && (b.heightCm != null || b.weightKg != null || b.sex != null || b.age != null)) {
    profile = mergeBodyIntoProfile(current ?? { ...DEFAULT_PROFILE, placeholderStats: true }, b);
  }
  // ALWAYS persist a profile once a plan exists — never leave store.json.profile
  // null. A null profile makes the cog fall back to DEFAULT_PROFILE (and older
  // code could then cement those defaults), which reads as "my stats reverted to
  // default" after a reload. Fall back to the current profile, else DEFAULT.
  const finalProfile: Profile = { ...(profile ?? { ...DEFAULT_PROFILE, placeholderStats: true }), safety };
  await persist("your profile", repo.saveProfile(finalProfile));
  profile = finalProfile;

  const goals = targetsToGoals(plan, ctx.currentGoals);
  if (plan.targets?.dailyCalories != null) {
    await persist("your daily targets", repo.saveGoals(goals));
  }
  return { plan, profile, goals };
}

/** The plan fields an edit may change. Deliberately excludes `id`, and a
 *  legacy plan's `program`, which patching carries forward untouched. */
export interface PlanPatch {
  mode?: Plan["mode"];
  /** Weekly exercise-days target; 0 clears it (see Plan.weeklyExerciseDays). */
  weeklyExerciseDays?: number;
  goals?: PlanGoal[];
  targets?: PlanTargets;
  startDate?: string;
  endDate?: string;
  durationWeeks?: number;
  safety?: Plan["safety"];
}

const PLAN_ARCHIVE_PATH = "plan-archive.json";

/**
 * Archive the outgoing plan so history/insight survives a "start a new plan"
 * reset. Keeps the 20 most recent, newest first.
 *
 * Diary, weight, and exercise history live in separate stores and are never
 * touched here. Best-effort: a failed write is swallowed rather than
 * blocking the new plan.
 */
export async function archivePlan(plan: Plan): Promise<void> {
  try {
    const { readJson, writeJson } = await import("../../bridge/vfs");
    const prev = await readJson<Plan[]>(PLAN_ARCHIVE_PATH, []);
    const next = [{ ...plan }, ...prev].slice(0, 20);
    await writeJson(PLAN_ARCHIVE_PATH, next);
  } catch {
    /* archiving is best-effort */
  }
}

/**
 * Patch the plan (mode / plan-goals / targets) from the settings editor, persist
 * it, and re-project targets into stored Goals when they changed.
 */
export async function updatePlan(
  plan: Plan,
  patch: PlanPatch,
  ctx: { currentGoals: Goals },
): Promise<{ plan: Plan; goals: Goals }> {
  const next: Plan = { ...plan, ...patch };
  const repo = await getRepository();
  await persist("your plan", repo.savePlan(next));
  const goals = targetsToGoals(next, ctx.currentGoals);
  if (patch.targets && next.targets?.dailyCalories != null) {
    await persist("your daily targets", repo.saveGoals(goals));
  }
  return { plan: next, goals };
}

// ── Editing an existing plan: new vs modify-in-place ───────────────────

/** The wizard answers that decide whether an edit forks a new plan. */
export interface PlanEditAnswers {
  mode: Plan["mode"];
  goalText: string;
  startDate: string;
}

/** What an edit does: fork a brand-new plan (archiving the old one) or patch
 *  the existing one in place, keeping its id and goals. */
export type PlanEditDecision = "new" | "modify";

const normGoal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Decide whether editing a plan should regenerate a brand-new plan or modify
 * the existing one in place. Owner-locked trigger: a change to the GOAL TEXT,
 * the MODE, or the START DATE means the plan itself is different → new plan
 * (archive + regenerate). Everything else (end date, calories/macros, goal
 * weight, activity, weekly movement days) is a tune of the same plan → modify
 * in place, keeping the plan id and goals.
 *
 * Legacy plans created before `goalText` was persisted can't be diffed on text,
 * so for those only mode/start-date fork a new plan (a freshly typed goal won't
 * surprise-archive an old plan the user is just tweaking).
 */
export function decidePlanEdit(plan: Plan, next: PlanEditAnswers): PlanEditDecision {
  if (next.mode !== plan.mode) return "new";
  if (next.startDate !== plan.startDate) return "new";
  if (plan.goalText != null && normGoal(next.goalText) !== normGoal(plan.goalText)) return "new";
  return "modify";
}

/**
 * Modify the active plan in place from an edit that didn't change its identity.
 * Keeps the plan id and the plan goals (and a legacy plan's `program`) — but
 * re-merges body stats into the profile and RECOMPUTES the daily calorie
 * target from that updated profile.
 *
 * The recompute is the fix for the old cog behaviour, where editing goal weight
 * only moved `profile.direction` and never touched the calorie target, so the
 * diary ring never changed. Targets only recompute when the mode tracks food; a
 * legacy get-fit plan keeps whatever (null) target it had. A plan the safety
 * check gates gets no target and the built-in goals, whatever it stored: older
 * versions had the AI write those (bug hunt D8 H4).
 */
export async function modifyPlanInPlace(
  plan: Plan,
  body: WizardBody,
  patch: Pick<PlanPatch, "endDate" | "durationWeeks" | "weeklyExerciseDays" | "safety">,
  ctx: CommitContext,
): Promise<CommitResult> {
  const current = await storedProfile(ctx);
  const before = safetyAnswers(plan, current);
  const safety = patch.safety ? editedAnswers(before, ctx.seen === undefined ? before : ctx.seen, patch.safety) : before;
  const profile: Profile = {
    ...mergeBodyIntoProfile(current ?? { ...DEFAULT_PROFILE, placeholderStats: true }, body),
    ...(safety ? { safety } : {}),
  };
  const repo = await getRepository();
  await persist("your profile", repo.saveProfile(profile));

  const gated = !planTracksCalories(plan, profile);
  const targets: PlanTargets = gated
    ? { dailyCalories: null }
    : modeTracksFood(plan.mode)
      ? goalsToTargets(recommendGoals(profile))
      : plan.targets ?? { dailyCalories: null };

  // Goals and mode are patched only for a gated plan; otherwise updatePlan's
  // spread preserves them, along with a legacy plan's program.
  const { plan: next, goals } = await updatePlan(
    plan,
    {
      targets,
      ...patch,
      ...(safety ? { safety } : {}),
      ...(gated ? { mode: "logging_only" as const, goals: loggingGoals() } : {}),
    },
    { currentGoals: ctx.currentGoals },
  );
  return { plan: next, profile, goals };
}
