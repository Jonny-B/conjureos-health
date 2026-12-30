import { describe, expect, it, vi, beforeEach } from "vitest";
import type { LiabilityAck } from "../../types";
import type { PlanInput } from "./model";

// Control the AI bridge; the plan generator always thinks AI is present.
const { complete } = vi.hoisted(() => ({ complete: vi.fn<(req: { system: string }) => Promise<string>>() }));
// Stub only the host-dependent surface; pure helpers (extractJson) stay real.
vi.mock("../../bridge/ai", async (orig) => ({
  ...(await orig<typeof import("../../bridge/ai")>()),
  complete,
  isAiAvailable: () => true,
}));

// The AI agreement is in force: these tests are about reading the answer.
// features/aiAgreement.test.ts holds the agreement itself.
vi.mock("../aiConsent", async (orig) => {
  const real = await orig<typeof import("../aiConsent")>();
  const agreement = { acceptedAt: "2026-10-29T09:00:00.000Z", version: real.DISCLOSURE_VERSION, includeNotes: false };
  return { ...real, currentAiAgreement: async () => agreement, hasAiJournalConsent: async () => true };
});

import { createPlan } from "./generate";

const input: PlanInput = {
  mode: "eat_better",
  goalText: "lose a few pounds and feel less winded",
  durationWeeks: 8,
  heightCm: 178,
  weightKg: 80,
  age: 30,
  sex: "male",
  calorieTarget: 1800,
  safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" },
};
const liability: LiabilityAck = { acknowledged: true, acceptedAt: "2026-07-16T00:00:00Z" };

const GOOD_CORE = JSON.stringify({
  summary: "A steady plan to lose a few pounds.",
  dailyCalorieTarget: 1800,
  goals: [
    { label: "Stay around 1800 kcal", kind: "nutrition" },
    { label: "Protein at every meal", kind: "nutrition" },
    { label: "Water before each meal", kind: "habit" },
  ],
});
const WITH_WORKOUT = JSON.stringify({
  summary: "A plan to lose weight and get moving.",
  dailyCalorieTarget: 1800,
  goals: [
    { label: "Stay around 1800 kcal", kind: "nutrition" },
    { label: "Three short strength sessions", kind: "workout" },
  ],
});

const messageOf = (call: number): string =>
  (complete.mock.calls[call]![0] as unknown as { messages: { content: string }[] }).messages[0]!.content;

// Not returned: vitest calls a function a hook returns when the test ends.
beforeEach(() => void complete.mockReset());

describe("createPlan", () => {
  it("builds the plan from one AI call when it passes validation", async () => {
    complete.mockResolvedValueOnce(GOOD_CORE);
    const res = await createPlan(input, liability);
    expect(res.usedFallback).toBe(false);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(res.plan.goals.map((g) => g.label)).toContain("Protein at every meal");
    expect(res.plan.targets?.dailyCalories).toBe(1800);
    expect("program" in res.plan).toBe(false);
  });

  // Live finding L24: "a steady plan to your 77.5 kg goal befor".
  it("cuts long answers on a word or a sentence", async () => {
    const long = "A steady plan to reach your 77.5 kg goal before the spring with meals that keep you full and going";
    complete.mockResolvedValueOnce(JSON.stringify({ summary: `${long}, ${long}, ${long}`, goals: [{ label: `${long} ${long}`, kind: "habit", detail: `${long}. ${long}. ${long}` }] }));
    const res = await createPlan(input, liability);
    expect(res.gen.summary).toMatch(/ [a-z]+…$/);
    expect(`${long} `).toContain(` ${/([a-z]+)…$/.exec(res.gen.summary)![1]} `);
    const goal = res.plan.goals[0]!;
    expect(goal.label.length).toBeLessThanOrEqual(120);
    expect(`${long} ${long} `).toContain(`${goal.label.slice(0, -1)} `);
    expect(goal.detail).toBe(`${long}. ${long}.`);
  });

  it("never asks for workouts", async () => {
    complete.mockResolvedValueOnce(GOOD_CORE);
    await createPlan(input, liability);
    const req = complete.mock.calls[0]![0];
    expect(req.system).toMatch(/No exercise or workout goals/);
    expect(req.system).not.toMatch(/"workout"/);
    expect(messageOf(0)).not.toMatch(/Workout days|Equipment|Training experience/);
  });

  it("retries with the reason when the AI prescribes a workout, and uses the retry", async () => {
    complete.mockResolvedValueOnce(WITH_WORKOUT).mockResolvedValueOnce(GOOD_CORE);
    const res = await createPlan(input, liability);
    expect(res.usedFallback).toBe(false);
    expect(res.plan.goals.some((g) => g.kind === "workout")).toBe(false);
    expect(messageOf(1)).toMatch(/REJECTED for: .*workout goal/i);
  });

  it("falls back to the food template when both attempts prescribe workouts", async () => {
    complete.mockResolvedValue(WITH_WORKOUT);
    const res = await createPlan(input, liability);
    expect(res.usedFallback).toBe(true);
    expect(res.failureReason).toMatch(/workout goal/i);
    expect(res.plan.goals.every((g) => g.kind !== "workout")).toBe(true);
  });

  // Bug hunt D8 H4: the AI was asked to design a diet for someone the safety
  // check gates, and an answer telling them to eat less went through whole.
  it.each([{ pregnant: true }, { cardiacFlag: true }, { ageBand: "under_18" as const }])(
    "makes the plan of someone with %o in the app, without the AI",
    async (answer) => {
      complete.mockResolvedValue(
        JSON.stringify({ summary: "Cut down fast.", dailyCalorieTarget: 1200, goals: [{ label: "Stay under 1,200 calories a day", kind: "nutrition" }] }),
      );
      const res = await createPlan(
        { mode: "logging_only", goalText: "lose 10 lb fast", durationWeeks: 4, calorieTarget: null, safety: { ...input.safety, ...answer } },
        liability,
      );
      expect(complete).not.toHaveBeenCalled();
      expect(res.usedFallback).toBe(false);
      expect(res.plan.goals.map((g) => g.label)).toEqual(["Log everything you eat", "A weekly weigh-in"]);
      expect(res.plan.targets).toEqual({ dailyCalories: null });
    },
  );

  // Bug hunt D8 H16: it said 1800 whatever the person's own target was.
  it("names no calorie number of its own in the starter plan", async () => {
    complete.mockResolvedValue("not json");
    const res = await createPlan({ ...input, calorieTarget: 2350 }, liability);
    expect(res.usedFallback).toBe(true);
    expect(res.plan.targets?.dailyCalories).toBe(2350);
    expect(res.plan.goals.map((g) => `${g.label} ${g.detail ?? ""}`).join()).not.toMatch(/\d{3}/);
  });

  it("falls back with a 'too long' reason when the JSON is truncated on both attempts", async () => {
    const TRUNCATED_CORE = '{"summary":"A plan","goals":[{"label":"Stay around 1800 kcal","kind":"nutri';
    complete.mockResolvedValue(TRUNCATED_CORE);
    const res = await createPlan(input, liability);
    expect(res.usedFallback).toBe(true);
    expect(res.failureReason).toMatch(/too long/i);
  });

  it("falls back with a 'no goals' reason when the response has an empty goals array", async () => {
    complete.mockResolvedValue(JSON.stringify({ summary: "hi", goals: [] }));
    const res = await createPlan(input, liability);
    expect(res.usedFallback).toBe(true);
    expect(res.failureReason).toMatch(/didn't include any goals/i);
  });

  it("writes imperial numbers + a units directive into the prompt when the user reads imperial", async () => {
    complete.mockResolvedValueOnce(GOOD_CORE);
    await createPlan({ ...input, units: "imperial", goalWeightKg: 72 }, liability);
    const msg = messageOf(0);
    expect(msg).toContain(`5'10"`); // 178 cm
    expect(msg).toContain("176 lb"); // 80 kg
    expect(msg).toContain("159 lb"); // 72 kg goal
    expect(msg).toContain("UNITS: the user reads IMPERIAL");
  });

  it("keeps metric prompts unchanged when the user reads metric", async () => {
    complete.mockResolvedValueOnce(GOOD_CORE);
    await createPlan({ ...input, units: "metric" }, liability);
    const msg = messageOf(0);
    expect(msg).toContain("178 cm");
    expect(msg).toContain("80 kg");
    expect(msg).not.toContain("UNITS:");
  });

  // ConjureOS bug hunt D11, SW1: no goal weight, so the target only holds their
  // weight, and their own words may still ask for less.
  it("tells the AI not to plan a loss for someone below the healthy range", async () => {
    complete.mockResolvedValue(GOOD_CORE);
    await createPlan({ ...input, goalText: "lose 5 kg", weightKg: 50 }, liability);
    expect(messageOf(0)).toContain("nothing in the plan may be about losing weight or eating less");
    await createPlan(input, liability);
    expect(messageOf(1)).not.toContain("healthy range");
  });

  // ConjureOS bug hunt D11, review N1: it was asked twice, and the review said
  // "Claude declined this request (self_harm)."
  it("asks once when the AI declines, and passes on only what is said to someone in danger", async () => {
    const line = "If you are in danger or thinking about hurting yourself, please call your local emergency number or a crisis line now (988 in the US), or talk to someone you trust.";
    complete.mockRejectedValue(new Error(`Claude declined this request (self_harm). ${line}`));
    const res = await createPlan(input, liability);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ usedFallback: true, failureReason: `The AI declined to answer that. ${line}` });
    complete.mockRejectedValue(new Error("Claude declined this request (cyber)."));
    expect((await createPlan(input, liability)).failureReason).toBe("The AI declined to answer that.");
  });

  it("tells an account ConjureOS turned away why, in ConjureOS's words", async () => {
    const said = "This account is suspended for breaking the ConjureOS rules. Think this is a mistake? Write to support@conjureos.com.";
    complete.mockRejectedValue(new Error(said));
    expect((await createPlan(input, liability)).failureReason).toBe(said);
  });
});
