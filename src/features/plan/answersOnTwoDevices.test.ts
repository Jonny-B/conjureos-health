/**
 * What a person answered about themselves, on two devices of one account (bug
 * hunt D8, second merge review, M1 and M2): an answer goes only by a later one
 * to the same question, never because a device that had not heard it saved
 * something else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_GOALS, DEFAULT_PROFILE, type Plan, type Profile, type SafetyIntake } from "../../types";
import { Device, later, settle as settleAll, type Cloud } from "../../data/devices.testkit";
import type { MockRepository } from "../../data/mockRepository";
import { dismissFailure, standingFailure } from "../../data/saveFailure";
import { resolveSafeMode } from "../safety/intakeGate";
import { givenStats, planTracksCalories, safetyAnswers } from "./model";

let current: MockRepository;
vi.mock("../../data/repository", () => ({ getRepository: async () => current }));
const { commitNewPlan, decidePlanEdit, keepSafetyAnswers, latestPlan, modifyPlanInPlace } = await import("./planService");
type Body = Parameters<typeof modifyPlanInPlace>[1];

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const answers = (over: Partial<SafetyIntake> = {}): SafetyIntake => ({ ageBand: "18_39", pregnant: false, cardiacFlag: false, activityLevel: "light", ...over });
const person: Profile = { ...DEFAULT_PROFILE, age: 32, weightKg: 70, goalWeightKg: 60, direction: "lose" };
/** As version 1.46.1 stores one: its answers say no time. */
const planOf = (over: Partial<Plan> = {}): Plan => ({
  id: "p1", mode: "eat_better", durationWeeks: 4, startDate: "2026-11-20", endDate: "2026-12-28",
  goals: [{ id: "a", label: "Protein at every meal", kind: "nutrition" }],
  targets: { dailyCalories: 1700, protein: 100, carbs: 170, fat: 50 },
  safety: answers(), liability: { acknowledged: true, acceptedAt: "2026-11-20T00:00:00.000Z" }, createdAt: "2026-11-20T00:00:00.000Z", ...over,
});

let cloud: Cloud;
let phone: Device;
let desk: Device;
const settle = () => settleAll(phone, desk);
const as = <T>(d: Device, fn: (r: MockRepository) => Promise<T>) => d.on((r) => ((current = r), fn(r)));
const state = (d: Device) =>
  as(d, async (r) => {
    const [plan, profile] = [await r.getPlan(), await r.getProfile()];
    return { plan, profile, says: safetyAnswers(plan, profile), hasTarget: planTracksCalories(plan, profile) };
  });
/** Both devices, a while after this was saved on one. */
async function both(profile: Profile, plan: Plan | null): Promise<void> {
  await phone.open();
  await phone.stay(3 * MIN);
  await as(phone, async (r) => {
    await r.saveProfile(profile);
    if (plan) await r.savePlan(plan);
  });
  await phone.stay(MIN);
  await settle();
}
/** The plan wizard as it stands open on a device: what its boxes show. */
async function opened(d: Device) {
  const { plan, profile, says } = await state(d);
  const { age } = givenStats(plan, profile);
  return { plan, profile, seen: says || age ? { ...answers(), ...says, ...(age ? {} : { ageBand: undefined }) } : null };
}
type Open = Awaited<ReturnType<typeof opened>>;
/** Save it, with these answers and body numbers changed. */
const save = async (d: Device, change: Partial<SafetyIntake> = {}, body: Body = {}, open?: Open) => {
  const { plan, profile, seen } = open ?? (await opened(d));
  const safety = { ...answers(), ...seen, ...change } as SafetyIntake;
  const ctx = { currentProfile: profile, currentGoals: DEFAULT_GOALS, seen };
  const mode = resolveSafeMode("eat_better", safety, { direction: "maintain" });
  const modifies = plan && decidePlanEdit(plan, { mode, goalText: "", startDate: plan.startDate }) === "modify";
  return as(d, async () => {
    const stored = await latestPlan();
    if (stored && modifies && stored.id === plan.id) return modifyPlanInPlace(stored, body, { endDate: "2027-01-20", safety }, ctx);
    const made = planOf({ id: `on${Date.now()}`, mode, endDate: "2027-01-20", createdAt: new Date().toISOString(), safety });
    return commitNewPlan(mode === "logging_only" ? { ...made, targets: { dailyCalories: null } } : made, { ...ctx, body });
  });
};
/** What both devices end with, which is the same. */
async function end() {
  await settle();
  const [a, b] = [await state(phone), await state(desk)];
  expect(b).toEqual(a);
  return a;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(Date.parse("2026-12-01T12:00:00Z"));
  cloud = new Map();
  phone = new Device(cloud);
  desk = new Device(cloud);
  dismissFailure();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (globalThis as { window?: unknown }).window;
});

describe("an answer given on the phone", () => {
  it("stays when the laptop, which had not heard it, changes only the end date (A)", async () => {
    await both(person, planOf());
    later(HOUR);
    await save(phone, { pregnant: true });
    phone.sync();
    later(HOUR);
    // That the age is theirs is new to an old profile, and no answer to a question.
    await save(desk, { ageGiven: true });
    const { says, plan, hasTarget } = await end();
    expect(says).toMatchObject({ pregnant: true });
    expect(plan).toMatchObject({ endDate: "2027-01-20", safety: { pregnant: true } });
    expect(hasTarget).toBe(false);
  });

  it("stays beside another given on the laptop two days later (B)", async () => {
    await both(person, planOf());
    later(HOUR);
    await save(phone, { pregnant: true });
    phone.sync();
    later(2 * DAY);
    await save(desk, { cardiacFlag: true });
    expect((await end()).says).toMatchObject({ pregnant: true, cardiacFlag: true });
  });

  it("stays when the laptop corrects the age (C)", async () => {
    await both({ ...person, age: 39 }, planOf());
    later(HOUR);
    await save(phone, { cardiacFlag: true });
    phone.sync();
    later(2 * DAY);
    await save(desk, { ageBand: "40_59" }, { age: 40 });
    const { says, profile, hasTarget } = await end();
    expect(says).toMatchObject({ cardiacFlag: true, ageBand: "40_59" });
    expect(profile!.age).toBe(40);
    expect(hasTarget).toBe(false);
  });

  it("stays when a new laptop makes a plan before the account's file is there (D)", async () => {
    await both({ ...person, safety: answers({ pregnant: true, answeredAt: "2026-11-20T00:00:00.000Z" }) }, null);
    const laptop = new Device(cloud);
    later(DAY);
    await laptop.open();
    await save(laptop, answers(), { age: 32, sex: "female", heightCm: 170, weightKg: 70 }, { plan: null, profile: null, seen: null });
    laptop.sync();
    const { says, plan, hasTarget } = await end();
    expect(plan!.id).toContain("on");
    expect(says!.pregnant).toBe(true);
    expect(hasTarget).toBe(false);
  });

  it("is taken back on the laptop months later, and stays so on both", async () => {
    await both(person, planOf());
    await save(phone, { pregnant: true });
    await settle();
    later(200 * DAY);
    expect((await opened(desk)).seen).toMatchObject({ pregnant: true });
    await save(desk, { pregnant: false });
    // The phone has not heard, and saves something else.
    later(HOUR);
    await save(phone, { cardiacFlag: true });
    expect((await end()).says).toMatchObject({ pregnant: false, cardiacFlag: true });
    await save(phone, { cardiacFlag: false });
    const { says, hasTarget, plan } = await end();
    expect(says).toMatchObject({ pregnant: false, cardiacFlag: false });
    expect(hasTarget).toBe(true);
    expect(plan!.targets!.dailyCalories).toBeGreaterThan(1000);
  });

  it("outlives the plan it was given for, ended on the laptop before it heard", async () => {
    await both(person, planOf());
    later(HOUR);
    await save(phone, { pregnant: true });
    phone.sync();
    later(HOUR);
    await as(desk, async (r) => {
      await keepSafetyAnswers();
      await r.clearPlan();
    });
    const { plan, says, hasTarget } = await end();
    expect(plan).toBeNull();
    expect(says!.pregnant).toBe(true);
    expect(hasTarget).toBe(false);
  });

  it("at the same moment as a no, is the one that calls for care", async () => {
    await both({ ...person, safety: answers({ cardiacFlag: true, answeredAt: "2026-11-20T00:00:00.000Z" }) }, null);
    const now = Date.now();
    for (const [d, change] of [[phone, { pregnant: true, cardiacFlag: true }], [desk, { cardiacFlag: false }]] as const) {
      const open = await opened(d);
      vi.setSystemTime(now + HOUR);
      const safety = { ...answers(), ...open.seen, ...change };
      await as(d, (r) => r.saveProfile({ ...open.profile!, safety: { ...safety, answeredAt: new Date(now).toISOString(), times: { cardiacFlag: new Date(now).toISOString() } } }));
      d.sync();
    }
    expect((await end()).says!.cardiacFlag).toBe(true);
  });
});

describe("version 1.46.1 on the other device", () => {
  /** What it does with a save: no notes, and no word of when each was answered. */
  const oldApp = (d: Device, change: (doc: { plan: Plan; profile: Profile }) => void) => {
    const doc = JSON.parse(d.files.get("store.json")!);
    delete doc.sync;
    change(doc);
    doc.updatedAt = new Date().toISOString();
    const text = JSON.stringify(doc);
    d.storage.set("conjure-fitness:store:v2", text);
    return d.on(() => (window as unknown as { __vfs: { write(p: string, t: string): Promise<void> } }).__vfs.write("store.json", text));
  };

  it("does not take a yes back with the boxes it always opens empty, and its own yes counts", async () => {
    await both(person, planOf());
    await save(phone, { pregnant: true }, { age: 33 });
    await settle();
    later(DAY);
    // An edit keeps the answers as they are; a new plan has only ticks.
    await oldApp(desk, (doc) => (doc.plan.endDate = "2027-02-02"));
    desk.sync();
    expect((await end()).says).toMatchObject({ pregnant: true });
    later(DAY);
    await oldApp(desk, (doc) => (doc.plan = planOf({ id: "old", createdAt: new Date().toISOString(), safety: answers({ cardiacFlag: true }) })));
    desk.sync();
    const { says, hasTarget, profile } = await end();
    expect(says).toMatchObject({ pregnant: true, cardiacFlag: true });
    expect(hasTarget).toBe(false);
    expect(profile!.age).toBe(33);
    // And each can be taken back.
    await save(phone, { pregnant: false, cardiacFlag: false });
    expect((await end()).says).toMatchObject({ pregnant: false, cardiacFlag: false });
  });
});

describe("the age and body numbers given on the phone", () => {
  const older = { ...person, age: 71, safety: answers({ ageBand: "60_plus", answeredAt: "2026-11-20T00:00:00.000Z", ageGiven: true }) };

  it.each([["heard before it saves", true], ["not heard", false]])(
    "stay when Edit plan was open on the laptop and only the end date changes, %s",
    async (_how, heard) => {
      await both(older, planOf({ safety: older.safety }));
      const open = await opened(desk);
      later(HOUR);
      await save(phone, { ageBand: "under_18" }, { age: 17, heightCm: 160 });
      phone.sync();
      later(MIN);
      if (heard) desk.sync();
      await save(desk, {}, { weighedKg: 90 }, open);
      const now = await end();
      expect(now.profile).toMatchObject({ age: 17, heightCm: 160, weightKg: 70 });
      expect(now.says!.ageBand).toBe("under_18");
      expect(now.hasTarget).toBe(false);
      // Nor does the next edit bring it back.
      expect(givenStats(now.plan, now.profile).age).toBe(17);
    },
  );

  it("are kept beside others given on the laptop", async () => {
    await both(older, planOf({ safety: older.safety }));
    later(HOUR);
    await save(phone, {}, { heightCm: 160 });
    phone.sync();
    later(HOUR);
    await save(desk, {}, { weightKg: 66 });
    expect((await end()).profile).toMatchObject({ age: 71, heightCm: 160, weightKg: 66 });
  });

  it("count when a plan is worked out on the laptop, where App still has the old ones", async () => {
    await both(person, planOf());
    const open = await opened(desk);
    later(HOUR);
    await save(phone, {}, { heightCm: 190, sex: "male" });
    phone.sync();
    desk.sync();
    const [phones, laptops] = [(await state(phone)).plan!, (await save(desk, {}, {}, open)).plan];
    expect(laptops.targets).toEqual(phones.targets);
  });
});

describe("a plan whose review showed a calorie target", () => {
  it("says why it has none, when an answer on the other device rules it out", async () => {
    await both(person, planOf());
    const open = await opened(desk);
    later(HOUR);
    await save(phone, { pregnant: true });
    expect(standingFailure()).toBeNull();
    phone.sync();
    desk.sync();
    const { plan } = await save(desk, {}, {}, open);
    expect(plan.targets).toEqual({ dailyCalories: null });
    expect(standingFailure()).toMatch(/no calorie target.*another device/);
  });
});
