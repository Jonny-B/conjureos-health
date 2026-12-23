// @vitest-environment jsdom
/**
 * The plan questionnaire against the real store: who gets a plan without the
 * AI, and what an edit starts from and keeps (bug hunt D8 H4, H11, H15, H18).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Plan, Profile } from "../types";
import { DEFAULT_GOALS } from "../types";
import type { WizardBody } from "../features/plan/planService";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const complete = vi.fn(async () => {
  throw new Error("asked the AI");
});
vi.mock("../bridge/ai", async (orig) => ({
  ...(await orig<typeof import("../bridge/ai")>()),
  complete,
  isAiAvailable: () => true,
}));

const { __resetRepository, getRepository } = await import("../data/repository");
const { commitNewPlan, modifyPlanInPlace } = await import("../features/plan/planService");
const { vfs } = await import("../bridge/vfs");
const { WizardScreen } = await import("./WizardScreen");
const { SettingsSheet } = await import("./SettingsSheet");

const person: Profile = {
  sex: "female", age: 32, heightCm: 168, weightKg: 75, goalWeightKg: 70,
  activityLevel: "light", direction: "lose", units: "metric",
};
const planOf = (over: Partial<Plan>): Plan => ({
  id: "p1", mode: "eat_better", durationWeeks: 4, startDate: "2026-12-01", endDate: "2026-12-28",
  goals: [{ id: "g", label: "Protein at every meal", kind: "nutrition" }],
  targets: { dailyCalories: 1700 },
  safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light", ageGiven: true, sexGiven: true },
  liability: { acknowledged: true, acceptedAt: "2026-12-01T00:00:00Z" },
  createdAt: "2026-12-01T00:00:00Z", goalText: "feel better", ...over,
});

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  complete.mockClear();
  await vfs.rm("store.json").catch(() => {});
  localStorage.clear();
  __resetRepository();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const tap = async (label: string) => {
  await act(async () => button(label).click());
  await settle();
};
const field = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const type = (label: string, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
const pickSex = (value: string) =>
  act(async () => {
    const s = container.querySelector("select")!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(s, value);
    s.dispatchEvent(new Event("change", { bubbles: true }));
  });
const box = (text: string) =>
  [...container.querySelectorAll("label.check-row")].find((l) => l.textContent?.includes(text))!.querySelector("input")!;

/** The wizard, wired to the real plan service as App wires it. */
async function wizard(profile: Profile | null, editPlan: Plan | null = null) {
  const out: { profile: Profile | null; plan: Plan | null } = { profile, plan: editPlan };
  await act(async () =>
    root.render(
      <WizardScreen
        key={Math.random()}
        profile={out.profile}
        editPlan={editPlan}
        onComplete={async (plan: Plan, body: WizardBody) => {
          const r = await commitNewPlan(plan, { body, currentProfile: out.profile, currentGoals: DEFAULT_GOALS });
          Object.assign(out, { profile: r.profile, plan: r.plan });
        }}
        onModify={async (body, patch) => {
          const r = await modifyPlanInPlace(editPlan!, body, patch, { currentProfile: out.profile, currentGoals: DEFAULT_GOALS });
          Object.assign(out, { profile: r.profile, plan: r.plan });
        }}
      />,
    ),
  );
  await settle();
  if (!editPlan) await tap("I understand");
  await tap("Continue");
  return out;
}

describe("someone the safety check gates (H4)", () => {
  it("has to give an age, which starts blank", async () => {
    await wizard(null);
    expect(field("Age").value).toBe("");
    await type("Height", "165");
    await type("Weight", "60");
    expect(button("Continue").disabled).toBe(true);
    expect(container.textContent).toContain("Enter your age to continue.");
  });

  it("gets the logging plan at 15, with nothing asked of the AI and no agreement", async () => {
    const out = await wizard(null);
    await type("Age", "15");
    await tap("Continue");
    expect(container.textContent).not.toContain("Building your plan uses the AI");
    await tap("Build my plan");
    await tap("Start plan");
    expect(complete).not.toHaveBeenCalled();
    expect(out.plan).toMatchObject({ mode: "logging_only", targets: { dailyCalories: null } });
    expect(out.plan!.goals.map((g) => g.label)).toEqual(["Log everything you eat", "A weekly weigh-in"]);
  });
});

describe("answers nobody gave (Health review 4, live finding L25)", () => {
  it("asks for the sex, which starts unanswered, when a target is worked out from it", async () => {
    await wizard(null);
    await type("Age", "32");
    await type("Height", "165");
    await type("Weight", "60");
    expect(container.querySelector("select")!.value).toBe("");
    expect(button("Continue").disabled).toBe(true);
    expect(container.textContent).toContain("Choose your sex to continue.");
    await pickSex("female");
    expect(button("Continue").disabled).toBe(false);
  });

  it.each([30, 28])("asks again for the %s an older version filled in, and for its Female", async (age) => {
    const old = planOf({ safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" } });
    const out = await wizard({ ...person, age }, old);
    expect(field("Age").value).toBe("");
    expect(container.querySelector("select")!.value).toBe("");
    expect(button("Continue").disabled).toBe(true);
    await type("Age", "15");
    await tap("Continue");
    await tap("Rebuild my plan");
    await tap("Start plan");
    expect(out).toMatchObject({ plan: { mode: "logging_only" }, profile: { age: 15 } });
  });

  it("keeps what was typed or picked, and does not ask twice", async () => {
    const old = planOf({ safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" } });
    await wizard({ ...person, age: 31, sex: "male" }, old);
    expect(field("Age").value).toBe("31");
    expect(container.querySelector("select")!.value).toBe("male");
    const out = await wizard({ ...person, age: 30 }, old);
    await type("Age", "30");
    await pickSex("female");
    await tap("Continue");
    await tap("Review changes");
    await tap("Save changes");
    await wizard(out.profile, out.plan);
    expect(field("Age").value).toBe("30");
    expect(container.querySelector("select")!.value).toBe("female");
  });
});

describe("the safety answers without a plan (Health review 2)", () => {
  it("open as last given, so unticking one is a choice", async () => {
    await wizard({ ...person, safety: { ageBand: "18_39", pregnant: true, cardiacFlag: false, activityLevel: "light", answeredAt: "2026-12-01T00:00:00Z" } });
    expect(box("Pregnant").checked).toBe(true);
    expect(box("heart condition").checked).toBe(false);
  });
});

describe("editing a plan", () => {
  it("opens the safety boxes as they were answered and keeps them (H18)", async () => {
    const gated = planOf({ mode: "logging_only", safety: { ageBand: "18_39", pregnant: true, cardiacFlag: true, activityLevel: "light" } });
    const out = await wizard(person, gated);
    expect(box("Pregnant").checked).toBe(true);
    expect(box("heart condition").checked).toBe(true);
    await act(async () => box("Pregnant").click());
    await tap("Continue");
    await tap("Review changes");
    // Health review 1: its goals are the built-in ones now, not kept.
    expect(container.textContent).not.toContain("keep its goals");
    expect(container.textContent).toContain("This plan has no calorie target.");
    await tap("Save changes");
    expect(out.plan).toMatchObject({ id: "p1", mode: "logging_only", safety: { pregnant: false, cardiacFlag: true } });
    expect(out.plan!.goals.map((g) => g.label)).toEqual(["Log everything you eat", "A weekly weigh-in"]);
  });

  it("goes back to a plan with a target once no answer rules it out (H18)", async () => {
    const gated = planOf({ mode: "logging_only", safety: { ageBand: "18_39", pregnant: true, cardiacFlag: false, activityLevel: "light" } });
    await wizard(person, gated);
    await act(async () => box("Pregnant").click());
    expect(field("Weight")).not.toBeNull();
    await pickSex("female");
    await tap("Continue");
    expect(button("Rebuild my plan")).toBeDefined();
  });

  it("forgets a goal weight that was emptied (H15)", async () => {
    const out = await wizard(person, planOf({}));
    await type("Goal weight", "");
    await tap("Continue");
    await tap("Review changes");
    await tap("Save changes");
    expect(out.profile!.goalWeightKg).toBeUndefined();
    expect((await (await getRepository()).getProfile())!.goalWeightKg).toBeUndefined();
    expect(out.profile!.direction).toBe("maintain");
  });
});

describe("units chosen before there is a plan (H11)", () => {
  async function imperial() {
    const onSave = vi.fn();
    await act(async () => root.render(<SettingsSheet goals={DEFAULT_GOALS} profile={null} onClose={() => {}} onSave={onSave} />));
    await tap("Imperial (lb, in)");
    return onSave.mock.calls[0]?.[1] as Profile | undefined;
  }

  it("are kept", async () => {
    expect((await imperial())?.units).toBe("imperial");
    __resetRepository();
    expect((await (await getRepository()).getProfile())?.units).toBe("imperial");
  });

  it("do not pass default numbers off as the person's", async () => {
    const saved = (await imperial())!;
    const out = await wizard(saved);
    expect(field("Age").value).toBe("");
    expect(field("Weight").value).toBe("");
    expect(field("Height feet")).not.toBeNull();
    await type("Age", "16");
    await tap("Continue");
    await tap("Build my plan");
    await tap("Start plan");
    expect(out.profile).toMatchObject({ units: "imperial", age: 16, placeholderStats: true });
    // Editing it does not ask for the age again.
    await wizard(out.profile, out.plan);
    expect(field("Age").value).toBe("16");
  });

  it("never replace a stored profile the screen was not given", async () => {
    await (await getRepository()).saveProfile(person);
    expect(await imperial()).toMatchObject({ ...person, units: "imperial" });
  });
});
