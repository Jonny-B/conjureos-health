/**
 * Intermediate shapes for plan generation (P2). The wizard collects a
 * `PlanInput`; the AI (or a fallback template) produces a `GeneratedPlan`; the
 * validator checks it; then it's assembled into the persisted domain `Plan`
 * (src/types.ts). Kept separate from the domain model so generate/validate/
 * fallback can share these without importing each other.
 */

import type { Plan, PlanGoal, PlanMode, Profile, SafetyIntake, Sex, WeightEntry } from "../../types";
import { answersOn, joinAnswers } from "../../data/mergeStores";
import { todayISO } from "../diary";
import { deriveDirection } from "../goals";
import { requiresLoggingOnly, rulesOutWeightLoss } from "../safety/intakeGate";

/** Everything the wizard gathers before generating a plan. */
export interface PlanInput {
  mode: PlanMode;
  /** Free-text goal, e.g. "lose a few pounds and feel less winded". */
  goalText: string;
  /** Plan length in weeks (derived from the start/end dates). */
  durationWeeks: number;
  /** Inclusive plan dates (YYYY-MM-DD); start defaults to today. */
  startDate?: string;
  endDate?: string;
  /** Required when calorie tracking (eat_better). */
  heightCm?: number;
  weightKg?: number;
  /** Target weight in kg (lose/gain goals); referenced in the plan. */
  goalWeightKg?: number;
  /** Age in years (for the calorie estimate). */
  age?: number;
  /** Used for the sex-specific kcal floor + calorie estimate. */
  sex?: Sex;
  /** Daily calorie target computed locally from the profile (Mifflin). When
   *  set, it fills/overrides the AI's number so a missing AI target can't force
   *  the fallback template — see createPlan. */
  calorieTarget?: number | null;
  /** The user's display-unit preference. Storage stays metric; this only tells
   *  the generator to write user-facing TEXT (summary, goal labels) in the
   *  units the user actually reads. */
  units?: "metric" | "imperial";
  safety: SafetyIntake;
}

/** One goal as emitted by generation, before it becomes a PlanGoal (+ id). */
export interface GeneratedGoal {
  label: string;
  kind: PlanGoal["kind"];
  /** Machine hint, e.g. the kcal number for a nutrition goal. */
  detail?: string;
}

/** The raw plan a generator (AI or template) produces, pre-validation. */
export interface GeneratedPlan {
  /** One-line framing shown on the review step. */
  summary: string;
  /** Daily calorie target when the mode tracks food; null otherwise. */
  dailyCalorieTarget: number | null;
  goals: GeneratedGoal[];
}

/** Sex-specific daily calorie floor (kcal). Below this a plan is rejected, and a
 *  target someone types is not saved. */
export function kcalFloor(sex: Sex | undefined): number {
  if (sex === "female") return 1200;
  return 1500; // male + unspecified default
}

/** Whether this mode tracks food (and therefore needs a calorie target). A
 *  stored legacy "both" plan still does; a legacy "get_fit" one never did. */
export function modeTracksFood(mode: PlanMode): boolean {
  return mode === "eat_better" || mode === "both";
}

/** The part of a plan the safety check looks at. */
type Checked = Pick<Plan, "mode" | "safety" | "createdAt"> | null | undefined;

/**
 * The safety check answers in force: each as it was given last, on the plan or
 * with the profile. They outlive the plan, and either can come from another
 * device, or from an older version that writes only the plan's.
 */
export function safetyAnswers(plan: Checked, profile: Profile | null | undefined): SafetyIntake | undefined {
  return joinAnswers(answersOn(plan), profile?.safety);
}

/**
 * Whether the user logs food against a calorie target at all.
 *
 * False for anyone the safety check gates: under 18, pregnant or postpartum,
 * with a heart condition, or losing weight below the healthy range
 * (features/safety/intakeGate.ts). That is a `logging_only` plan, the mode the
 * check forces; the latest answers and weights, when the plan is gone or older
 * than they are; and an age under 18 on the profile, whatever else is stored.
 * Those users log food with no budget, so nothing (the
 * diary, Ask Health, or another app reading through an action) may show them a
 * target, a "remaining", or an "over". Callers outside the app get this boolean
 * and never the reason: handing out the mode would tell them which applies.
 *
 * Everyone else tracks against a target, including someone with no plan yet
 * (the default goals) and a legacy get-fit plan (the stored goals).
 */
export function planTracksCalories(plan: Checked, profile: Profile | null | undefined): boolean {
  return plan?.mode !== "logging_only" && !targetRuledOut(plan, profile);
}

/**
 * What rules a target out: what the person answered, their age included, or a
 * weight below the healthy range while the plan is to lose. Null for nothing: a
 * `logging_only` plan can be from before they answered otherwise. The direction
 * is the stored one, which the stored target was worked out for, so a plan from
 * before the weight was checked comes right with nothing rewritten.
 */
export function noTargetBecause(plan: Checked, profile: Profile | null | undefined): "answers" | "weight" | null {
  if (profile && profile.age < 18) return "answers";
  const answers = safetyAnswers(plan, profile);
  if (answers && requiresLoggingOnly(answers)) return "answers";
  return profile && !profile.placeholderStats && rulesOutWeightLoss(profile) ? "weight" : null;
}

export function targetRuledOut(plan: Checked, profile: Profile | null | undefined): boolean {
  return noTargetBecause(plan, profile) !== null;
}

/** Whether a weigh-in is from after this moment. On the same day only one known to
 *  have been saved later is. */
function weighedAfter({ date, savedAt }: WeightEntry, at: string): boolean {
  const day = todayISO(new Date(at));
  return date > day || (date === day && savedAt != null && savedAt > at);
}

/** Whether a weigh-in is newer than the weight the person typed last. */
export function newerThanTyped(weighIn: WeightEntry, profile: Profile | null | undefined): boolean {
  return !profile?.weightTypedAt || weighedAfter(weighIn, profile.weightTypedAt);
}

/** Whether the stored weight is the one the plan was worked out from: its direction
 *  follows from it. A version before 1.48.0 worked a plan out from the weigh-in and
 *  kept the weight the profile had. */
const madeWithItsWeight = (p: Profile): boolean => deriveDirection(p.weightKg, p.goalWeightKg) === p.direction;

/** The profile at the person's weight by now: the newest weigh-in, unless a weight
 *  typed since stands, or the plan is newer, whose weight was typed or weighed
 *  when it was made. */
export function atWeightNow(profile: Profile | null, plan: Checked, weighIn: WeightEntry | undefined): Profile | null {
  if (!profile || !weighIn || !newerThanTyped(weighIn, profile)) return profile;
  if (plan && !weighedAfter(weighIn, plan.createdAt) && madeWithItsWeight(profile)) return profile;
  return { ...profile, weightKg: weighIn.weightKg };
}

/** The ages older versions filled in themselves: 30 to start with, 28 for a box
 *  that was emptied. */
const FILLED_IN_AGES = [28, 30];

/**
 * The age and sex the person gave, each undefined where nobody did. Older
 * versions started at 30 and Female and kept no word of which was chosen, so
 * those are taken as unanswered until the person gives them here. So is an age
 * that does not fit what they answered last about being under 18.
 */
export function givenStats(plan: Checked, profile: Profile | null | undefined): { age?: number; sex?: Sex } {
  if (!profile) return {};
  const answers = safetyAnswers(plan, profile);
  const fits = !answers || (answers.ageBand === "under_18") === profile.age < 18;
  return {
    ...(fits && (answers?.ageGiven || !FILLED_IN_AGES.includes(profile.age)) ? { age: profile.age } : {}),
    ...(answers?.sexGiven || profile.sex !== "female" ? { sex: profile.sex } : {}),
  };
}
