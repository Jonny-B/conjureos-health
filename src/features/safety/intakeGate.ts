/**
 * Safety layer 1 — the intake gate.
 *
 * A short questionnaire at wizard step 2 can force the plan into `logging_only`
 * mode: food and weight logging with no calorie target. Three conditions trip
 * the gate: under-18, pregnant/postpartum, or a cardiac flag. So does losing
 * weight at, or down to, a weight below the healthy range (ConjureOS bug hunt
 * D11, SW1). This module is pure so every caller shares one source of truth for
 * "may this plan set a calorie target?".
 */

import type { GoalDirection, PlanMode, SafetyIntake } from "../../types";

/**
 * True when the intake forces logging-only. Under-18, pregnancy, and cardiac
 * advisories are all hard gates — we do not prescribe a diet in any of them.
 */
export function requiresLoggingOnly(intake: SafetyIntake): boolean {
  return intake.ageBand === "under_18" || intake.pregnant || intake.cardiacFlag;
}

/** Below this BMI an adult is underweight. This BMI itself is not. */
const LOWEST_HEALTHY_BMI = 18.5;

/** The one line said about it, under the weight it is about. */
export const LOW_WEIGHT_LINE =
  "That weight is below the healthy range for your height. Talk to a doctor or dietitian first.";

/** Whether a weight is below the healthy range for a height. False while either
 *  is unknown. Weights are kept to 0.01 kg, so one that rounds to the lowest
 *  healthy weight is healthy. */
export function belowHealthyWeight(weightKg: number | undefined, heightCm: number | undefined): boolean {
  if (weightKg == null || heightCm == null || heightCm <= 0) return false;
  return weightKg < LOWEST_HEALTHY_BMI * (heightCm / 100) ** 2 - 0.005;
}

/** What the weight gate looks at. */
export interface WeightAim {
  direction: GoalDirection;
  heightCm?: number;
  weightKg?: number;
  goalWeightKg?: number;
}

/**
 * True when the aim is to lose weight and the weight now, or the goal, is below
 * the healthy range. Gaining from there, or staying, is not gated.
 */
export function rulesOutWeightLoss({ direction, heightCm, weightKg, goalWeightKg }: WeightAim): boolean {
  return direction === "lose" && (belowHealthyWeight(weightKg, heightCm) || belowHealthyWeight(goalWeightKg, heightCm));
}

/**
 * Collapse a requested mode down to what's actually safe for this intake and
 * weight aim. Anything gated becomes `logging_only`; otherwise the requested
 * mode passes through untouched. Call this at plan creation so a stored
 * Plan.mode is always already-safe.
 */
export function resolveSafeMode(requested: PlanMode, intake: SafetyIntake, aim: WeightAim): PlanMode {
  return requiresLoggingOnly(intake) || rulesOutWeightLoss(aim) ? "logging_only" : requested;
}
