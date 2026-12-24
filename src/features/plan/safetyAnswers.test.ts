// @vitest-environment jsdom
/**
 * The safety check's answers outlive the plan (bug hunt D8, Health review 1
 * and 2): a person it gates gets no target, no goal line and no diet, whether
 * the plan is from before, was cleared, or was replaced on another device.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_GOALS, DEFAULT_PROFILE, type Plan, type Profile, type SafetyIntake } from "../../types";
import { __resetRepository, getRepository } from "../../data/repository";
import { vfs } from "../../bridge/vfs";
import { clearHistory, deleteEverything } from "../resetData";
import { effectiveTargets } from "../dataApi";
import { buildNutritionSummary } from "../sharedSummary";
import { planToShow, visiblePlanGoals } from "./display";
import { planTracksCalories, safetyAnswers } from "./model";
import { commitNewPlan, modifyPlanInPlace } from "./planService";

const answers = (over: Partial<SafetyIntake> = {}): SafetyIntake => ({
  ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light", ...over,
});
const person: Profile = { ...DEFAULT_PROFILE, age: 32, weightKg: 70, goalWeightKg: 60, direction: "lose" };
/** A plan as a version before this one stored it, goals and all. */
const planOf = (over: Partial<Plan> = {}): Plan => ({
  id: "p1", mode: "eat_better", durationWeeks: 4, startDate: "2026-12-01", endDate: "2026-12-28",
  goals: [
    { id: "a", label: "Stay under 1,200 calories a day", kind: "nutrition" },
    { id: "b", label: "Skip breakfast three days a week", kind: "habit" },
  ],
  targets: { dailyCalories: 1700, protein: 100, carbs: 170, fat: 50 },
  safety: answers(),
  liability: { acknowledged: true, acceptedAt: "2026-12-01T00:00:00.000Z" },
  createdAt: "2026-12-01T00:00:00.000Z", ...over,
});
const gatedPlan = planOf({ mode: "logging_only", targets: { dailyCalories: null }, safety: answers({ pregnant: true }) });
const LOGGING = ["Log everything you eat", "A weekly weigh-in"];

beforeEach(async () => {
  await vfs.rm("store.json").catch(() => {});
  localStorage.clear();
  __resetRepository();
});

describe("a gated plan from before", () => {
  it("shows the logging goals, whatever is stored", () => {
    expect(visiblePlanGoals(gatedPlan).map((g) => g.label)).toEqual(LOGGING);
  });

  it("stores them too once it is edited", async () => {
    const { plan } = await modifyPlanInPlace(gatedPlan, { age: 32 }, { safety: answers({ pregnant: true }) }, { currentProfile: person, currentGoals: DEFAULT_GOALS });
    expect(plan).toMatchObject({ id: "p1", mode: "logging_only", targets: { dailyCalories: null } });
    expect((await (await getRepository()).getPlan())!.goals.map((g) => g.label)).toEqual(LOGGING);
  });
});

describe("the answers without the plan", () => {
  it("are kept when the plan is cleared, and still allow no target", async () => {
    const repo = await getRepository();
    await repo.saveProfile(person);
    await repo.savePlan(gatedPlan);
    await clearHistory("plan");
    expect(await repo.getPlan()).toBeNull();
    expect((await repo.getProfile())!.safety).toMatchObject({ pregnant: true, answeredAt: gatedPlan.createdAt });
    expect(await effectiveTargets()).toEqual({ tracksCalories: false, targets: null });
    expect(await buildNutritionSummary()).toMatchObject({ tracksCalories: false, dailyTargets: null });
  });

  it("are kept for someone with no profile, whose stats stay unknown", async () => {
    const repo = await getRepository();
    await repo.savePlan(gatedPlan);
    await clearHistory("plan");
    expect(await repo.getProfile()).toMatchObject({ placeholderStats: true, safety: { pregnant: true } });
    expect((await effectiveTargets()).tracksCalories).toBe(false);
  });

  it("go with Delete everything", async () => {
    const repo = await getRepository();
    await repo.saveProfile(person);
    await repo.savePlan(gatedPlan);
    expect(await deleteEverything()).toEqual([]);
    expect(await repo.getProfile()).toBeNull();
    expect((await effectiveTargets()).tracksCalories).toBe(true);
  });

  it("keep the plan when they cannot be saved", async () => {
    const repo = await getRepository();
    await repo.savePlan(gatedPlan);
    repo.saveProfile = async () => {
      throw new Error("disk full");
    };
    await expect(clearHistory("plan")).rejects.toThrow("disk full");
    expect(await repo.getPlan()).not.toBeNull();
  });

  it("give way to newer ones, and to none that are older", async () => {
    const { plan, profile } = await commitNewPlan(planOf({ id: "p2" }), {
      body: { age: 32 },
      currentProfile: { ...person, safety: answers({ pregnant: true, answeredAt: "2099-01-01T00:00:00.000Z" }) },
      currentGoals: DEFAULT_GOALS,
    });
    expect(planTracksCalories(plan, profile)).toBe(true);
    expect(profile!.safety!.answeredAt! > "2099-01-01T00:00:00.000Z").toBe(true);
    // A plan another device made before the latest answers.
    const heart = { ...person, safety: answers({ cardiacFlag: true, answeredAt: "2026-12-05T00:00:00.000Z" }) };
    expect(planTracksCalories(planOf(), heart)).toBe(false);
    // One from an older version, whose boxes always opened empty: a box nobody
    // ticked says nothing, and one that was ticked counts from the plan's date.
    const since = "2026-12-09T00:00:00.000Z";
    expect(planTracksCalories(planOf({ createdAt: since }), heart)).toBe(false);
    const no = { ...person, safety: answers({ answeredAt: "2026-12-05T00:00:00.000Z", times: { pregnant: "2026-12-05T00:00:00.000Z" } }) };
    expect(planTracksCalories(planOf({ createdAt: since }), no)).toBe(true);
    expect(planTracksCalories(planOf({ createdAt: since, safety: answers({ pregnant: true }) }), no)).toBe(false);
    expect(safetyAnswers(null, heart)!.cardiacFlag).toBe(true);
  });
});

describe("an age under 18 on the profile", () => {
  const teen = { ...person, age: 15 };

  it("always counts, plan or not", () => {
    expect(planTracksCalories(null, teen)).toBe(false);
    expect(planTracksCalories(planOf(), teen)).toBe(false);
    expect(planTracksCalories(null, null)).toBe(true);
    expect(planTracksCalories(planOf(), person)).toBe(true);
  });

  it("shows a plan with a target as a logging one, and an edit makes it one", async () => {
    expect(planToShow(planOf(), teen)).toMatchObject({ mode: "logging_only", targets: { dailyCalories: null } });
    expect(planToShow(planOf(), person)).toEqual(planOf());
    const { plan } = await modifyPlanInPlace(planOf(), { age: 15 }, { safety: answers({ ageBand: "under_18" }) }, { currentProfile: teen, currentGoals: DEFAULT_GOALS });
    expect(plan).toMatchObject({ mode: "logging_only", targets: { dailyCalories: null } });
    expect(plan.goals.map((g) => g.label)).toEqual(LOGGING);
  });
});

describe("an answer another device gave while this one still showed the old ones (bug hunt D8, merge review)", () => {
  const ctx = { currentProfile: person, currentGoals: DEFAULT_GOALS };
  /** The phone said pregnant; this computer opened Edit plan before it heard. */
  const saidOnThePhone = async () => {
    const repo = await getRepository();
    const safety = answers({ pregnant: true, answeredAt: new Date().toISOString() });
    await repo.savePlan(planOf({ mode: "logging_only", targets: { dailyCalories: null }, safety }));
    await repo.saveProfile({ ...person, safety });
    return (await repo.getPlan())!;
  };
  const stored = async () => {
    const repo = await getRepository();
    return { plan: await repo.getPlan(), profile: await repo.getProfile() };
  };

  it("stays when only the end date changes here", async () => {
    const phone = await saidOnThePhone();
    const res = await modifyPlanInPlace(phone, {}, { endDate: "2027-01-10", safety: answers() }, { ...ctx, seen: answers() });
    expect(res.plan).toMatchObject({ endDate: "2027-01-10", mode: "logging_only", targets: { dailyCalories: null } });
    const now = await stored();
    expect(now.profile!.safety).toMatchObject({ pregnant: true, answeredAt: phone.safety.answeredAt });
    expect(now.plan!.safety.pregnant).toBe(true);
  });

  it("stays beside one changed here", async () => {
    const res = await modifyPlanInPlace(await saidOnThePhone(), {}, { safety: answers({ cardiacFlag: true }) }, { ...ctx, seen: answers() });
    expect(res.profile!.safety).toMatchObject({ pregnant: true, cardiacFlag: true });
  });

  it("stays when a new plan is built from the old screen, which then has no target", async () => {
    await saidOnThePhone();
    for (const seen of [answers(), null]) {
      const res = await commitNewPlan(planOf({ id: "p2" }), { ...ctx, seen, body: { weightKg: 70 } });
      expect(res.plan).toMatchObject({ id: "p2", mode: "logging_only", targets: { dailyCalories: null }, safety: { pregnant: true } });
      expect(res.plan.goals.map((g) => g.label)).toEqual(LOGGING);
      expect(planTracksCalories(res.plan, res.profile)).toBe(false);
      expect((await stored()).profile!.safety!.pregnant).toBe(true);
    }
  });

  it("is taken back by someone who saw it and unticks it", async () => {
    const phone = await saidOnThePhone();
    const res = await modifyPlanInPlace(phone, {}, { safety: answers() }, { ...ctx, seen: phone.safety });
    expect(res.profile!.safety!.pregnant).toBe(false);
    expect(res.profile!.safety!.answeredAt! > phone.safety.answeredAt!).toBe(true);
  });
});
