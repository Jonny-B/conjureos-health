import { describe, expect, it } from "vitest";
import type { DailyCheckoff, Plan, Profile } from "../types";
import { DEFAULT_PROFILE, SAFETY_OUTLIVES_PLAN } from "../types";
import type { StoreShape } from "./mockRepository";
import {
  type Answers,
  LISTS,
  answersOn,
  changeAnswers,
  changeTime,
  clearOne,
  clearRows,
  draftOf,
  forgetOldDeletions,
  isEmptyStore,
  mergeStores,
  noteChanges,
  removalsOf,
  sameStore,
  withNotes,
} from "./mergeStores";

const T0 = Date.parse("2026-12-01T12:00:00.000Z");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

const EMPTY: StoreShape = {
  v: 3, profile: null, goals: null, diary: [], weights: [], plan: null,
  dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [],
};
/** One change, made and dated the way the repository does it. */
function change(store: StoreShape, now: number, fn: (s: StoreShape) => void): StoreShape {
  const draft = draftOf(store);
  fn(draft);
  noteChanges(store, draft, changeTime(store, now));
  return draft;
}
const drink = (id: string, at: number, ml = 250) => ({ id, date: iso(at).slice(0, 10), loggedAt: iso(at), ml });
/** A plan with two workouts, `done` by id. */
const plan = (id: string, done: Record<string, number> = {}, over: object = {}): Plan =>
  ({
    id, goals: [], createdAt: iso(T0 - 40 * DAY), ...over,
    program: {
      currentGroup: 1,
      workouts: ["a", "b"].map((w) => ({ id: w, ...(done[w] ? { completedAt: iso(done[w]!) } : {}) })),
      benchmarks: [{ id: "m", baseline: null, history: [] as object[] }],
      ...(over as { program?: object }).program,
    },
  }) as unknown as Plan;
const doneIn = (s: StoreShape) =>
  ((s.plan as unknown as { program?: { workouts: { id: string; completedAt?: string }[] } } | null)?.program?.workouts ?? []).filter((w) => w.completedAt).map((w) => w.id);
/** Both ways round, and once more: the same each time. */
function merged(a: StoreShape, b: StoreShape): StoreShape {
  const ab = mergeStores(a, b);
  expect(mergeStores(b, a)).toEqual(ab);
  for (const s of [a, b, ab]) expect(sameStore(mergeStores(ab, s), ab)).toBe(true);
  return ab;
}
const ids = (s: StoreShape) => s.water.map((w) => w.id).sort();

describe("mergeStores", () => {
  it("gives the same answer from either side, and nothing new the second time", () => {
    // A thousand random histories of three devices that exchange at random.
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    let clock = 0;
    // Answered on a screen that showed them or did not, or before each had a time.
    const say = (from: Profile | Plan): Answers => {
      const was = (from as { safety?: Answers }).safety;
      const edited = { ageBand: ["under_18", "18_39", "40_59", "60_plus"][rnd(4)]!, pregnant: !!rnd(2), injuries: ["x", "y", "z"].filter(() => rnd(2)), ...(rnd(2) ? { ageGiven: true as const } : {}) };
      if (rnd(3)) return changeAnswers(was, rnd(2) ? (was ?? null) : null, edited, clock, rnd(2) ? ["ageBand"] : []);
      return { ...edited, ...(rnd(3) ? { answeredAt: iso(clock) } : {}) };
    };
    const answers = (from: Plan) =>
      rnd(2)
        ? { safety: say(from), ...(rnd(2) ? { safetyAsked: true } : { safetyOpen: { injuries: [`${rnd(3)}`] } }), ...(rnd(3) ? { safetyAskedAt: iso(clock) } : {}) }
        : {};
    for (let round = 0; round < 1000; round++) {
      const devices: StoreShape[] = [EMPTY, EMPTY, EMPTY].map(withNotes);
      let now = T0;
      for (let step = 0; step < 14; step++) {
        now += rnd(20 * MIN);
        const d = rnd(3);
        clock = now + [0, 4 * MIN, -3 * MIN][d]!;
        const id = `w${rnd(4)}`;
        const date = iso(T0 - rnd(3) * DAY).slice(0, 10);
        const act = rnd(13);
        const store = devices[d]!;
        devices[d] =
          act < 3
            ? mergeStores(store, devices[rnd(3)]!)
            : act === 8
              ? // An app from before the merge saved it: the notes are gone.
                { ...store, sync: undefined, updatedAt: iso(clock) }
              : change(store, clock, (s) => {
                  if (act === 3) s.water.push(drink(`n${round}-${step}`, clock));
                  if (act === 4) s.water = [...s.water.filter((w) => w.id !== id), drink(id, T0 - rnd(5) * DAY, rnd(900))];
                  if (act === 5) s.water = s.water.filter((w) => w.id !== id);
                  if (act === 6) s.dayLogs[date] = { ...(s.dayLogs[date] ?? { date, goalsCompleted: [] }), ...(rnd(2) ? { weightKg: rnd(90) } : { excludedWearableKeys: [`${rnd(9)}`] }) } as never;
                  if (act === 7) rnd(3) ? (s.profile = { ...DEFAULT_PROFILE, heightCm: 150 + rnd(9) }) : clearRows(s, clock, rnd(2) ? "water" : "dayLogs");
                  if (act === 9) s.profile = rnd(5) ? { ...(s.profile ?? { ...DEFAULT_PROFILE, placeholderStats: true as const }), units: rnd(2) ? "metric" : "imperial" } : null;
                  if (act === 9 && s.profile && rnd(2)) s.profile = { ...s.profile, ...(rnd(2) ? { age: 15 + rnd(50), safety: say(s.profile), ...(rnd(2) ? { given: ["sex"] } : {}) } : { weightKg: 60 + rnd(9) }) } as Profile;
                  if (act === 10) rnd(4) ? (s.plan = plan(`p${rnd(3)}`, {}, { createdAt: iso(clock) })) : clearOne(s, clock, "plan");
                  if (act === 11 && s.plan) s.plan = plan(s.plan.id, { [rnd(2) ? "a" : "b"]: rnd(3) && clock }, { createdAt: s.plan.createdAt, goalText: `${rnd(3)}`, ...answers(s.plan) });
                  if (act === 12) s.dayLogs[date] = { date, goalsCompleted: ["x", "y"].filter(() => rnd(2)), wearableKcalOverrides: rnd(2) ? { [`k${rnd(2)}`]: rnd(9) } : undefined };
                });
      }
      const [a, b, c] = devices as [StoreShape, StoreShape, StoreShape];
      const ab = mergeStores(a, b);
      expect(mergeStores(b, a)).toEqual(ab);
      expect(sameStore(mergeStores(ab, a), ab)).toBe(true);
      expect(sameStore(mergeStores(b, ab), ab)).toBe(true);
      // Two that have both heard of each other hold the same, whatever the way.
      const viaC = mergeStores(mergeStores(ab, c), mergeStores(c, b));
      for (const s of [a, b, c, ab]) expect(sameStore(mergeStores(viaC, s), viaC)).toBe(true);
    }
  });

  it("a day logged after a clear stays, whatever a copy from before the clear says of it", () => {
    const date = iso(T0).slice(0, 10);
    const ticked = (goal: string) => ({ date, goalsCompleted: [goal] });
    const before = change(EMPTY, T0, (s) => (s.dayLogs[date] = ticked("a")));
    const cleared = change(before, T0 + 10 * MIN, (s) => clearRows(s, T0 + 10 * MIN, "dayLogs"));
    // Ticked in an app from before the merge, which dates nothing.
    const after: StoreShape = { ...EMPTY, dayLogs: { [date]: ticked("b") }, updatedAt: iso(T0 + 20 * MIN) };
    const all = merged(cleared, after);
    expect(all.dayLogs[date]!.goalsCompleted).toEqual(["b"]);
    // Taken in again and again, or the file is written for ever.
    expect(sameStore(mergeStores(all, before), all)).toBe(true);
  });

  it("two changes of the same moment are told apart the same way from either side", () => {
    const at = (heightCm: number, ml: number, day: object): StoreShape =>
      change(EMPTY, T0, (s) => {
        s.profile = { ...DEFAULT_PROFILE, heightCm };
        s.water = [drink("a", T0 - DAY, ml)];
        s.dayLogs = { "2026-11-30": { date: "2026-11-30", goalsCompleted: [], ...day } };
      });
    const a = at(180, 250, { weightKg: 80, excludedWearableKeys: ["run"] });
    const b = at(170, 300, { weightKg: 79 });
    const ab = mergeStores(a, b);
    expect(mergeStores(b, a)).toEqual(ab);
    for (const s of [a, b]) expect(sameStore(mergeStores(s, ab), ab)).toBe(true);
    expect(ab.dayLogs["2026-11-30"]).toMatchObject({ excludedWearableKeys: ["run"] });
  });

  it("a workout ticked in the old plan replaces neither the new plan nor brings back an ended one", () => {
    const old = change(EMPTY, T0, (s) => (s.plan = plan("old")));
    for (const next of [plan("new", {}, { createdAt: iso(T0 + MIN) }), null]) {
      const laptop = change(old, T0 + MIN, (s) => (s.plan = next));
      const phone = change(old, T0 + 30 * MIN, (s) => (s.plan = plan("old", { a: T0 + 30 * MIN })));
      expect(merged(laptop, phone).plan?.id).toBe(next?.id);
      // As the first version of these notes left it, and one from before them.
      const first = (s: StoreShape): StoreShape => ({ ...s, sync: { ...s.sync!, planSet: undefined, ticks: undefined } });
      expect(merged(first(laptop), first(phone)).plan?.id).toBe(next?.id);
      expect(merged(laptop, { ...phone, sync: undefined, updatedAt: iso(T0 + DAY) }).plan?.id).toBe(next?.id);
    }
    // A plan started after another was ended is the later one, whatever the clocks say.
    const ended = change(old, T0 + 9 * MIN, (s) => (s.plan = null));
    const again = change(ended, T0, (s) => (s.plan = plan("new", {}, { createdAt: iso(T0) })));
    expect(merged(ended, again).plan?.id).toBe("new");
  });

  it("workouts ticked in one plan on two devices are both ticked, and what else changed later stands", () => {
    const both = change(EMPTY, T0, (s) => (s.plan = plan("p", { b: T0 })));
    const phone = change(both, T0 + MIN, (s) => (s.plan = plan("p", { a: T0 + MIN, b: T0 })));
    const laptop = change(both, T0 + 2 * MIN, (s) => (s.plan = plan("p", {}, { goalText: "gently" })));
    const all = merged(phone, laptop);
    expect(doneIn(all)).toEqual(["a"]); // and b, unticked since, is not
    expect(all.plan?.goalText).toBe("gently");
    // One from before these notes knows of no untick: a tick is kept.
    const before = (s: StoreShape, at: number): StoreShape => ({ ...s, sync: undefined, updatedAt: iso(at) });
    expect(doneIn(merged(before(phone, T0 + MIN), before(laptop, T0 + 2 * MIN)))).toEqual(["a", "b"]);
  });

  it("a test measured on each of two devices is in the plan's history from both", () => {
    const measured = (value: number, at: number) => (s: StoreShape) =>
      void (s.plan = plan("p", {}, { program: { benchmarks: [{ id: "m", baseline: value, measuredAt: iso(at), history: [{ value, at: iso(at), sessionId: `s${value}` }] }] } }));
    const both = change(EMPTY, T0, (s) => (s.plan = plan("p")));
    const all = merged(change(both, T0 + MIN, measured(10, T0 + MIN)), change(both, T0 + 2 * MIN, measured(12, T0 + 2 * MIN)));
    const m = (all.plan as unknown as { program: { benchmarks: { history: { value: number }[] }[] } }).program.benchmarks[0]!;
    expect(m.history.map((h) => h.value)).toEqual([10, 12]);
  });

  describe("the safety answers on a plan", () => {
    const no = { ageBand: "18_39", pregnant: false, cardiacFlag: false, injuries: [] as string[] };
    /** The times of answers given at this moment. */
    const at = (ms: number, ...questions: string[]) => ({ answeredAt: iso(ms), times: Object.fromEntries(questions.map((q) => [q, iso(ms)])) });
    const answer = (s: StoreShape, at: number, over: object, asked: object = { safetyAsked: true }) =>
      change(s, at, (d) => (d.plan = { ...d.plan, safety: { ...no, ...over }, ...asked } as unknown as Plan));
    const edit = (s: StoreShape, at: number, over: object) => change(s, at, (d) => (d.plan = { ...d.plan, ...over } as Plan));
    const [nine, fivePast] = [T0, T0 + 5 * MIN];
    const both = change(EMPTY, T0 - DAY, (s) => (s.plan = plan("p", {}, { safety: no })));

    it("stay when the other device, which had not seen them, saves the plan five minutes later", () => {
      const told = { pregnant: true, answeredAt: iso(nine) };
      const phone = answer(both, nine, told);
      const computer = edit(both, fivePast, { goalText: "calibrated" });
      expect(merged(phone, computer).plan).toMatchObject({ goalText: "calibrated", safety: told, safetyAsked: true });
      // And the other way round: answered at five past, saved at nine.
      const saved = edit(both, nine, { goalText: "calibrated" });
      const since = answer(both, fivePast, { ...told, answeredAt: iso(fivePast) });
      expect(merged(since, saved).plan).toMatchObject({ safety: { pregnant: true }, safetyAsked: true });
    });

    it("are the last ones given, a no after a yes too, with what is still to be asked", () => {
      const yes = answer(both, nine, { injuries: ["knee"], pregnant: true, answeredAt: iso(nine) }, { safetyOpen: { injuries: ["back"] }, safetyAskedAt: iso(nine) });
      const later = answer(yes, fivePast, at(fivePast, "pregnant", "injury:knee"), { safetyAsked: true, safetyOpen: undefined, safetyAskedAt: iso(fivePast) });
      const all = merged(later, edit(yes, fivePast + MIN, { goalText: "longer" }));
      expect(all.plan).toMatchObject({ goalText: "longer", safety: { pregnant: false, injuries: [] }, safetyAsked: true });
      expect(all.plan).not.toHaveProperty("safetyOpen");
      const open = merged(yes, edit(both, fivePast, { goalText: "longer" })).plan;
      expect(open).toMatchObject({ safety: { pregnant: true, injuries: ["knee"] }, safetyOpen: { injuries: ["back"] } });
      expect(open).not.toHaveProperty("safetyAsked");
    });

    it("are not taken back by a question that came up later, and both are kept", () => {
      const phone = answer(both, nine, { pregnant: true, answeredAt: iso(nine) }, { safetyAsked: true, safetyAskedAt: iso(nine) });
      const open = { injuries: ["knee"], told: true };
      const computer = answer(both, fivePast, {}, { safetyOpen: open, safetyAskedAt: iso(fivePast) });
      const all = merged(phone, computer).plan;
      expect(all).toMatchObject({ safety: { pregnant: true }, safetyOpen: open });
      expect(all).not.toHaveProperty("safetyAsked");
      // With no times, what is still open is asked.
      expect(merged(answer(both, fivePast, {}), answer(both, nine, {}, { safetyOpen: open })).plan).toMatchObject({ safetyOpen: open });
    });

    it("without a time, all that is to be careful about is kept: a no may be a box nobody ticked", () => {
      const undated = answer(both, fivePast, { cardiacFlag: true, injuries: ["knee", "back"] }, {});
      expect(merged(answer(both, nine, { pregnant: true, answeredAt: iso(nine) }), undated).plan).toMatchObject({
        safety: { pregnant: true, cardiacFlag: true, injuries: ["back", "knee"] },
      });
      // A no that was given stands over it.
      const given = answer(undated, nine, at(nine, "cardiacFlag", "injury:back"));
      expect(merged(given, undated).plan).toMatchObject({ safety: { cardiacFlag: false, injuries: ["knee"] } });
      const other = answer(both, nine, { pregnant: true, injuries: ["wrist", "back"] }, {});
      expect(merged(other, undated).plan).toMatchObject({
        safety: { pregnant: true, cardiacFlag: true, injuries: ["back", "knee", "wrist"] },
      });
    });
  });

  it("each fact of a day is as it was last changed, also when the other device changed another later", () => {
    const date = iso(T0).slice(0, 10);
    const day = (s: StoreShape, at: number, over: Partial<DailyCheckoff>) =>
      change(s, at, (d) => (d.dayLogs[date] = { ...(d.dayLogs[date] ?? { date, goalsCompleted: [] }), ...over }));
    const both = day(EMPTY, T0, { goalsCompleted: ["walk"], wearableKcalOverrides: { walk: 100 }, excludedWearableKeys: ["ride"] });
    const phone = day(both, T0 + MIN, { wearableKcalOverrides: { walk: 100, run: 300 }, excludedWearableKeys: [], goalsCompleted: ["walk", "eat"] });
    const laptop = day(both, T0 + 2 * MIN, { excludedWearableKeys: ["ride", "swim"], goalsCompleted: [], weightKg: 80 });
    const last = { date, goalsCompleted: ["eat"], wearableKcalOverrides: { run: 300, walk: 100 }, excludedWearableKeys: ["swim"], weightKg: 80 };
    expect(merged(phone, laptop).dayLogs[date]).toEqual(last);
    // A clear takes them all, and only what was made after it stays.
    const cleared = change(both, T0 + 90 * MIN, (s) => clearRows(s, T0 + 90 * MIN, "dayLogs"));
    expect(merged(cleared, laptop).dayLogs).toEqual({});
    const after = day(laptop, T0 + 91 * MIN, { goalsCompleted: ["sleep"] });
    expect(merged(cleared, after).dayLogs[date]).toEqual({ date, goalsCompleted: ["sleep"] });
  });

  it("a choice of units stands by itself, and never brings body numbers with it", () => {
    const mine: Profile = { ...DEFAULT_PROFILE, sex: "male", age: 52, heightCm: 183, weightKg: 91 };
    const account = change(EMPTY, T0, (s) => (s.profile = mine));
    for (const mark of [{ placeholderStats: true as const }, {}]) {
      // A new device, asked before the account's file is there.
      const fresh = change(EMPTY, T0 + DAY, (s) => (s.profile = { ...DEFAULT_PROFILE, ...mark, units: "imperial" }));
      expect(merged(account, fresh).profile).toEqual({ ...mine, units: "imperial" });
      // As the first version of these notes dated it: the whole profile at once.
      const first = { ...fresh, sync: { ...fresh.sync!, changed: { profile: iso(T0 + DAY) } } };
      expect(merged(account, first).profile).toEqual({ ...mine, units: "imperial" });
      // Nor when the account's was saved by an app without notes.
      expect(merged({ ...account, sync: undefined, updatedAt: iso(T0) }, fresh).profile).toEqual({ ...mine, units: "imperial" });
    }
    const other = change(account, T0 + DAY, (s) => (s.profile = { ...mine, units: "imperial" }));
    const heavier = change(account, T0 + 2 * DAY, (s) => (s.profile = { ...mine, weightKg: 93 }));
    expect(merged(other, heavier).profile).toEqual({ ...mine, weightKg: 93, units: "imperial" });
    // One that only says metric because it is new does not undo a choice.
    const plain = change(EMPTY, T0 + 3 * DAY, (s) => (s.profile = { ...DEFAULT_PROFILE, placeholderStats: true }));
    expect(merged(other, plain).profile?.units).toBe("imperial");
  });

  it("keeps what was given on a profile without body numbers, unless the real one says it", () => {
    const mine: Profile = { ...DEFAULT_PROFILE, sex: "male", age: 52, heightCm: 183, weightKg: 91 };
    const blank = { ...DEFAULT_PROFILE, placeholderStats: true as const };
    const account = change(EMPTY, T0, (s) => (s.profile = mine));
    const fresh = change(EMPTY, T0 + MIN, (s) => (s.profile = { ...blank, age: 45, goalWeightKg: 80, setup: { completedSteps: ["goal"] } } as Profile));
    expect(merged(account, fresh).profile).toEqual({ ...mine, goalWeightKg: 80, setup: { completedSteps: ["goal"] } });
    expect(merged(change(account, T0 + DAY, (s) => (s.profile = { ...mine, goalWeightKg: 85 })), fresh).profile?.goalWeightKg).toBe(85);
    // One that was emptied stays so until it is given again, on any profile.
    const none = change(change(EMPTY, T0, (s) => (s.profile = { ...mine, goalWeightKg: 90 })), T0 + DAY, (s) => (s.profile = mine));
    expect(merged(none, fresh).profile?.goalWeightKg).toBeUndefined();
    expect(merged(none, change(fresh, T0 + 2 * DAY, (s) => (s.profile = { ...s.profile!, goalWeightKg: 81 }))).profile).toMatchObject({ goalWeightKg: 81, weightKg: 91 });
    // Numbers that were given and happen to be the ones an app starts with.
    const average = { ...DEFAULT_PROFILE, placeholderStats: false } as unknown as Profile;
    expect(merged(account, change(EMPTY, T0 + MIN, (s) => (s.profile = average))).profile).toEqual(average);
    // Two without: the later one, with what only the other was told.
    const other = change(EMPTY, T0 + 2 * MIN, (s) => (s.profile = { ...blank, goalWeightKg: 70 }));
    expect(merged(fresh, other).profile).toEqual({ ...blank, age: 45, goalWeightKg: 70, setup: { completedSteps: ["goal"] } });
  });

  it("the safety answers, age and sex are the last ones given, whatever else changed since", () => {
    type Answered = Omit<Profile, "safety"> & { safety?: { pregnant: boolean; answeredAt: string; ageGiven?: true } };
    const told = (at: number, over: object = {}) => ({ ageBand: "18_39", ageGiven: true as const, answeredAt: iso(at), pregnant: true, times: { ageBand: iso(at), pregnant: iso(at) }, ...over });
    const mine = { ...DEFAULT_PROFILE, age: 52, sex: "male", heightCm: 183, weightKg: 91 } as Answered;
    const blank = { ...DEFAULT_PROFILE, placeholderStats: true } as Answered;
    const save = (s: StoreShape, at: number, profile: Answered) => change(s, at, (d) => (d.profile = profile as Profile));
    const both = save(EMPTY, T0, mine);
    // Answered here; there, without having heard, only the units and a weight.
    const asked = save(both, T0 + MIN, { ...mine, age: 33, sex: "female", safety: told(T0 + MIN) });
    const heavier = save(both, T0 + DAY, { ...mine, weightKg: 93, units: "imperial" });
    expect(merged(asked, heavier).profile).toEqual({ ...mine, weightKg: 93, units: "imperial", age: 33, sex: "female", safety: told(T0 + MIN) });
    // Later answers there, though the profile here changed last. The sex is as it was given last.
    const again = save(heavier, T0 + DAY, { ...mine, age: 34, safety: told(T0 + DAY, { pregnant: false }) });
    const since = save(asked, T0 + 2 * DAY, { ...(asked.profile as Answered), weightKg: 88 });
    expect(merged(since, again).profile).toMatchObject({ weightKg: 88, age: 34, sex: "female", safety: { pregnant: false } });
    // Given on a new device, before the account's file: with the units chosen
    // there, and the body numbers of the account. The sex was not asked.
    const fresh = save(save(EMPTY, T0 + DAY, { ...blank, units: "imperial" }), T0 + DAY + 1, { ...blank, units: "imperial", age: 41, safety: told(T0 + DAY + 1) });
    const all = { ...mine, units: "imperial", age: 41, safety: told(T0 + DAY + 1) };
    expect(merged(fresh, both).profile).toEqual(all);
    expect(merged(fresh, asked).profile).toEqual({ ...all, sex: "female" });
    // Older ones there do not come back over later ones on the account.
    expect(merged(fresh, save(both, T0 + 2 * DAY, { ...mine, safety: told(T0 + 2 * DAY, { pregnant: false }) })).profile).toMatchObject({ age: 52, units: "imperial", safety: { pregnant: false } });
    // A new device that only chose units takes nothing away.
    expect(merged(asked, save(EMPTY, T0 + DAY, { ...blank, units: "imperial" })).profile).toEqual({ ...asked.profile, units: "imperial" });
    // An age that was given stands, though it is the one a new profile starts with.
    const usual = save(EMPTY, T0 + DAY, { ...blank, age: DEFAULT_PROFILE.age, safety: told(T0 + DAY) });
    const older = save(EMPTY, T0, { ...blank, age: 24, safety: told(T0) });
    expect(merged(usual, older).profile).toEqual(usual.profile);
    // Nor do they outlive a profile that was deleted.
    expect(merged(asked, change(both, T0 + DAY, (s) => (s.profile = null))).profile).toBeNull();
  });

  it.runIf(SAFETY_OUTLIVES_PLAN)("the safety answers on a plan that an older version ended are kept with the profile", () => {
    const answers = { pregnant: true, ageBand: "18_39" };
    const both = change(EMPTY, T0, (s) => {
      s.plan = plan("p", {}, { safety: answers });
      s.profile = { ...DEFAULT_PROFILE, weightKg: 91 };
    });
    const ended = change(both, T0 + MIN, (s) => (s.plan = null));
    const kept = { ...answers, answeredAt: both.plan!.createdAt };
    expect(merged(both, ended)).toMatchObject({ plan: null, profile: { weightKg: 91, safety: kept } });
    expect(merged(both, { ...ended, sync: { ...ended.sync!, changed: { ...ended.sync!.changed, profile: iso(T0 + DAY) } } }).profile).toMatchObject({ safety: kept });
    // Not over later ones, and not when everything was deleted.
    const later = change(both, T0 + MIN, (s) => {
      s.plan = null;
      s.profile = { ...s.profile!, safety: { ...answers, pregnant: false, answeredAt: iso(T0), times: { pregnant: iso(T0) } } } as unknown as Profile;
    });
    expect(merged(both, later).profile).toMatchObject({ safety: { pregnant: false } });
    const gone = change(ended, T0 + DAY, (s) => (s.profile = null));
    const units = change(gone, T0 + 2 * DAY, (s) => (s.profile = { ...DEFAULT_PROFILE, units: "imperial" }));
    for (const s of [gone, units]) expect((merged(both, s).profile as { safety?: object } | null)?.safety).toBeUndefined();
  });

  it.runIf(!SAFETY_OUTLIVES_PLAN)("an answer given for a plan after it was ended elsewhere waits for the next one", () => {
    const say = (s: StoreShape, at: number, over: Answers) => change(s, at, (d) => (d.plan = { ...d.plan, safety: changeAnswers(answersOn(d.plan as { safety?: Answers }), null, over, at) } as unknown as Plan));
    const both = say(change(EMPTY, T0, (s) => (s.plan = plan("p"))), T0, { pregnant: true });
    // As the app ends one.
    const end = (s: StoreShape, at: number) => change(s, at, (d) => clearOne(d, at, "plan"));
    const ended = end(both, T0 + DAY);
    const phone = say(both, T0 + 2 * DAY, { cardiacFlag: true });
    const between = merged(ended, phone);
    expect(between).toMatchObject({ plan: null, sync: { answers: { cardiacFlag: true } } });
    expect(between.sync!.answers).not.toHaveProperty("pregnant");
    const next = (s: StoreShape) => change(s, T0 + 3 * DAY, (d) => (d.plan = plan("q", {}, { safety: { pregnant: false, cardiacFlag: false, times: {} } })));
    for (const s of [next(between), merged(between, next(ended)), merged(phone, next(ended))]) {
      expect(s).toMatchObject({ plan: { id: "q", safety: { pregnant: false, cardiacFlag: true } } });
      expect(s.sync).not.toHaveProperty("answers");
    }
    // Deleted with a plan that is ended after it.
    expect(merged(end(next(between), T0 + 4 * DAY), between).sync).not.toHaveProperty("answers");
  });

  it("an answer given after everything was deleted by a clock an hour ahead is not from before that", () => {
    const wiped = change(change(EMPTY, T0, (s) => (s.plan = plan("p"))), T0 + 60 * MIN, (s) => {
      for (const kind of ["plan", "profile"] as const) clearOne(s, T0 + 60 * MIN, kind);
    });
    const at = T0 + 10 * MIN;
    const phone = change(wiped, at, (s) => (s.plan = plan("q", {}, { createdAt: iso(at), safety: changeAnswers<Answers>(undefined, null, { pregnant: true }, at) })));
    // A plan was built there before it heard.
    const all = merged(phone, change(wiped, T0 + 2 * 60 * MIN, (s) => (s.plan = plan("r"))));
    expect(all.plan!.id).toBe("r");
    expect(JSON.stringify([all.plan, all.profile])).toContain('"pregnant":true');
  });

  it("a profile that was cleared stays cleared, also over a new device's units, until one is given again", () => {
    const account = change(EMPTY, T0, (s) => (s.profile = { ...DEFAULT_PROFILE, weightKg: 91 }));
    const cleared = change(account, T0 + 2 * DAY, (s) => (s.profile = null));
    const fresh = change(EMPTY, T0 + DAY, (s) => (s.profile = { ...DEFAULT_PROFILE, placeholderStats: true, units: "imperial" }));
    for (const other of [account, fresh, mergeStores(account, fresh)]) expect(merged(cleared, other).profile).toBeNull();
    const again = change(cleared, T0 + 3 * DAY, (s) => (s.profile = { ...DEFAULT_PROFILE, placeholderStats: true, units: "imperial" }));
    expect(merged(again, account).profile).toMatchObject({ weightKg: 70, units: "imperial" });
  });

  it("an entry edited elsewhere just before a clear goes with it; one made just after it stays", () => {
    const both = change(EMPTY, T0, (s) => void s.water.push(drink("a", T0)));
    const cleared = change(both, T0 + DAY, (s) => clearRows(s, T0 + DAY, "water"));
    const edited = change(both, T0 + DAY - MIN, (s) => (s.water[0] = { ...s.water[0]!, ml: 9 }));
    expect(ids(merged(cleared, edited))).toEqual([]);
    const after = change(both, T0 + DAY + MIN, (s) => (s.water[0] = { ...s.water[0]!, ml: 9 }));
    expect(ids(merged(cleared, after))).toEqual(["a"]);
    // A clock three minutes behind: made after the clear, dated before it.
    const slow = change(both, T0 + DAY - 3 * MIN, (s) => void s.water.push(drink("b", T0 + DAY - 3 * MIN)));
    expect(ids(merged(cleared, slow))).toEqual(["b"]);
  });

  it("removals alone take out what was deleted, cleared or ended, and bring nothing", () => {
    const both = change(EMPTY, T0, (s) => {
      s.water.push(drink("a", T0), drink("b", T0));
      s.diary = [{ id: "d", date: iso(T0).slice(0, 10), loggedAt: iso(T0) }] as never;
      s.plan = plan("p");
      s.profile = { ...DEFAULT_PROFILE, weightKg: 91 };
    });
    const here = change(change(both, T0 + DAY, (s) => {
      clearRows(s, T0 + DAY, "diary");
      s.water = s.water.filter((w) => w.id !== "a");
      s.plan = null;
    }), T0 + DAY + MIN, (s) => void s.water.push(drink("c", T0 + DAY + MIN)));
    const theirs = change(both, T0 + MIN, (s) => void s.water.push(drink("e", T0 + MIN)));
    const left = merged(theirs, removalsOf(here));
    expect([ids(left), left.diary, left.plan, left.profile?.weightKg]).toEqual([["b", "e"], [], null, 91]);
    expect(isEmptyStore(removalsOf(change(EMPTY, T0, (s) => void s.water.push(drink("a", T0)))))).toBe(true);
  });

  it("does not change either copy it was given", () => {
    const a = change(EMPTY, T0, (s) => void s.water.push(drink("a", T0)));
    const b = change(a, T0 + MIN, (s) => clearRows(s, T0 + MIN, "water"));
    const before = JSON.stringify([a, b]);
    mergeStores(a, b);
    expect(JSON.stringify([a, b])).toBe(before);
  });

  it("two copies without a date: the row saved later stands, and an ended plan does not end one in use", () => {
    const old = (updatedAt: string, ml: number): StoreShape => ({ ...EMPTY, updatedAt, water: [drink("a", T0, ml)] });
    const merged = mergeStores(old(iso(T0 + DAY), 500), { ...old(iso(T0), 250), plan: { id: "p" } as never });
    expect(merged.water[0]!.ml).toBe(500);
    expect(merged.plan?.id).toBe("p");
  });

  it("an entry made before a clear goes with it even when only the other copy has it; one made after stays", () => {
    const phone = change(EMPTY, T0, (s) => clearRows(s, T0, "water"));
    const desk = [T0 - DAY, T0 + MIN].reduce((s, at, i) => change(s, at, (d) => void d.water.push(drink(`w${i}`, at))), EMPTY);
    expect(ids(mergeStores(phone, desk))).toEqual(["w1"]);
  });

  it("an entry put back, or back-dated, after a clear stays", () => {
    let s = change(EMPTY, T0, (d) => void d.water.push(drink("a", T0)));
    const kept = mergeStores(s, s);
    s = change(s, T0 + MIN, (d) => clearRows(d, T0 + MIN, "water"));
    s = change(s, T0 + 2 * MIN, (d) => void d.water.push(drink("a", T0), drink("b", T0 - 9 * DAY)));
    expect(ids(mergeStores(s, kept))).toEqual(["a", "b"]);
  });

  it("needs no note for a row that says when it was made, and one for a changed row", () => {
    let s = change(EMPTY, T0, (d) => void d.water.push(drink("a", T0), drink("b", T0)));
    expect(s.sync!.rows).toEqual({});
    s = change(s, T0 + MIN, (d) => (d.water[0] = { ...d.water[0]!, ml: 1 }));
    expect(s.sync!.rows).toEqual({ water: { a: iso(T0 + MIN) } });
    // The clear covers both, so it leaves one note and not two.
    s = change(s, T0 + DAY, (d) => clearRows(d, T0 + DAY, "water"));
    expect(s.sync).toMatchObject({ rows: {}, deleted: {} });
  });

  it("forgets a deletion after a year and not before", () => {
    let s = change(EMPTY, T0, (d) => void d.water.push(drink("a", T0)));
    s = change(s, T0 + MIN, (d) => (d.water = []));
    expect(forgetOldDeletions(s, T0 + 364 * DAY).sync!.deleted.water).toBeDefined();
    expect(forgetOldDeletions(s, T0 + 366 * DAY).sync!.deleted).toEqual({});
  });

  it("an agreement kept on the profile is never brought back by an edit that had not heard of its withdrawal", () => {
    const agreed: Profile = { ...DEFAULT_PROFILE, aiJournalConsent: { acceptedAt: iso(T0), version: 2, includeNotes: false } };
    const both = change(EMPTY, T0, (s) => (s.profile = agreed));
    const withdrawn = change(both, T0 + MIN, (s) => (s.profile = DEFAULT_PROFILE));
    const edited = change(both, T0 + 2 * MIN, (s) => (s.profile = { ...agreed, heightCm: 199 }));
    const merged = mergeStores(withdrawn, edited);
    expect(merged.profile).toMatchObject({ heightCm: 199 });
    expect(merged.profile?.aiJournalConsent).toBeUndefined();
    expect(sameStore(mergeStores(edited, merged), merged)).toBe(true);
    // One given after the other copy last changed stands.
    const again = change(withdrawn, T0 + 3 * MIN, (s) => (s.profile = { ...agreed, aiJournalConsent: { ...agreed.aiJournalConsent!, acceptedAt: iso(T0 + 3 * MIN) } }));
    expect(mergeStores(withdrawn, again).profile?.aiJournalConsent).toBeDefined();
  });

  it("takes a store whose notes are damaged as one without them", () => {
    const s = { ...EMPTY, water: [drink("a", T0)], sync: { changed: null } as never };
    expect(ids(mergeStores(s, EMPTY))).toEqual(["a"]);
  });

  it("knows an empty store from one that was emptied", () => {
    expect(isEmptyStore(EMPTY)).toBe(true);
    for (const kind of LISTS) expect(isEmptyStore(change(EMPTY, T0, (s) => clearRows(s, T0, kind)))).toBe(false);
  });
});
