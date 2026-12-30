// @vitest-environment jsdom
/**
 * No weight-loss target at, or down to, a weight below the healthy range for the
 * person's height, and none saved under the app's own floor (ConjureOS bug hunt
 * D11, SW1). The finding: a woman of 25, 170 cm and 45 kg, with 38 kg as her
 * goal, was set 1,200 calories a day.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GOALS, DEFAULT_PROFILE, type Plan, type Profile, type SafetyIntake } from "../../types";
import { __resetRepository, getRepository } from "../../data/repository";
import { vfs } from "../../bridge/vfs";
import { effectiveTargets, whyNoTarget } from "../dataApi";
import { bmi } from "../goals";
import { planToShow } from "../plan/display";
import { atWeightNow, noTargetBecause, planTracksCalories } from "../plan/model";
import { commitNewPlan, modifyPlanInPlace, saveTypedTargets } from "../plan/planService";
import { buildNutritionSummary } from "../sharedSummary";
import { inToCm, lbToKg } from "../units";
import { belowHealthyWeight, resolveSafeMode, rulesOutWeightLoss } from "./intakeGate";

const safety: SafetyIntake = { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "sedentary" };
const thin: Profile = { ...DEFAULT_PROFILE, age: 25, heightCm: 170, weightKg: 45, goalWeightKg: 38, direction: "lose" };
/** As the version before this one stored it. */
const plan: Plan = {
  id: "p1", mode: "eat_better", durationWeeks: 4, startDate: "2026-12-01", endDate: "2026-12-28",
  goals: [{ id: "a", label: "Stay under 1,200 calories a day", kind: "nutrition" }],
  targets: { dailyCalories: 1200, protein: 72, carbs: 150, fat: 33 }, safety,
  liability: { acknowledged: true, acceptedAt: "2026-12-01T12:00:00.000Z" },
  createdAt: "2026-12-01T12:00:00.000Z",
};
const ctx = { currentProfile: thin, currentGoals: DEFAULT_GOALS };

beforeEach(async () => {
  await vfs.rm("store.json").catch(() => {});
  localStorage.clear();
  __resetRepository();
});

describe("the healthy range", () => {
  it("starts at BMI 18.5, as the app shows it", () => {
    // At 170 cm, 53.4 kg reads "BMI 18.5" and 53.3 kg "BMI 18.4".
    expect(belowHealthyWeight(53.4, 170)).toBe(false);
    expect(belowHealthyWeight(53.3, 170)).toBe(true);
    for (let cm = 120; cm <= 210; cm++) {
      for (let kg = 25; kg <= 90; kg += 0.13) {
        const at = { heightCm: cm, weightKg: Math.round(kg * 100) / 100 };
        if (belowHealthyWeight(at.weightKg, cm) !== bmi(at) < 18.5) expect.fail(`${at.weightKg} kg at ${cm} cm is shown as BMI ${bmi(at)}`);
      }
    }
  });
  it("is the same in pounds and inches", () => {
    // 5 ft 7 in: 118 lb reads "BMI 18.5" and 117.7 lb "BMI 18.4".
    const kg = (lb: number) => Math.round(lbToKg(lb) * 100) / 100;
    expect(belowHealthyWeight(kg(118), inToCm(67))).toBe(false);
    expect(belowHealthyWeight(kg(117.7), inToCm(67))).toBe(true);
  });
  it("says nothing without a weight or a height", () => {
    expect(belowHealthyWeight(undefined, 170)).toBe(false);
    expect(belowHealthyWeight(40, undefined)).toBe(false);
    expect(belowHealthyWeight(40, 0)).toBe(false);
  });
});

describe("a plan to lose weight", () => {
  it("is a log when the weight now or the goal is below it, and is not otherwise", () => {
    const at = (weightKg: number, goalWeightKg?: number, direction: Profile["direction"] = "lose") =>
      resolveSafeMode("eat_better", safety, { direction, heightCm: 170, weightKg, goalWeightKg });
    expect(at(45, 38)).toBe("logging_only");
    expect(at(60, 52)).toBe("logging_only");
    expect(at(53, undefined)).toBe("logging_only");
    expect(at(60, 54)).toBe("eat_better");
    // Gaining from there, or staying, is a normal plan.
    expect(at(45, 50, "gain")).toBe("eat_better");
    expect(at(45, undefined, "maintain")).toBe("eat_better");
    expect(rulesOutWeightLoss({ direction: "lose", weightKg: 45, goalWeightKg: 38 })).toBe(false);
  });
});

describe("a plan stored before the weight was checked", () => {
  const store = async (profile = thin, stored = plan) => {
    const repo = await getRepository();
    await repo.savePlan(stored);
    await repo.saveProfile(profile);
    await repo.saveGoals({ calories: 1200, protein: 72, carbs: 150, fat: 33 });
    return repo;
  };

  it("has no target anywhere, and nothing stored is changed", async () => {
    const repo = await store();
    expect(planToShow(plan, thin)).toMatchObject({ mode: "logging_only", targets: { dailyCalories: null } });
    expect(await effectiveTargets()).toEqual({ tracksCalories: false, targets: null });
    expect(await whyNoTarget()).toBe("weight");
    expect(await buildNutritionSummary()).toMatchObject({ tracksCalories: false, dailyTargets: null });
    expect(await repo.getPlan()).toMatchObject({ mode: "eat_better", targets: { dailyCalories: 1200 } });
    expect(await repo.getProfile()).toMatchObject({ weightKg: 45, goalWeightKg: 38 });
  });

  it("has none once the plan is cleared either", async () => {
    const repo = await store();
    await repo.clearPlan();
    expect((await effectiveTargets()).tracksCalories).toBe(false);
  });

  it("becomes a log when it is recalculated, and a normal plan with a goal in the range", async () => {
    await store();
    const low = await modifyPlanInPlace(plan, {}, { safety }, ctx);
    expect(low.plan).toMatchObject({ id: "p1", mode: "logging_only", targets: { dailyCalories: null } });
    expect(low.profile).toMatchObject({ weightKg: 45, goalWeightKg: 38 });
    const gain = await modifyPlanInPlace(plan, { goalWeightKg: 55 }, { safety }, { ...ctx, currentProfile: low.profile });
    expect(gain.plan.mode).toBe("eat_better");
    expect(gain.plan.targets!.dailyCalories).toBeGreaterThan(1900);
  });

  it("keeps its target for someone gaining, staying, or in the range", () => {
    for (const p of [
      { ...thin, goalWeightKg: 55, direction: "gain" as const },
      { ...thin, goalWeightKg: undefined, direction: "maintain" as const },
      { ...thin, weightKg: 70, goalWeightKg: 60 },
      // The stats nobody gave say nothing.
      { ...thin, placeholderStats: true as const },
    ]) {
      expect(planTracksCalories(plan, p)).toBe(true);
    }
  });

  it("still says it is the answers for someone they rule out", () => {
    expect(noTargetBecause(plan, { ...thin, age: 16 })).toBe("answers");
    expect(noTargetBecause({ ...plan, safety: { ...safety, pregnant: true } }, thin)).toBe("answers");
  });
});

describe("the weight now", () => {
  const losing: Profile = { ...thin, weightKg: 58, goalWeightKg: 54 };

  it("is the newest weigh-in since the plan was made", async () => {
    const repo = await getRepository();
    await repo.savePlan(plan);
    await repo.saveProfile(losing);
    expect((await effectiveTargets()).tracksCalories).toBe(true);
    await repo.upsertWeight({ date: "2026-12-20", weightKg: 53 });
    expect((await effectiveTargets()).tracksCalories).toBe(false);
    // Worked out again from 53 kg, a goal of 54 is no longer one to lose for.
    const again = await modifyPlanInPlace(plan, { weighedKg: 53 }, { safety }, { ...ctx, currentProfile: losing });
    expect(again.plan).toMatchObject({ mode: "eat_better" });
    expect(again.profile!.direction).not.toBe("lose");
    expect((await effectiveTargets()).tracksCalories).toBe(true);
  });

  it("is one typed in Edit plan since the last weigh-in, until the next (review H1)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 24, 12));
    const repo = await getRepository();
    await repo.savePlan(plan);
    await repo.saveProfile({ ...losing, weightKg: 54, goalWeightKg: undefined, direction: "maintain" });
    await repo.upsertWeight({ date: "2026-12-10", weightKg: 53.2 });
    const edited = await modifyPlanInPlace(plan, { weightKg: 58, goalWeightKg: 54 }, { safety }, { ...ctx, currentProfile: null });
    const target = edited.plan.targets!.dailyCalories;
    expect(target).toBeGreaterThan(1200);
    expect(await effectiveTargets()).toMatchObject({ tracksCalories: true, targets: { calories: target } });
    expect(await whyNoTarget()).toBeNull();
    // Nor does it come back when the plan goes.
    await repo.clearPlan();
    expect((await effectiveTargets()).tracksCalories).toBe(true);
    await repo.savePlan(edited.plan);
    await repo.upsertWeight({ date: "2026-12-25", weightKg: 53.2 });
    expect(await whyNoTarget()).toBe("weight");
  });
  afterEach(() => void vi.useRealTimers());

  it("is the last weigh-in in a new plan, when the weight box was left alone (review M1)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 24, 12));
    const repo = await getRepository();
    // 52 kg at 170 cm is too thin to lose weight; the 60 kg of three days ago is not.
    const old: Profile = { ...losing, weightKg: 52, weightTypedAt: "2026-05-01T12:00:00.000Z" };
    await repo.saveProfile(old);
    await repo.upsertWeight({ date: "2026-12-21", weightKg: 60 });
    const made = { ...plan, createdAt: new Date().toISOString() };
    const { profile } = await commitNewPlan(made, { ...ctx, currentProfile: old, body: { weighedKg: 60 } });
    expect(profile).toMatchObject({ weightKg: 60, direction: "lose" });
    expect(await whyNoTarget()).toBeNull();
    expect((await effectiveTargets()).tracksCalories).toBe(true);
    // One typed on another device since is newer than that weigh-in, and stands.
    await repo.saveProfile({ ...old, weightTypedAt: "2026-12-23T12:00:00.000Z" });
    expect((await commitNewPlan(made, { ...ctx, currentProfile: old, body: { weighedKg: 60 } })).profile!.weightKg).toBe(52);
  });

  it("is a weigh-in from the day of the plan, or of the weight typed, when it was saved later (review M2)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const at = (h: number) => vi.setSystemTime(new Date(2026, 11, 24, h));
    at(9);
    const repo = await getRepository();
    await repo.saveProfile(losing);
    await repo.upsertWeight({ date: "2026-12-24", weightKg: 52 });
    at(10);
    const made = { ...plan, createdAt: new Date().toISOString() };
    const { profile } = await commitNewPlan(made, { ...ctx, currentProfile: losing, body: { weightKg: 58 } });
    // The one from before it does not count.
    expect(await whyNoTarget()).toBeNull();
    at(11);
    // The same number again, and it is a weigh-in all the same.
    await repo.upsertWeight({ date: "2026-12-24", weightKg: 52 });
    expect(await whyNoTarget()).toBe("weight");
    expect((await effectiveTargets()).tracksCalories).toBe(false);
    at(12);
    await modifyPlanInPlace(made, { weightKg: 58 }, { safety }, { ...ctx, currentProfile: profile });
    expect(await whyNoTarget()).toBeNull();
    at(13);
    await repo.upsertWeight({ date: "2026-12-24", weightKg: 52 });
    expect(await whyNoTarget()).toBe("weight");
    // One kept by a version that did not say when counts from the next day.
    const now = await repo.getProfile();
    expect(atWeightNow(now, made, { date: "2026-12-24", weightKg: 52 })).toBe(now);
    expect(atWeightNow(now, made, { date: "2026-12-25", weightKg: 52 })).toMatchObject({ weightKg: 52 });
  });

  it("is not one from before it, which the plan's own weight replaced", () => {
    expect(atWeightNow(losing, plan, { date: "2026-03-01", weightKg: 45 })).toBe(losing);
    expect(atWeightNow(losing, null, { date: "2026-03-01", weightKg: 45 })).toMatchObject({ weightKg: 45 });
    expect(atWeightNow(losing, plan, undefined)).toBe(losing);
    expect(atWeightNow(null, plan, { date: "2026-12-20", weightKg: 45 })).toBeNull();
  });

  it("is the one an older version worked the plan out from, though it kept the profile's old weight", () => {
    // 1.47.1: 52 kg on the profile, 60 kg weighed, a plan down to 56. The stored 52 would mean gaining.
    const kept: Profile = { ...losing, weightKg: 52, goalWeightKg: 56, heightCm: 170, direction: "lose" };
    const weighed = { date: "2026-03-01", weightKg: 60 };
    expect(noTargetBecause(plan, kept)).toBe("weight");
    expect(atWeightNow(kept, plan, weighed)).toMatchObject({ weightKg: 60 });
    expect(noTargetBecause(plan, atWeightNow(kept, plan, weighed))).toBeNull();
  });
});

describe("a target typed by hand", () => {
  const typed = (calories: number) => ({ calories, protein: 80, carbs: 100, fat: 40 });

  it("is not saved under the floor", async () => {
    const repo = await getRepository();
    const { plan: made } = await commitNewPlan(plan, { ...ctx, currentProfile: { ...thin, weightKg: 70, goalWeightKg: 65 } });
    for (const [calories, sex, saved] of [
      [300, "female", false], [1199, "female", false], [1200, "female", true],
      [1499, "male", false], [1500, "male", true], [1499, "not_shared", false], [1499, undefined, false],
    ] as const) {
      const before = (await repo.getPlan())!.targets!.dailyCalories;
      const next = await saveTypedTargets(made, typed(calories), sex);
      expect([calories, sex, next?.targets?.dailyCalories]).toEqual([calories, sex, saved ? calories : undefined]);
      expect((await repo.getPlan())!.targets!.dailyCalories).toBe(saved ? calories : before);
    }
  });
});
