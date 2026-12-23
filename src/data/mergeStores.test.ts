import { describe, expect, it } from "vitest";
import type { Profile } from "../types";
import { DEFAULT_PROFILE } from "../types";
import type { StoreShape } from "./mockRepository";
import {
  LISTS,
  changeTime,
  clearRows,
  draftOf,
  forgetOldDeletions,
  isEmptyStore,
  mergeStores,
  noteChanges,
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
const ids = (s: StoreShape) => s.water.map((w) => w.id).sort();

describe("mergeStores", () => {
  it("gives the same answer from either side, and nothing new the second time", () => {
    // A thousand random histories of three devices that exchange at random.
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    for (let round = 0; round < 1000; round++) {
      const devices: StoreShape[] = [EMPTY, EMPTY, EMPTY].map(withNotes);
      let now = T0;
      for (let step = 0; step < 14; step++) {
        now += rnd(20 * MIN);
        const d = rnd(3);
        const clock = now + [0, 4 * MIN, -3 * MIN][d]!;
        const id = `w${rnd(4)}`;
        const date = iso(T0 - rnd(3) * DAY).slice(0, 10);
        const act = rnd(9);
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
                  if (act === 6) s.dayLogs[date] = { ...(s.dayLogs[date] ?? { date, goalsCompleted: [] }), [rnd(2) ? "weightKg" : "excludedWearableKeys"]: rnd(2) ? [`${rnd(9)}`] : rnd(90) } as never;
                  if (act === 7) rnd(3) ? (s.profile = { ...DEFAULT_PROFILE, heightCm: 150 + rnd(9) }) : clearRows(s, clock, "water");
                });
      }
      const [a, b, c] = devices as [StoreShape, StoreShape, StoreShape];
      const ab = mergeStores(a, b);
      expect(mergeStores(b, a)).toEqual(ab);
      expect(sameStore(mergeStores(ab, a), ab)).toBe(true);
      expect(sameStore(mergeStores(b, ab), ab)).toBe(true);
      // Two that have both heard of each other hold the same, whatever the way.
      const viaC = mergeStores(mergeStores(ab, c), mergeStores(c, b));
      expect(sameStore(mergeStores(viaC, ab), viaC)).toBe(true);
    }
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
