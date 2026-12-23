/** Long text is cut on a word or a sentence, never inside one (live finding L24). */
import { describe, expect, it } from "vitest";
import { shorten } from "./shorten";

describe("shorten", () => {
  it("leaves what fits", () => {
    expect(shorten("  Your plan ", 200)).toBe("Your plan");
    expect(shorten("abcde", 5)).toBe("abcde");
  });
  it("stops after a sentence that fills half of the room", () => {
    const s = "Eat 1.5 cups of beans a day. Then a second, longer sentence that does not fit.";
    expect(shorten(s, 40)).toBe("Eat 1.5 cups of beans a day.");
    expect(shorten("One. Two. Three. Four.", 16)).toBe("One. Two. Three.");
  });
  it("else after a word, with an ellipsis, inside the limit", () => {
    expect(shorten("A steady plan to your 77.5 kg goal before spring", 40)).toBe("A steady plan to your 77.5 kg goal…");
    expect(shorten("Yes. A steady plan to your 77.5 kg goal before spring", 40)).toBe("Yes. A steady plan to your 77.5 kg goal…");
    expect(shorten("Chicken, rice, peas and gravy", 14)).toBe("Chicken, rice…");
    for (let n = 2; n < 60; n++) expect(shorten("A steady plan to your 77.5 kg goal before spring, no rush", n).length).toBeLessThanOrEqual(n);
  });
  it("cuts a word only when it is all there is", () => {
    expect(shorten("Donaudampfschifffahrt", 10)).toBe("Donaudamp…");
  });
});
