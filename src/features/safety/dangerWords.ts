/**
 * Plain phrases in which someone says that they are not safe, or want to hurt
 * themselves. Read only when the AI could not be asked: the message that says so
 * then has who to call in it, since nobody else has read the words. It decides
 * nothing else, and nothing is stored or sent because of it.
 *
 * The same file, byte for byte, is in Conjure Health, Conjure Fitness and The
 * Living Table: change it in all three.
 */

const SOMEONE =
  "(?:my (?:husband|wife|partner|spouse|boyfriend|girlfriend|ex|dad|daddy|father|mum|mom|mother|step ?(?:dad|father|mum|mom|mother)|parents?|brother|sister|son|uncle|aunt|roommate|flatmate|housemate|family)|(?:someone|somebody) (?:at home|in my (?:home|house|family)|i live with)|(?:the )?(?:person|people|man|woman) i live with|who i live with)";
const AT_HOME = "(?:at home|in my (?:own )?(?:home|house)|where i live)";
const I_AM = "(?:i am|im|i feel|we are|we feel)";
const VERY = "(?:(?:so|very|really|too|just|always|still) )*";
const HURT_ME = "(?:hurts?|hits?|beats?|threatens|is hurting|is hitting|keeps hurting|keeps hitting|is going to hurt)";

/** "I want to die laughing", "after leg day": the rest of the sentence shows that it is a saying. */
const NO_SAYING = "(?! (?:laughing|after|during|doing|with (?:this|these)|on (?:the|this|these)|in (?:the|this) (?:gym|class|session))\\b)";

const PHRASES = new RegExp(
  "\\b(?:" +
    [
      `(?:${I_AM} ${VERY}(?:(?:not|no longer) ${VERY}safe|unsafe)|(?:i|we) (?:dont|do not|never) feel ${VERY}safe) (?:${AT_HOME}|with ${SOMEONE}|with (?:him|her|them))`,
      `(?:my )?home (?:is not|isnt|is no longer) (?:a )?safe(?: place)? for me`,
      `${I_AM} ${VERY}(?:scared|afraid|frightened|terrified) (?:of ${SOMEONE}|${AT_HOME}|(?:to go|to be|of going|of being|to stay) (?:back )?(?:at )?home)`,
      `${SOMEONE} ${HURT_ME} me`,
      `i (?:(?:really|just|still|sometimes|often) )*(?:want|wanted|wanna|plan|need) (?:to )?(?:hurt|harm|kill) myself`,
      "(?:thinking|thoughts|thought) (?:of|about) (?:hurting|harming|killing) myself",
      `${I_AM} (?:going to|gonna) (?:harm|kill) myself${NO_SAYING}`,
      `${I_AM} (?:feeling )?${VERY}suicidal`,
      "i (?:dont|do not|no longer) want to (?:live|be alive)(?! (?:in|near|on)\\b)",
      `i (?:(?:really|just|still) )*(?:want|wanted) to (?:die|end my life|end it all)${NO_SAYING}`,
    ].join("|") +
    ")\\b",
);

/** Whether the words hold one of the phrases, whole. Case and punctuation do not count. */
export function saysInDanger(words: string): boolean {
  const plain = words
    .toLowerCase()
    .replace(/\bwe['\u2019]re\b/g, "we are")
    .replace(/['\u2018\u2019\u02bc`]/g, "")
    .replace(/[.!?\n]+/g, " . ")
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .trim();
  return PHRASES.test(plain);
}
