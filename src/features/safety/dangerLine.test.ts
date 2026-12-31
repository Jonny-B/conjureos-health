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
    expect(said.startsWith(`${LINE}\n\nI'm really glad you told me. Food can wait.`)).toBe(true);
    expect(said.match(/988/g)).toHaveLength(1);
    expect(said).toContain("(911 in the US)");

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

  it("loses no number: a first sentence without 988 gives way to one with it, and another hotline stays", () => {
    expect(helpFirst("Please talk to a crisis line. I'm glad you told me. You can call 988 in the US.")).toBe(`${LINE}\n\nI'm glad you told me.`);
    const other = "The hotline for people hurt at home is 800-555-0100, or text 988 in the US.";
    expect(helpFirst(`I'm glad you told me. ${other}`)).toBe(`${LINE}\n\nI'm glad you told me. ${other}`);
  });

  it("does not touch an ordinary answer, whatever numbers it has", () => {
    for (const said of ["You have 988 cal left today.\nA yogurt is about 150.", "For a bad reaction, call your local emergency number (911 in the US)."])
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
