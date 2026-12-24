/**
 * How a plan should be DESCRIBED now that workouts live in their own app.
 *
 * Plans from before that move keep their mode and workout goals on disk —
 * nothing was migrated. Rendered verbatim they leak into a nutrition-only app:
 * it once showed "Eat better + train" over a Murph strength session.
 *
 * These helpers are the display-side guard. They change nothing on disk.
 */

import type { Plan, PlanGoal, PlanMode, Profile } from "../../types";
import { fallbackPlan } from "./fallbackTemplates";
import { planTracksCalories } from "./model";

const MODE_LABEL: Record<PlanMode, string> = {
  eat_better: "Eat better",
  logging_only: "Logging",
  // Legacy modes read as the food half of themselves: the only half this app
  // can act on.
  both: "Eat better",
  get_fit: "Eat better",
};

/** Mode label as the plan should read. */
export function planModeLabel(plan: Plan): string {
  return MODE_LABEL[plan.mode] ?? plan.mode;
}

/** The goals of a plan with no calorie target: the built-in ones, always. */
export function loggingGoals(): PlanGoal[] {
  return fallbackPlan("logging_only").goals.map((g, i) => ({ ...g, id: `log-${i}` }));
}

/**
 * The plan's goals minus workout goals, which only legacy plans carry. They
 * stay ON the plan; they are just never shown.
 *
 * A `logging_only` plan has the built-in goals whatever it stores: versions
 * before bug hunt D8 H4 had the AI write a diet for people the safety check
 * gates, and nothing else ever put goals on such a plan.
 */
export function visiblePlanGoals(plan: Plan): PlanGoal[] {
  if (plan.mode === "logging_only") return loggingGoals();
  return plan.goals.filter((g) => g.kind !== "workout");
}

/**
 * The plan as every screen may show it. For someone the safety check gates
 * that is a logging plan, also when the stored one has a target: it was made
 * before their latest answers, or on another device.
 */
export function planToShow(plan: Plan | null, profile: Profile | null): Plan | null {
  if (!plan || planTracksCalories(plan, profile)) return plan;
  return { ...plan, mode: "logging_only", goals: loggingGoals(), targets: { dailyCalories: null } };
}
