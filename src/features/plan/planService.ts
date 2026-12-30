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

import type { Goals, Plan, PlanGoal, PlanTargets, Profile, SafetyIntake, Sex } from "../../types";
import { DEFAULT_PROFILE } from "../../types";
import { changeAnswers, joinAnswers } from "../../data/mergeStores";
import { getRepository } from "../../data/repository";
import { persist, sayNotSaved } from "../../data/saveFailure";
import { loggingGoals } from "./display";
import { kcalFloor, modeTracksFood, newerThanTyped, planTracksCalories, safetyAnswers } from "./model";
import { deriveDirection, recommendGoals } from "../goals";
import { requiresLoggingOnly } from "../safety/intakeGate";

/** The body stats the person changed in the wizard. One they left as it opened
 *  is absent: another device may have changed it since. */
export interface WizardBody {
  sex?: Profile["sex"];
  heightCm?: number;
  weightKg?: number;
  /** The latest weigh-in, where the weight box was left at it. The plan is worked
   *  out from it, and it never replaces a weight that was typed. */
  weighedKg?: number;
  /** Null when the person emptied it. */
  goalWeightKg?: number | null;
  age?: number;
  activityLevel?: Profile["activityLevel"];
  units?: Profile["units"];
  /** For a new plan: the same with every box as it read, changed here or not. */
  shown?: WizardBody;
}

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

/** The weight a plan is worked out from. */
const weightNow = (profile: Profile, b: WizardBody): number => b.weightKg ?? b.weighedKg ?? profile.weightKg;

/**
 * Merge the body stats the person changed onto the stored profile. Shared by
 * plan creation and in-place plan edits so both reconcile the profile
 * identically. Storage stays metric — the wizard's `PlanFields` already convert
 * display→kg before we get here.
 */
function mergeBodyIntoProfile(base: Profile, b: WizardBody): Profile {
  const { placeholderStats, ...known } = base;
  const goalWeightKg = b.goalWeightKg === undefined ? base.goalWeightKg : (b.goalWeightKg ?? undefined);
  // Body stats are the person's own once they have given a weight, or weighed in.
  const unknown = placeholderStats && b.weightKg == null && b.weighedKg == null;
  return {
    ...known,
    ...(unknown ? { placeholderStats } : {}),
    sex: b.sex ?? base.sex,
    heightCm: b.heightCm ?? base.heightCm,
    weightKg: placeholderStats ? weightNow(base, b) : (b.weightKg ?? base.weightKg),
    ...(b.weightKg != null ? { weightTypedAt: new Date().toISOString() } : {}),
    goalWeightKg,
    age: b.age ?? base.age,
    activityLevel: b.activityLevel ?? base.activityLevel,
    direction: deriveDirection(unknown ? undefined : weightNow(base, b), goalWeightKg),
    units: b.units ?? base.units,
  };
}

/** A plan the safety check gates: a log, with no calorie target. */
const withoutTarget = (): Pick<Plan, "mode" | "goals" | "targets"> => ({ mode: "logging_only", goals: loggingGoals(), targets: { dailyCalories: null } });

/** What a wizard's save starts from. */
export interface CommitContext {
  currentProfile: Profile | null;
  currentGoals: Goals;
  /** The safety answers the wizard opened with, null for none. Absent: those in force. */
  seen?: Partial<SafetyIntake> | null;
}

const blankProfile = (): Profile => ({ ...DEFAULT_PROFILE, placeholderStats: true });

/** The profile as stored by now: another device may have changed it since the
 *  screen that saves was opened, or since the last save here. */
const storedProfile = async (otherwise: Profile | null): Promise<Profile> =>
  (await (await getRepository()).getProfile().catch(() => null)) ?? otherwise ?? blankProfile();

/** The profile to save with a new plan. None stored by now means everything was
 *  deleted on another device since the wizard opened: its boxes are all there is. */
async function profileWith(body: WizardBody, currentProfile: Profile | null): Promise<Profile> {
  const repo = await getRepository();
  const stored = await repo.getProfile().catch(() => currentProfile);
  if (!stored && body.shown) return mergeBodyIntoProfile(blankProfile(), body.shown);
  const base = stored ?? currentProfile ?? blankProfile();
  const next = mergeBodyIntoProfile(base, body);
  if (body.weightKg != null || body.weighedKg == null) return next;
  // The plan was worked out from the last weigh-in, which only counts over the
  // profile's weight until there is a plan (`atWeightNow`). A weight typed since
  // on another device stands.
  const [last] = await repo.listWeights().catch(() => []);
  return last && newerThanTyped(last, base) ? { ...next, weightKg: body.weighedKg } : next;
}

/** The answers in force with those the person gave in the wizard. An age that
 *  was typed is an answer, also when it is in the same band. */
const answersGiven = (before: SafetyIntake | undefined, ctx: CommitContext, edited: SafetyIntake, body?: WizardBody): SafetyIntake =>
  changeAnswers(before, ctx.seen === undefined ? (before ?? null) : ctx.seen, edited, Date.now(), body?.age != null ? ["ageBand"] : []);

/** The plan and profile just saved, with the answers in force by now: a save takes
 *  in what other devices saved. When one of those rules out the target the
 *  review showed (`edited` does not), the person is told why there is none. */
async function withAnswersNow(plan: Plan, profile: Profile, edited: SafetyIntake | undefined): Promise<{ plan: Plan; profile: Profile }> {
  const safety = joinAnswers(safetyAnswers(plan, profile), safetyAnswers(await loadPlan(), await storedProfile(profile)));
  if (!safety) return { plan, profile };
  if (edited && !requiresLoggingOnly(edited) && requiresLoggingOnly(safety)) {
    sayNotSaved("This plan has no calorie target, because of an answer you gave on another device. You can see your answers in Edit plan.");
  }
  return { plan: { ...plan, safety }, profile: { ...profile, safety } };
}

/** Keep the plan's safety answers with the profile, so that they outlive it.
 *  Rejects when they could not be saved: the plan must not go before that. */
export async function keepSafetyAnswers(): Promise<void> {
  const repo = await getRepository();
  const [plan, profile] = await Promise.all([repo.getPlan(), repo.getProfile()]);
  if (plan?.safety) await repo.saveProfile({ ...(profile ?? blankProfile()), safety: safetyAnswers(plan, profile) });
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
  const before = safetyAnswers(await loadPlan(), await storedProfile(ctx.currentProfile));
  const safety = answersGiven(before, ctx, created.safety, ctx.body);
  const plan: Plan = { ...created, safety, ...(created.mode !== "logging_only" && requiresLoggingOnly(safety) ? withoutTarget() : {}) };
  await persist("your plan", repo.savePlan(plan));

  // ALWAYS persist a profile once a plan exists — never leave store.json.profile
  // null. A null profile makes the cog fall back to DEFAULT_PROFILE (and older
  // code could then cement those defaults), which reads as "my stats reverted to
  // default" after a reload. Fall back to the current profile, else DEFAULT.
  const profile: Profile = { ...(await profileWith(ctx.body ?? {}, ctx.currentProfile)), safety };
  await persist("your profile", repo.saveProfile(profile));

  const goals = targetsToGoals(plan, ctx.currentGoals);
  if (plan.targets?.dailyCalories != null) {
    await persist("your daily targets", repo.saveGoals(goals));
  }
  return { ...(await withAnswersNow(plan, profile, created.safety)), goals };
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

/** Save the daily targets someone typed. Null, with nothing saved, when the
 *  calories are under the floor: one saved before this was checked stays as it
 *  is until it is edited. */
export async function saveTypedTargets(plan: Plan, typed: Goals, sex: Sex | undefined): Promise<Plan | null> {
  if (typed.calories < kcalFloor(sex)) return null;
  return (await updatePlan(plan, { targets: goalsToTargets(typed) }, { currentGoals: typed })).plan;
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
  const current = await storedProfile(ctx.currentProfile);
  const before = safetyAnswers(plan, current);
  const safety = patch.safety ? answersGiven(before, ctx, patch.safety, body) : before;
  const profile: Profile = { ...mergeBodyIntoProfile(current, body), ...(safety ? { safety } : {}) };
  const repo = await getRepository();
  await persist("your profile", repo.saveProfile(profile));

  const now: Profile = { ...profile, weightKg: weightNow(profile, body) };
  const gated = !planTracksCalories(plan, now);
  const targets: PlanTargets = gated
    ? { dailyCalories: null }
    : modeTracksFood(plan.mode)
      ? goalsToTargets(recommendGoals(now))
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
  return { ...(await withAnswersNow(next, profile, patch.safety)), goals };
}
