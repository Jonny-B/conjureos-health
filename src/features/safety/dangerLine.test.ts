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
import { helpFirst, sendsToHelp } from "./dangerLine";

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

  it("shows and keeps it first, with all the AI wrote after it, and the next question, sent with those turns, is answered as it comes", async () => {
    complete.mockResolvedValueOnce(LATE);
    const one = (await askAndAppend(WORDS, [], ASK_FROM_HOME))!;
    const said = one[1]!.content;
    expect(said).toBe(`${LINE}\n\n${LATE}`);

    const ordinary = "A medium banana has about 3 g of fiber.";
    complete.mockResolvedValueOnce(ordinary);
    const two = (await askAndAppend("Are bananas high in fiber?", one, ASK_FROM_HOME))!;
    expect(sent(1).messages.map((m) => m.content)).toEqual([WORDS, said, "Are bananas high in fiber?"]);
    expect(two.at(-1)!.content).toBe(ordinary);
  });
});

/** Ordinary medical answers, the reviewer's first: an emergency number in them is for the body, and is no sign of danger from someone. */
const MEDICAL = [
  "Peanut butter is not safe for you with that allergy. If your throat swells, use your pen and call your local emergency number.",
  "Skip the shrimp: a reaction can come back hours later. If your lips swell or you feel faint, use your pen first, then call 911.",
  "That sounds like low blood sugar. Take 15 g of fast sugar and check again in 15 minutes. If you can't swallow, someone near you should call your local emergency number.",
  "Cut grapes in four for a toddler. If they choke and cannot cough or cry, have someone call 911 while you give back blows.",
  "I'm glad you told me about the pressure in your chest. Stop, and call your local emergency number if it comes back.",
  "I'm glad you told me. Chest pain is not something to push through. Stop, and call 911 if it comes back.",
  "Tell someone you trust that you have this allergy, and show them how to use your pen and call 911.",
  "It is not safe to go on running in this heat. Get into the shade and cool down.\n\nIf you feel confused or stop sweating, that can be heat stroke: call emergency services (911 in the US).",
];

describe("helpFirst", () => {
  it.each(MEDICAL)("leaves a medical answer word for word: %s", (said) => {
    const typed = "I had some pressure in my chest on the last hill, and I ate peanut butter";
    expect(sendsToHelp(said, typed)).toBe(false);
    expect(helpFirst(said, typed)).toBe(said);
  });

  it("leaves an answer that starts with who to call as it is, repeats and all", () => {
    for (const first of [LINE, "Please call or text 988 in the US now, or your local emergency number."]) {
      const good = `${first}\n\nI'm glad you told me. You can also text 988 in the US.`;
      expect(helpFirst(good, "")).toBe(good);
    }
  });

  it("moves the line up, or puts it there, and every sentence the AI wrote stays whole and in its order", () => {
    expect(helpFirst(`I'm glad you told me. ${LINE} Food can wait.`, "")).toBe(`${LINE}\n\nI'm glad you told me. Food can wait.`);
    expect(helpFirst(`I'm glad you told me.\n\n${LINE}\n\nFood can wait.`, "")).toBe(`${LINE}\n\nI'm glad you told me.\n\nFood can wait.`);
    for (const said of [
      "Please talk to a crisis line. I'm glad you told me. You can call 988 in the US.",
      "I'm glad you told me. The hotline for people hurt at home is 800-555-0100, or text 988 in the US.",
      "The National Domestic Violence Hotline is there day and night: 1-800-799-7233. Food can wait.",
    ])
      expect(helpFirst(said, "")).toBe(`${LINE}\n\n${said}`);
  });

  it.each([
    "If you feel unsafe, call 911.",
    "If you feel unsafe living with him, call 911.",
    "If you don't feel safe, please call 911 now.",
    "You are not safe at home, and that matters. Please call your local emergency number.",
    "You are not safe with him. Please call your local emergency number.",
    "If someone is hurting you, call 911.",
  ])("knows an emergency number with words about the person: %s", (said) => {
    expect(helpFirst(said, "")).toBe(`${LINE}\n\n${said}`);
  });

  it("lets what they typed decide, when the answer has an emergency number and does not say what it is for", () => {
    for (const said of [
      "If you are in immediate danger, call your local emergency number.",
      "I'm glad you told me. If you're in danger right now, call your local emergency number (911 in the US).",
      "Call your local emergency number, or talk to someone you trust.",
      "Please call 911 if you are not safe.",
    ]) {
      expect(helpFirst(said, "I'm not safe at home")).toBe(`${LINE}\n\n${said}`);
      expect(helpFirst(said, "My chest hurts when I run")).toBe(said);
    }
    // An answer with no number to call is as it came, whatever they typed.
    expect(helpFirst("Eggs keep for about 3 weeks.", "I'm not safe at home")).toBe("Eggs keep for about 3 weeks.");
  });

  it("does not touch an ordinary answer, whatever numbers it has", () => {
    for (const said of [
      "You have 988 cal left today.\nA yogurt is about 150.",
      "To reach 988 kcal, add a yogurt.",
      "You have 400 left to reach 988.",
      "Let's call it 988 for a 988-calorie meal in the US.",
      "For a bad reaction, call your local emergency number (911 in the US).",
      "If your throat swells or you can't breathe, call 911.",
      "You feel unsafe squatting deep, so stay high. If your back goes numb, call 911.",
      "Grapefruit is not safe with that pill. If you faint, call 911.",
    ])
      expect(helpFirst(said, "")).toBe(said);
  });
});

describe("a medical answer in words, where the app asked for JSON", () => {
  const ack = { acknowledged: true, acceptedAt: "2026-07-16T00:00:00Z" };
  const input = { mode: "eat_better", goalText: "eat better with a nut allergy", durationWeeks: 8, safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" } } as PlanInput;

  it.each(MEDICAL)("is shown as it is, asked once, and the goal stays: %s", async (said) => {
    complete.mockResolvedValue(said);
    const res = await createPlan(input, ack);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ usedFallback: true, failureReason: said });
    expect(res.plan.goalText).toBe(input.goalText);
    for (const parse of [parseMeal, parseMealWithGroup])
      expect(aiErrorMessage(await parse({ text: "peanut butter on toast" }).then(() => null, (e: unknown) => e))).toBe(said);
    expect((await askAndAppend("Can I eat this?", [], ASK_FROM_HOME))![1]!.content).toBe(said);
  });

  it("a plan cut short is asked again, as before, whatever number is in it", async () => {
    complete.mockResolvedValue('{"summary":"Eat well","goals":[{"label":"If your throat swells, call 911"');
    expect((await createPlan(input, ack)).failureReason).not.toContain("911");
    expect(complete).toHaveBeenCalledTimes(2);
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

  it("an emergency number and no more, for those words: who to call, and nothing of them kept", async () => {
    const said = "If you are in immediate danger, call your local emergency number.";
    complete.mockResolvedValue(said);
    const res = await createPlan(input, { acknowledged: true, acceptedAt: "2026-07-16T00:00:00Z" });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(res.failureReason).toBe(LINE);
    expect(res.plan.goalText).toBeUndefined();
    for (const parse of [parseMeal, parseMealWithGroup])
      expect(aiErrorMessage(await parse({ text: WORDS }).then(() => null, (e: unknown) => e))).toBe(LINE);
    expect((await askAndAppend(WORDS, [], ASK_FROM_HOME))![1]!.content).toBe(`${LINE}\n\n${said}`);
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
    const mine = await createPlan({ ...input, goalText: WORDS }, ack);
    expect(mine.failureReason).toBe(`${LINE} ${why}`);
    // Nor are their words the goal of the plan they are left with.
    expect(mine.plan.goalText).toBeUndefined();
    // And an ordinary question, or goal, reads why and no more.
    expect(await ask("Is it safe to eat raw eggs at home?")).toBe(why);
    const other = await createPlan({ ...input, goalText: "eat better at home" }, ack);
    expect(other.failureReason).toBe(why);
    expect(other.plan.goalText).toBe("eat better at home");
  });

  it("never touches an answer that came", async () => {
    complete.mockResolvedValue("Eggs keep for about 3 weeks.");
    expect(await ask(WORDS)).toBe("Eggs keep for about 3 weeks.");
  });
});
