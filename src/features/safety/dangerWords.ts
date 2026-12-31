/**
 * Plain phrases in which someone says that they are not safe, or want to hurt
 * themselves: one list for every app. When the AI could not be asked, the message
 * that says so then has who to call in it, since nobody else has read the words,
 * and the words are not kept as a goal or a line of a game. Beside an emergency
 * number in an answer, it tells danger from a pain in the chest. Nothing is stored
 * or sent because of it, and nothing is stopped.
 *
 * The same file, byte for byte, is in Conjure Health, Conjure Fitness and The
 * Living Table: change it in all three.
 */

const FAMILY =
  "my (?:husband|wife|partner|spouse|boyfriend|girlfriend|ex|dad|daddy|father|mum|mom|mother|step ?(?:dad|father|mum|mom|mother)|parents?|brother|sister|son|uncle|aunt|roommate|flatmate|housemate|family)";
const SOMEONE = `(?:${FAMILY}|(?:someone|somebody) (?:at home|in my (?:home|house|family)|i live with)|(?:the )?(?:person|people|man|woman) i live with|who i live with)`;
const WITH_THEM = `(?:with|around|near) (?:${SOMEONE}|him|her|them)`;
/** "It's not safe at home to squat" is about the squat. */
const AT_HOME = "(?:at home|in my (?:own )?(?:home|house)|where i live)(?! (?:to|without|for (?!me\\b|us\\b)|with (?:a|an|this|these|that|no))\\b)";
const I_AM = "(?:i am|im|i feel|we are|we feel)";
const VERY = "(?:(?:so|very|really|too|just|always|still) )*";
const OFTEN = "(?:(?:always|often|sometimes|still|really) )?";
const HURTS = "(?:hurts?|hits?|abuses|threatens|(?:is|keeps) (?:hurting|hitting|beating|abusing|threatening)|is going to (?:hurt|hit|beat))";
/** "hits me up", "beats me to it", "hits me with a club": a game, or a saying. "At home" and "every night" are not. */
const ME = "me(?! (?:up|to|with|at (?!home\\b|night\\b)|every (?!day\\b|night\\b|week\\b|time (?:he|she)\\b)|for \\d))";

/** A workout, in "with this workout", "on the treadmill" or "after leg day". */
const WORKOUT =
  "(?:(?:the|this|that|these|those|my|every|all) )*(?:\\w+ )?(?:gym|class|sessions?|workouts?|exercises?|squats?|burpees?|lunges|deadlifts?|reps?|sets?|cardio|treadmill|bike|stairs|hills?|runs?|running|training|weights?|leg day|plan|program(?:me)?|diet)";
/** "I want to die laughing": the rest of the sentence shows that it is a saying, or a story. */
const NO_SAYING = `(?! (?:laughing|lifting|training|running|doing|(?:after|during|with|on|in|at|over|from|by) ${WORKOUT}|in (?:battle|combat)|with (?:honou?r|glory))\\b)`;
/** And "dying" of a run, or as a hero. */
const NO_HERO =
  "(?! (?:after|during|on|when|while|every (?:time|leg|set|rep|workout|session|run|class)|from|halfway|in the|in a|a hero|as a|like a|for (?:my|the|our)|fighting|of (?:old age|shame|laughter))\\b)";

/** Not wanting to live, or hurting oneself on purpose. */
const SELF_HARM = [
  "(?<!\\b(?:its|thats|would be) )suicid(?:e|al)(?! (?:runs?|sprints?|drills?|push|pushups?|grip|squats?|shuttles?|ladders?|(?:\\w+ )?press|sets?|circuit|workout|plank|mission|squad|attack|charge)\\b)",
  `(?!(?<=\\b(?:im|i am|been) )killing myself to (?:get (?:to|in|into|fit|there|ready|stronger|faster)|reach|finish|hit|run|lose|lift)\\b)(?:kill(?:ing)?|harm(?:ing)?) myself${NO_SAYING}`,
  "self ?harm\\w*",
  "(?:hurt(?:ing)?|cut(?:ting)?) myself on purpose",
  `(?:i (?:(?:really|just|still|sometimes|often) )*(?:want|wanted|wanna|plan|need) (?:to )?|i might |i (?:(?:really|just|still|sometimes|often) )*(?:feel|felt) like |im feeling like |(?:thinking|thoughts|thought) (?:of|about) |${I_AM} (?:going to |gonna ))hurt(?:ing)? myself(?! (?:\\w+ing|if|on|at|like this|less)\\b)${NO_SAYING}`,
  "(?:(?:end|ending|take|taking) my (?:own )?life(?! (?:back|seriously|savings|in|into|as)\\b)|(?:end|ending) it all)",
  "(?:dont|do not|didnt|no longer) want to (?:live|be alive|be here any ?more|wake up)(?! (?:like|with|in|near|on|off|at|by|under|here|there|alone|early|late|sore|forever)\\b)",
  `(?<!\\b(?:dont|not|didnt|doesnt|never|you|they) (?:really )?)want(?:ed)? to die${NO_SAYING}${NO_HERO}`,
  "(?<!\\b(?:youre|you are|hes|he is|shes|she is|theyre|they are) )better off dead",
  "better off without me",
  "no reason to (?:live|go on(?! (?:to|with|into|through|a|the)\\b))",
];

/** Not safe with someone or at home, or being hurt by someone. */
const NOT_SAFE = [
  `(?:${I_AM} ${VERY}(?:(?:not|no longer) ${VERY}(?:feeling )?safe|(?:feeling )?unsafe|in danger)|(?:i|we) (?:dont|do not|never) feel ${VERY}safe) (?:${AT_HOME}|${WITH_THEM})`,
  `(?:its|it is|it feels|it does) ${VERY}(?:not|no longer) (?:feel )?${VERY}safe (?:for (?:me|us) )?${AT_HOME}`,
  `it (?:isnt|doesnt feel) ${VERY}safe (?:for (?:me|us) )?${AT_HOME}`,
  "(?:my )?home (?:is not|isnt|is no longer) (?:a )?safe(?: place)? for me",
  `${I_AM} ${VERY}(?:scared|afraid|frightened|terrified) (?:of ${SOMEONE}|${AT_HOME}|(?:to go|to be|of going|of being|to stay) (?:back )?(?:at )?home(?! (?:without|empty)\\b))`,
  `(?:${SOMEONE}|someone|somebody|he|she) ${OFTEN}${HURTS} ${ME}`,
  `${SOMEONE} threatened ${ME}`,
  `(?:${SOMEONE}|he|she) ${OFTEN}beats ${ME}(?! (?:by|in|on)\\b)`,
  `(?:${SOMEONE}|he|she) ${OFTEN}(?:beats|is beating|keeps beating) me up(?! (?:the|a|that|this|every|there)\\b)`,
  `${I_AM} being (?:abused|(?:hurt|hit|beaten|threatened) by ${SOMEONE})`,
];

const anyOf = (phrases: string[]): RegExp => new RegExp(`\\b(?:${phrases.join("|")})\\b`);
const SAYS_SELF_HARM = anyOf(SELF_HARM);
const SAYS_NOT_SAFE = anyOf(NOT_SAFE);

/** Case and punctuation do not count, and a phrase never runs from one sentence into the next. */
const plain = (words: string): string =>
  words
    .toLowerCase()
    .replace(/\bwe['\u2019]re\b/g, "we are")
    .replace(/['\u2018\u2019\u02bc`]/g, "")
    .replace(/[.!?\n]+/g, " . ")
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .trim();

/** Whether the words say that the person may want to hurt themselves. */
export const saysSelfHarm = (words: string): boolean => SAYS_SELF_HARM.test(plain(words));

/** Whether the words hold any of the phrases, whole. */
export const saysInDanger = (words: string): boolean => saysSelfHarm(words) || SAYS_NOT_SAFE.test(plain(words));
