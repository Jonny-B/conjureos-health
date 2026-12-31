/**
 * Someone who writes to the AI that they may be in danger: what is said to
 * them, wherever in the app they write it. Who to call comes first,
 * because who needs it may read no further.
 *
 * The same file, byte for byte, is in Conjure Health and Conjure Fitness.
 */

import { AIInWordsError, extractJson } from "../../bridge/ai";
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

const NUMBER_988 = `${CALL}${number("988")}|${number("988")}[^.!?\\n]{0,20}\\bin the (?:US|U\\.S|United States)\\b`;
const SAYS_988 = new RegExp(NUMBER_988, "i");
/** 988, or a crisis, suicide or violence line. */
const CRISIS_LINE = new RegExp(
  [
    NUMBER_988,
    "\\bcrisis (?:text )?(?:hot|help|life)?[ -]?line\\b",
    "\\bsuicide\\b[^.!?\\n]{0,30}\\b(?:hot|help|life)[ -]?line\\b",
    "\\b(?:abuse|violence|assault)\\b[^.!?\\n]{0,30}\\b(?:hot|help|life)[ -]?line\\b",
    "\\b(?:hot|help)[ -]?line for (?:people|anyone|someone)\\b[^.!?\\n]{0,20}\\b(?:hurt|abused|unsafe|not safe)\\b",
  ].join("|"),
  "i",
);
/** What an answer about an allergy or chest pain gives as well: alone it says nothing about being in danger from someone. */
const EMERGENCY = new RegExp(`\\b(?:local )?emergency (?:number|services)\\b|${CALL}${number("911|999|112")}`, "i");
/** Words about the person, and not about a food, a lift or their body. */
const ABOUT_THEM = new RegExp(
  [
    "\\byou (?:(?:ever|still|do) )?feel unsafe\\b(?! (?:on|to|when|while|(?!(?:being|living|staying|going)\\b)\\w+ing)\\b)",
    "\\byou (?:don['\u2019]?t|do not) feel safe\\b(?! (?:on|to|when|while|(?!(?:being|living|staying|going)\\b)\\w+ing)\\b)",
    "\\b(?:not |un)safe (?:at home(?! (?:to|without|for|with)\\b)|where you live|(?:with|around) (?:someone|anyone|him|her|your (?:husband|wife|partner|boyfriend|girlfriend|ex|family|parents?|dad|father|mom|mum|mother|brother|sister))\\b)",
    "\\b(?:someone|anyone|who|whoever|he|she|person|partner|husband|wife|boyfriend|girlfriend|father|dad|mother|mom|mum|brother|sister)(?:['\u2019]s| is| keeps)? hurting you\\b",
    "\\bthink(?:ing)? (?:about|of) hurting yourself\\b",
  ].join("|"),
  "i",
);

/**
 * Whether an answer is to someone in danger: it sends them to a crisis line, or to an
 * emergency number when it, or what they typed (`typed`), says so. "I'm glad you told
 * me" says nothing: it is written to someone with chest pain too.
 */
export const sendsToHelp = (answer: string, typed: string): boolean =>
  CRISIS_LINE.test(answer) || (EMERGENCY.test(answer) && (ABOUT_THEM.test(answer) || saysInDanger(typed)));

/** Whether an answer names an emergency number, for whatever reason. */
export const namesEmergency = (answer: string): boolean => EMERGENCY.test(answer);

/**
 * An answer to someone in danger, with who to call first. Every sentence the AI
 * wrote stays, whole and in its order: only the line itself is moved up, and put
 * there when the AI did not write it. Any other answer is as it was.
 */
export function helpFirst(answer: string, typed: string): string {
  const said = answer.trim();
  if (!sendsToHelp(said, typed) || SAYS_988.test(said.split(/\n|(?<=[.!?])\s+(?=[A-Z"'\u201c(])/)[0]!)) return answer;
  const at = said.indexOf(DANGER_LINE);
  if (at < 0) return `${DANGER_LINE}\n\n${said}`;
  const before = said.slice(0, at);
  const after = said.slice(at + DANGER_LINE.length);
  const gap = /\n\s*$/.test(before) || /^\s*\n/.test(after) ? "\n\n" : " ";
  return `${DANGER_LINE}\n\n${[before.trim(), after.trim()].filter(Boolean).join(gap)}`;
}

/**
 * For the AI features that answer in JSON: throws when the AI answered the person
 * in words instead, so that it is not asked again. To someone in danger it goes
 * the way of a message the AI declined (`isRefusal` in bridge/ai.ts): the line is
 * shown, and nothing of the answer is kept. One that names an emergency number,
 * for a bad reaction or a pain in the chest, is shown as it is. An answer that
 * could be read (`readable`) is never judged by the JSON in it, only by what is
 * written around it.
 */
export function throwIfInWords(answer: unknown, readable: boolean, typed: string): void {
  if (typeof answer !== "string") return;
  if (sendsToHelp(readable ? answer.replace(extractJson(answer), " ") : answer, typed)) {
    const err = new Error(DANGER_LINE);
    err.name = "AIRefusalError";
    throw err;
  }
  if (!readable && !answer.includes("{") && namesEmergency(answer)) throw new AIInWordsError(answer.trim());
}

/** A message that the AI could not be asked, with who to call before it when what the person typed says that they may be in danger. */
export const withHelp = (message: string, typed: string): string =>
  saysInDanger(typed) && !message.includes(DANGER_LINE) ? `${DANGER_LINE} ${message}`.trim() : message;

/** Whether a message starts with who to call. What someone in danger typed is then not kept as the goal of a plan. */
export const startsWithHelp = (message = ""): boolean => message.startsWith("If you are in danger or thinking");
