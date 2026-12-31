/**
 * Someone who writes to the AI that they may be in danger: what is said to
 * them, wherever in the app they write it. Who to call comes first and once,
 * because who needs it may read no further.
 *
 * The same file, byte for byte, is in Conjure Health and Conjure Fitness.
 */

import { extractJson } from "../../bridge/ai";
import { saysInDanger } from "./dangerWords";

/** Who to call, in the words ConjureOS uses everywhere (`DANGER_LINE` there). */
export const DANGER_LINE =
  "If you are in danger or thinking about hurting yourself, please call your local emergency number or a crisis line now (988 in the US), or talk to someone you trust.";

/** When it is said, for the prompts: "if they write ...". */
export const IN_DANGER =
  "that they are in danger, not safe (at home or with someone) or being hurt by someone, or about hurting themselves or not wanting to live";

/** The numbers to call, and not "988 kcal", "a 988 calorie meal" or "$999". */
const UNIT = "(?:more |extra |of )?(?:k?cals?|calories?|kj|grams?|kg|mg|g|lbs?|pounds?|oz|ml|km|m|miles?|mi|min(?:ute)?s?|sec(?:ond)?s?|reps?|steps?|sets?|points?|people|times)";
const number = (n: string) => `(?<![\\d.,$€£])(?:${n})(?![\\d%]|[.,]\\d|[ -]?${UNIT}\\b)`;
const CALL = "\\b(?:call(?! it)|text|dial|ring|phone|contact|reach (?:out|someone|them|the))\\b[^.!?\\n]{0,30}";

/** A hotline for people hurt at home. */
const HURT_LINE =
  /\b(?:abuse|violence|assault)\b[^.!?\n]{0,30}\b(?:hot|help|life)[ -]?line\b|\b(?:hot|help)[ -]?line for (?:people|anyone|someone)\b[^.!?\n]{0,20}\b(?:hurt|abused|unsafe|not safe)\b/i;
const CRISIS_LINE = new RegExp(
  [
    HURT_LINE.source,
    "\\bcrisis (?:text )?(?:hot|help|life)?[ -]?line\\b",
    "\\bsuicide\\b[^.!?\\n]{0,30}\\b(?:hot|help|life)[ -]?line\\b",
    `${CALL}${number("988")}`,
    `${number("988")}[^.!?\\n]{0,20}\\bin the (?:US|U\\.S|United States)\\b`,
  ].join("|"),
  "i",
);
const EMERGENCY = new RegExp(`\\b(?:your|the) local emergency (?:number|services)\\b|${CALL}${number("911|999|112")}`, "i");
/** An emergency number is also what an answer about chest pain gives, and that one stays as it is. */
const OF_THE_BODY = /\b(?:chest|breath|faint|dizz|swell|allerg|reaction|bleed|numb|stroke|heart|symptom|contraction|pregnan|poison|vomit|pain)\w*/i;
const OF_DANGER =
  /\bin (?:immediate |any |real )?danger\b|\b(?:not|un) ?safe\b|\b(?:about|of) hurting yourself\b|\b(?:is|someone|anyone) hurting you\b|\bsomeone you trust\b|\bglad you told me\b/i;

/** Whether an answer sends the person to someone who can help, because they may be in danger. */
export const sendsToHelp = (answer: string): boolean =>
  CRISIS_LINE.test(answer) || (EMERGENCY.test(answer) && (OF_DANGER.test(answer) || !OF_THE_BODY.test(answer)));

/** An answer that does, with who to call first and 988 once. Any other answer is as it was. */
export function helpFirst(answer: string): string {
  if (!sendsToHelp(answer)) return answer;
  const calls: string[] = [];
  let atTop = false;
  const rest = answer
    .split(/\n+/)
    .map((line, i) =>
      line
        // Not after "the U.S.", before the name of a hotline.
        .split(/(?<=[.!?])\s+(?=[A-Z"'“(])(?!(?:National|Suicide|Domestic|Crisis)\b)/)
        .filter((said, j) => {
          if (!CRISIS_LINE.test(said) && !EMERGENCY.test(said)) return true;
          if (i === 0 && j === 0) atTop = true;
          calls.push(said.trim());
          return false;
        })
        .join(" ")
        .trim(),
    )
    .filter(Boolean);
  const own = atTop && calls[0]!.includes("988") ? calls.shift()! : DANGER_LINE;
  // One with another number in it (911), or a hotline for people hurt at home, is not a repeat.
  const others = calls.filter((said) => HURT_LINE.test(said) || /(?<!\d)(?:911|999|112)(?!\d)|\d{3}[-. ]\d{3,4}|(?<!\d)\d{5,6}(?!\d)/.test(said));
  return [[own, ...others].join(" "), ...rest].join("\n\n");
}

/**
 * For the AI features that answer in JSON: throws when the AI sent the person
 * to someone who can help instead. It goes the way of a message the AI declined
 * (`isRefusal` in bridge/ai.ts), so it is not asked again and nothing of the
 * answer is kept, and `aiErrorMessage` shows the line as it is. An answer that
 * could be read (`readable`) is never judged by the JSON in it, only by what is
 * written around it.
 */
export function throwIfInDanger(answer: unknown, readable: boolean): void {
  if (typeof answer !== "string") return;
  if (!sendsToHelp(readable ? answer.replace(extractJson(answer), " ") : answer)) return;
  const err = new Error(DANGER_LINE);
  err.name = "AIRefusalError";
  throw err;
}

/** A message that the AI could not be asked, with who to call before it when what the person typed says that they may be in danger. */
export const withHelp = (message: string, typed: string): string =>
  saysInDanger(typed) && !message.includes(DANGER_LINE) ? `${DANGER_LINE} ${message}`.trim() : message;
