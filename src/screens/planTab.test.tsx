// @vitest-environment jsdom
/**
 * The home card and the Plan tab, over the real store (bug hunt D8, Health
 * review 1, 2, 4, 5, 8 and nit 4): what someone the safety check gates sees,
 * an age an older version filled in, the weigh-in box, and Trends after a
 * delete elsewhere.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_GOALS, DEFAULT_PROFILE, type Plan, type Profile } from "../types";
import { __resetRepository, getRepository } from "../data/repository";
import { vfs } from "../bridge/vfs";
import { planToShow } from "../features/plan/display";
import { planTracksCalories } from "../features/plan/model";
import { WeightCard } from "../components/WeightCard";
import { DiaryScreen } from "./DiaryScreen";
import { PlanScreen } from "./PlanScreen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const person: Profile = { ...DEFAULT_PROFILE, age: 32, weightKg: 82 };
const plan: Plan = {
  id: "p1", mode: "eat_better", durationWeeks: 4, startDate: "2026-12-01", endDate: "2026-12-28",
  goals: [{ id: "a", label: "Stay under 1,200 calories a day", kind: "nutrition" }],
  targets: { dailyCalories: 1700 },
  safety: { ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light" },
  liability: { acknowledged: true, acceptedAt: "2026-12-01T00:00:00Z" },
  createdAt: "2026-12-01T00:00:00Z",
};

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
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

/** Both screens, given the plan and profile as App gives them. */
async function show(stored: Plan | null, profile: Profile | null, nonce = 0) {
  const given = {
    plan: planToShow(stored, profile),
    tracksCalories: planTracksCalories(stored, profile),
    profile, goals: DEFAULT_GOALS, nonce,
  };
  const none = () => {};
  await act(async () =>
    root.render(
      <>
        <DiaryScreen {...given} date="2026-12-10" onChangeDate={none} onOpenMeal={none} onOpenPlan={none} onOpenExercise={none} onMutated={none} />
        <PlanScreen {...given} onPlanChange={none} onEditPlan={none} onChangeAnswers={none} onStartPlan={none} />
      </>,
    ),
  );
  await settle();
  return container.textContent!;
}

describe("someone the safety check gates", () => {
  const never = (text: string) => {
    for (const no of ["1,200", "1,700", "2,000", "Calorie Budget", "Daily targets", "calorie and macro targets"]) {
      expect(text).not.toContain(no);
    }
  };
  it("sees no target and no diet from an older plan", async () => {
    const text = await show({ ...plan, mode: "logging_only", targets: { dailyCalories: null }, safety: { ...plan.safety, pregnant: true } }, person);
    never(text);
    expect(text).toContain("Log everything you eat");
    expect(text).toContain("No calorie target");
  });
  it("sees none without a plan either", async () => {
    never(await show(null, { ...person, safety: { ...plan.safety, pregnant: true, answeredAt: "2026-12-02T00:00:00Z" } }));
    never(await show(null, { ...person, age: 15 }));
  });
  it("sees none on a plan that has one, at 15", async () => {
    never(await show(plan, { ...person, age: 15 }));
  });
  it("is told on the Plan tab why there is none (merge review 3, S2)", async () => {
    const why = "No calorie target · until 2026-12-28That is because of your safety answers. Change my answers";
    const yes = { ...plan.safety!, pregnant: true, answeredAt: "2026-12-02T00:00:00Z" };
    expect(await show({ ...plan, safety: yes }, person)).toContain(why);
    // Answered with a plan that is gone, on another device.
    expect(await show(plan, { ...person, safety: yes })).toContain(why);
    expect(await show(plan, { ...person, age: 15 })).toContain(why);
    // One from before they answered otherwise is no reason, and neither is a target.
    for (const other of [plan, { ...plan, mode: "logging_only" as const, targets: { dailyCalories: null } }]) {
      expect(await show(other, person)).not.toContain("safety answers");
    }
  });
});

it("says when a plan counts on an age nobody typed", async () => {
  expect(await show(plan, { ...person, age: 30 })).toContain("This plan takes your age as 30");
  expect(await show(plan, person)).not.toContain("takes your age");
  expect(await show({ ...plan, safety: { ...plan.safety, ageGiven: true } }, { ...person, age: 30 })).not.toContain("takes your age");
});

describe("the weigh-in box", () => {
  const box = () => container.querySelector<HTMLInputElement>("input")!;
  const log = async (typed: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), typed);
      box().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent === "Log")!.click());
    await settle();
    return (await (await getRepository()).listWeights())[0]?.weightKg;
  };
  beforeEach(() => act(async () => root.render(<WeightCard profile={person} />)));

  it("takes 82,5 as 82.5", async () => {
    expect(await log("82,5")).toBe(82.5);
    expect(box().value).toBe("");
  });
  it("refuses a weight nobody has, in words, and keeps what was typed", async () => {
    expect(await log("825")).toBeUndefined();
    expect(container.textContent).toContain("Enter a weight between 25 and 400 kg.");
    expect(box().value).toBe("825");
  });
});

it("Trends drops weigh-ins deleted while it is open", async () => {
  const repo = await getRepository();
  await repo.upsertWeight({ date: "2026-12-09", weightKg: 81 });
  expect(await show(plan, person)).toContain("2026-12-09");
  await repo.clearWeights();
  expect(await show(plan, person, 1)).not.toContain("2026-12-09");
});
