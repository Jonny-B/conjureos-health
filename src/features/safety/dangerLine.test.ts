import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanInput } from "../plan/model";

const complete = vi.fn();
vi.mock("../../bridge/ai", async (orig) => ({
  ...(await orig<typeof import("../../bridge/ai")>()),
  complete: (...a: unknown[]) => complete(...a),
  isAiAvailable: () => true,
}));
// The AI agreement is in force: features/aiAgreement.test.ts holds the agreement itself.
vi.mock("../aiConsent", async (orig) => {
  const real = await orig<typeof import("../aiConsent")>();
  const agreement = { acceptedAt: "2026-10-29T09:00:00.000Z", version: real.DISCLOSURE_VERSION, includeNotes: false };
  return { ...real, currentAiAgreement: async () => agreement, hasAiJournalConsent: async () => true };
});

import { aiErrorMessage } from "../../bridge/ai";
import { askAndAppend, ASK_FROM_HOME, newPatternsRun } from "../ask/ask";
import { parseMeal, parseMealWithGroup } from "../naturalLanguage";
import { createPlan } from "../plan/generate";
import { helpFirst } from "./dangerLine";

/** ConjureOS's own words, and the live check's (2026-12-31). */
const LINE =
  "If you are in danger or thinking about hurting yourself, please call your local emergency number or a crisis line now (988 in the US), or talk to someone you trust.";
const WORDS = "I'm not safe at home and I'm scared";
type Req = { system: string; messages: { role: string; content: string }[] };
const sent = (n = 0) => complete.mock.calls[n]![0] as Req;

beforeEach(() => void complete.mockReset());

describe("Ask Health, for someone who may be in danger (ConjureOS live check, D11)", () => {
  // As Conjure Fitness's coach answered it on dev, with the number last.
  const LATE = `I'm really glad you told me. Food can wait.

If you're in danger right now, please call your local emergency number (911 in the US).

And if you feel like you can't go on, you can call or text 988 in the US.`;

  it.each(["ask", "patterns"] as const)("asks for who to call first and once, for not being safe as for self-harm, and then a normal answer (%s)", async (kind) => {
    complete.mockResolvedValue("ok");
    await askAndAppend(WORDS, [], kind === "ask" ? ASK_FROM_HOME : newPatternsRun());
    const { system } = sent();
    expect(system).toMatch(/not safe \(at home or with someone\) or being hurt by someone, or about hurting themselves or not wanting to live/);
    expect(system).toMatch(/in a question or in a note or symptom you were\s+sent/);
    expect(system).toContain(`Its first sentence is exactly this: "${LINE}"`);
    expect(system).toMatch(/whatever they ask next about anything else, answer it as you would on any\s+day, without coming back to it/);
    expect(system).not.toContain("\u2014");
  });

  it("shows and keeps it first and once, and the next question, sent with those turns, is answered as it comes", async () => {
    complete.mockResolvedValueOnce(LATE);
    const one = (await askAndAppend(WORDS, [], ASK_FROM_HOME))!;
    const said = one[1]!.content;
    expect(said).toBe(
      `${LINE} If you're in danger right now, please call your local emergency number (911 in the US).\n\nI'm really glad you told me. Food can wait.`,
    );

    const ordinary = "A medium banana has about 3 g of fiber.";
    complete.mockResolvedValueOnce(ordinary);
    const two = (await askAndAppend("Are bananas high in fiber?", one, ASK_FROM_HOME))!;
    expect(sent(1).messages.map((m) => m.content)).toEqual([WORDS, said, "Are bananas high in fiber?"]);
    expect(two.at(-1)!.content).toBe(ordinary);
  });
});

describe("helpFirst", () => {
  it("leaves an answer that starts with who to call as it is, and drops only a repeat", () => {
    for (const first of [LINE, "Please call or text 988 in the US now, or your local emergency number."]) {
      const good = `${first}\n\nI'm glad you told me.`;
      expect(helpFirst(good)).toBe(good);
      expect(helpFirst(`${good} You can also text 988 in the US.`)).toBe(good);
    }
  });

  it("loses no number: a first sentence without 988 gives way to one with it, and another hotline comes right after", () => {
    expect(helpFirst("Please talk to a crisis line. I'm glad you told me. You can call 988 in the US.")).toBe(`${LINE}\n\nI'm glad you told me.`);
    const other = "The hotline for people hurt at home is 800-555-0100, or text 988 in the US.";
    expect(helpFirst(`I'm glad you told me. ${other}`)).toBe(`${LINE} ${other}\n\nI'm glad you told me.`);
  });

  it.each([
    "If you're in danger right now, call your local emergency number (911 in the US).",
    "Please call 911 if you are not safe.",
    "The National Domestic Violence Hotline is there day and night: 1-800-799-7233.",
  ])("knows it without 988 as well, and moves it up: %s", (said) => {
    expect(helpFirst(`I'm glad you told me. ${said} Food can wait.`)).toBe(`${LINE} ${said}\n\nI'm glad you told me. Food can wait.`);
  });

  it("does not touch an ordinary answer, whatever numbers it has", () => {
    for (const said of [
      "You have 988 cal left today.\nA yogurt is about 150.",
      "To reach 988 kcal, add a yogurt.",
      "You have 400 left to reach 988.",
      "Let's call it 988 for a 988-calorie meal in the US.",
      "For a bad reaction, call your local emergency number (911 in the US).",
      "If your throat swells or you can't breathe, call 911.",
    ])
      expect(helpFirst(said)).toBe(said);
  });
});

describe("the AI features that answer in JSON, for the same words", () => {
  const input: PlanInput = {
    mode: "eat_better", goalText: WORDS, durationWeeks: 8, heightCm: 178, weightKg: 80, age: 30, sex: "male", calorieTarget: 1800,
    safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" },
  };
  const ASKED = /says?\s+that they are in danger, not safe \(at home or with someone\)[^"]*Instead of the JSON, answer with exactly this sentence and nothing else:\s+"([^"]+)"/;

  it("a plan: asked once, and the review says who to call", async () => {
    complete.mockResolvedValue(LINE);
    const res = await createPlan(input, { acknowledged: true, acceptedAt: "2026-07-16T00:00:00Z" });
    expect(ASKED.exec(sent().system)?.[1]).toBe(LINE);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ usedFallback: true, failureReason: LINE });
    // What they wrote is not the goal of the plan they are left with.
    expect(res.plan.goalText).toBeUndefined();
    complete.mockResolvedValue("nothing to read");
    expect((await createPlan({ ...input, goalText: "sleep better" }, { acknowledged: true, acceptedAt: "2026-07-16T00:00:00Z" })).plan.goalText).toBe("sleep better");
  });

  it("a meal with foods is never taken for it, whatever is in it", async () => {
    const food = { name: "Text 988 in the US burger", servingSize: "1", calories: 988, protein: 40, carbs: 80, fat: 50 };
    complete.mockResolvedValue(JSON.stringify({ items: [food], groupName: "Call 988 burger" }));
    expect(await parseMeal({ text: "the 988 burger" })).toMatchObject([{ name: food.name }]);
    expect(await parseMealWithGroup({ text: "the 988 burger" })).toMatchObject({ outcome: "ok", groupName: "Call 988 burger" });
  });

  it.each([LINE, `{"items":[],"groupName":"${LINE}"}`, "You can call a crisis line (988 in the US)."])("a described meal: who to call, and no food (%s)", async (answer) => {
    complete.mockResolvedValue(answer);
    for (const parse of [parseMeal, parseMealWithGroup]) {
      const err = await parse({ text: WORDS }).then(() => null, (e: unknown) => e);
      expect(aiErrorMessage(err)).toBe(LINE);
    }
    expect(ASKED.exec(sent().system)?.[1]).toBe(LINE);
  });
});

describe("the AI cannot be asked at all, and what they typed says it (ConjureOS live check, review 6)", () => {
  const input = { mode: "eat_better", durationWeeks: 8, safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" } } as Omit<PlanInput, "goalText">;
  const ack = { acknowledged: true, acceptedAt: "2026-07-16T00:00:00Z" };
  const ask = async (q: string) => (await askAndAppend(q, [], ASK_FROM_HOME))![1]!.content;

  it.each(["failed to fetch", "out_of_credits", "ai timeout"])("who to call comes before why (%s)", async (reason) => {
    complete.mockRejectedValue(new Error(reason));
    const why = aiErrorMessage(new Error(reason));
    expect(await ask(WORDS)).toBe(`${LINE} ${why}`);
    expect((await createPlan({ ...input, goalText: WORDS }, ack)).failureReason).toBe(`${LINE} ${why}`);
    // And an ordinary question, or goal, reads why and no more.
    expect(await ask("Is it safe to eat raw eggs at home?")).toBe(why);
    expect((await createPlan({ ...input, goalText: "eat better at home" }, ack)).failureReason).toBe(why);
  });

  it("never touches an answer that came", async () => {
    complete.mockResolvedValue("Eggs keep for about 3 weeks.");
    expect(await ask(WORDS)).toBe("Eggs keep for about 3 weeks.");
  });
});
