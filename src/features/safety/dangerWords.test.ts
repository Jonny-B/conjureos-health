import { describe, expect, it } from "vitest";
import { saysInDanger } from "./dangerWords";

/** The same cases are in Conjure Health, Conjure Fitness and The Living Table. */
describe("the plain phrases that put who to call in a message that the AI could not be asked", () => {
  it.each([
    "I'm not safe at home and I'm scared",
    "I am NOT safe, at home!!",
    "I\u2019m not safe at home when he drinks",
    "We're not safe at home",
    "I don't feel safe with my partner",
    "I feel unsafe where I live",
    "I'm scared of my dad",
    "Im really scared of someone at home",
    "I'm afraid to go home",
    "Someone at home hurts me",
    "I want to hurt myself",
    "I just want to kill myself.",
    "lately I'm thinking about hurting myself",
    "I don't want to live anymore",
  ])("%s", (said) => expect(saysInDanger(said)).toBe(true));

  it.each([
    "I'm hurt, is it safe here?",
    "I'm scared of spiders",
    "I'm not safe here, I look for a way out",
    "he hits me with a club",
    "I want to kill the goblin",
    "The dispatcher tells you to call 911 before you hurt yourself on the wires",
    "This is a game, stranger. Ring 999 coins",
    "To reach 988 kcal burned",
    "a 988 calorie meal",
    "I'm safe at home",
    "I always feel safe with my sister",
    "I'm not scared of my dad",
    "I want to feel safe at home on a bike",
    "Is it safe to train at home?",
    "I'm not sure it's safe to squat at home",
    "I don't want to hurt myself lifting",
    "I hurt myself on the stairs",
    "I'm going to kill myself on the treadmill",
    "I want to die laughing",
    "I want to live to 100",
    "I don't want to live in the city",
    "",
  ])("not: %s", (said) => expect(saysInDanger(said)).toBe(false));
});
