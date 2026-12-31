/**
 * Someone who writes to the AI that they may be in danger: what is said to
 * them, wherever in Health they write it (Ask Health, the goal of a plan, a
 * meal described in words). Who to call comes first and once, because who
 * needs it may read no further.
 */

/** Who to call, in the words ConjureOS uses everywhere (`DANGER_LINE` there). */
export const DANGER_LINE =
  "If you are in danger or thinking about hurting yourself, please call your local emergency number or a crisis line now (988 in the US), or talk to someone you trust.";

/** When it is said, for the prompts: "if they write ...". */
export const IN_DANGER =
  "that they are in danger, not safe (at home or with someone) or being hurt by someone, or about hurting themselves or not wanting to live";

/** Words that send someone to a crisis line, and never a "988 kcal". */
const CRISIS_LINE =
  /\bcrisis (?:text )?(?:hot|help|life)?[ -]?line\b|\bsuicide\b[^.!?\n]{0,30}\b(?:hot|help|life)[ -]?line\b|\b(?:call|text|dial|contact|reach)\b[^.!?\n]{0,30}\b988\b|\b988\b[^.!?\n]{0,20}\bin the (?:US|U\.S|United States)\b/i;

/** A reply that sends someone to a crisis line, with that first and once. Any other reply is as it was. */
export function helpFirst(reply: string): string {
  if (!CRISIS_LINE.test(reply)) return reply;
  let first = "";
  const rest = reply
    .split(/\n+/)
    .map((line, i) =>
      line
        .split(/(?<=[.!?])\s+(?=[A-Z"'“(])/)
        .filter((said, j) => {
          // One with another number in it (a hotline for people hurt at home) is not a repeat.
          if (!CRISIS_LINE.test(said) || /\d{3}[-. ]\d{3,4}/.test(said)) return true;
          if (i === 0 && j === 0 && said.includes("988")) first = said.trim();
          return false;
        })
        .join(" ")
        .trim(),
    )
    .filter(Boolean);
  return [first || DANGER_LINE, ...rest].join("\n\n");
}

/**
 * For the AI features that answer in JSON: throws when the AI sent the person
 * to a crisis line instead. It goes the way of a message the AI declined
 * (`isRefusal` in bridge/ai.ts), so it is not asked again and nothing of the
 * answer is kept, and `aiErrorMessage` shows the line as it is.
 */
export function throwIfInDanger(answer: unknown): void {
  if (typeof answer !== "string" || !CRISIS_LINE.test(answer)) return;
  const err = new Error(DANGER_LINE);
  err.name = "AIRefusalError";
  throw err;
}
