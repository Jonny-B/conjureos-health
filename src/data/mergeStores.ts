/**
 * Merging two copies of store.json, so that two devices on one account end up
 * with everything either of them holds. Pure: no clock, no storage. The same
 * file in Conjure Health and Conjure Fitness; change both together.
 *
 * Rows (diary, weights, workouts and so on) are joined by id. A row, or a
 * single value (profile, goals, plan), that both copies have takes the later
 * change. When a change was made is kept in `sync`, a field beside the data:
 * an app from before this one does not know it and drops it on its next save,
 * which costs nothing but the dates. What has no date is older than anything
 * that has one.
 *
 * The answer is the same whichever copy it starts from, and merging again with
 * a copy already merged changes nothing. Both matter: devices exchange whole
 * files in any order, and one that answered differently would rewrite the file
 * for ever.
 */

import type { Plan, Profile } from "../types";
import { DEFAULT_PROFILE, SAFETY_OUTLIVES_PLAN } from "../types";
import type { StoreShape } from "./mockRepository";

type SingleKind = "profile" | "goals" | "plan";
const SINGLES: SingleKind[] = ["profile", "goals", "plan"];

export type ListKind =
  | "diary"
  | "weights"
  | "dayLogs"
  | "workoutSessions"
  | "sleep"
  | "water"
  | "symptoms";
export const LISTS: ListKind[] = [
  "diary",
  "weights",
  "dayLogs",
  "workoutSessions",
  "sleep",
  "water",
  "symptoms",
];

type Times = Record<string, string>;

/** When things changed. Every time is an ISO string, compared as text. */
export interface SyncNotes {
  /** When this account's store was first kept by an app that merges. */
  since?: string;
  /** When the last copy without these notes was saved: how new its rows are. */
  before?: string;
  /** Last change of each single value, and of the units on the profile. */
  changed: Partial<Record<SingleKind | "units", string>>;
  /** When this plan took the place of the one before it, or the last one was
   *  ended. Ticking a workout or editing the plan does not move it. */
  planSet?: string;
  /** Last tick or untick of each workout in the plan, by id. */
  ticks?: Times;
  /** Last change of each row, by id. A row that says when it was made and has
   *  not changed since needs none. */
  rows: Partial<Record<ListKind, Times>>;
  /** Rows deleted, by id. Kept a year (see `forgetOldDeletions`). */
  deleted: Partial<Record<ListKind, Times>>;
  /** Nothing of this kind from before this moment is kept. */
  cleared: Partial<Record<ListKind | "profile", string>>;
  /** What on a day changed at another time than its row did, by date and fact
   *  (see `factsOf`). */
  days?: Record<string, Times>;
}

const HOUR = 3_600_000;
/** How far apart two devices' clocks may be before a clear on one takes
 *  something logged on the other just after it. */
const CLOCK_SLACK_MS = 5 * 60_000;
const DELETIONS_KEPT_MS = 365 * 24 * HOUR;
/** Sorts below every date. */
const UNDATED = "0|";

interface Row {
  id?: string;
  date?: string;
  loggedAt?: string;
  completedAt?: string;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const max = (a = "", b = ""): string => (a > b ? a : b);
const text = (v: unknown): string => JSON.stringify(v) ?? "";
/** The date a stamp ends with, dated or not. */
const dateIn = (stamp: string): string => stamp.slice(stamp.lastIndexOf("|") + 1);
const isDated = (stamp: string): boolean => stamp !== "" && !stamp.startsWith(UNDATED);

/** A day has one weigh-in and one check-off, so those go by date. */
function rowsOf(store: StoreShape, kind: ListKind): Map<string, Row> {
  if (kind === "dayLogs") return new Map(Object.entries(store.dayLogs).filter(([, row]) => row));
  const out = new Map<string, Row>();
  for (const row of store[kind] as Row[]) {
    if (row) out.set((kind === "weights" ? row.date : row.id) ?? text(row), row);
  }
  return out;
}

function putRows(store: StoreShape, kind: ListKind, rows: [id: string, row: Row][]): void {
  (store as unknown as Record<ListKind, unknown>)[kind] =
    kind === "dayLogs" ? Object.fromEntries(rows) : rows.map(([, row]) => row);
}

/** Fields of a day's check-off that hold many facts: sets, and numbers by key. */
const SETS = ["goalsCompleted", "excludedWearableKeys"];
const NUMBERS = ["wearableKcalOverrides"];

/** A day's check-off, fact by fact: each goal ticked, each wearable workout left
 *  out, each corrected calorie number, and any other field whole. Two devices
 *  change different ones on the same day. */
function factsOf(row: Row): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [field, v] of Object.entries(row)) {
    if (field === "date" || v === undefined) continue;
    if (SETS.includes(field) && Array.isArray(v)) for (const x of v) out.set(`${field}/${x}`, true);
    else if (NUMBERS.includes(field) && v && typeof v === "object") {
      for (const [k, n] of Object.entries(v)) out.set(`${field}/${k}`, n);
    } else out.set(field, v);
  }
  return out;
}

function dayFrom(date: string, facts: Map<string, unknown>): Row {
  const row: Record<string, unknown> = { date, goalsCompleted: [] };
  for (const [fact, v] of [...facts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const cut = fact.indexOf("/");
    const [field, key] = [cut < 0 ? fact : fact.slice(0, cut), fact.slice(cut + 1)];
    if (SETS.includes(field) && cut > 0) row[field] = [...(Array.isArray(row[field]) ? (row[field] as string[]) : []), key];
    else if (NUMBERS.includes(field) && cut > 0) row[field] = { ...(row[field] as object), [key]: v };
    else row[field] = v;
  }
  return row as Row;
}

/** When a row was made, as far as it says: the end of its day anywhere on earth
 *  for one that has only a date. "" when it cannot be told. */
function madeAt(row: Row): string {
  const at = row.completedAt ?? row.loggedAt;
  const ms = at ? Date.parse(at) : Date.parse(row.date ?? "") + 36 * HOUR;
  return Number.isNaN(ms) ? "" : iso(ms);
}

/**
 * The store with its notes. A copy without any is from before the merge: its
 * single values are dated below every real change, by the last moment its plan
 * knows of and then by when it was saved. Not by the save alone: logging a drink
 * moves that, so a device with a month-old plan could beat the one in use.
 */
export function withNotes(store: StoreShape): StoreShape {
  if (store.sync) {
    const { since, before, planSet, ticks, changed, rows, deleted, cleared, days } = store.sync;
    const sync: SyncNotes = {
      since, before, planSet, ticks, changed: { ...changed }, rows: { ...rows }, deleted: { ...deleted }, cleared: { ...cleared }, ...(days ? { days: { ...days } } : {}),
    };
    return fillNotes({ ...store, sync });
  }
  const times = text(store.plan).match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? [];
  const stamp = `${UNDATED}${times.reduce(max, "")}|${store.updatedAt ?? ""}`;
  const changed: SyncNotes["changed"] = {};
  for (const kind of SINGLES) if (store[kind]) changed[kind] = stamp;
  return fillNotes({ ...store, sync: { before: store.updatedAt, changed, rows: {}, deleted: {}, cleared: {} } });
}

/** What a copy kept without these notes says of them all the same. */
function fillNotes(store: StoreShape): StoreShape {
  const { profile, plan } = store;
  const sync = store.sync!;
  const { changed, cleared } = sync;
  if (profile) {
    const chosen = !isPlaceholder(profile) || profile.units !== DEFAULT_PROFILE.units;
    changed.units ??= chosen ? changed.profile : UNDATED;
  } else if (isDated(changed.profile ?? "")) cleared.profile ??= changed.profile;
  if (changed.plan && !sync.planSet) {
    const made = Date.parse(plan?.createdAt ?? "");
    const last = changed.plan;
    sync.planSet = Number.isNaN(made) || (isDated(last) && iso(made) > last) ? last : iso(made);
  }
  return store;
}

const notesOf = (store: StoreShape): SyncNotes => withNotes(store).sync!;

/**
 * The time to give a change made now: later than everything this device has
 * seen, so a change made after seeing another device's wins over it even when
 * this device's clock is behind.
 */
export function changeTime(store: StoreShape, now: number): string {
  const { changed, planSet, ticks, rows, deleted, cleared, days } = notesOf(store);
  let last = "";
  const all = [changed, { planSet }, ticks, cleared, ...[rows, deleted, days].flatMap((x) => Object.values(x ?? {}))];
  for (const times of all) for (const t of Object.values(times ?? {})) if (t && isDated(t) && t > last) last = t;
  for (const kind of LISTS) last = max(last, clearMade(cleared[kind]));
  return max(iso(now), last && iso(Date.parse(last) + 1));
}

/** The moment of a clear, from the time noted for it (see `clearRows`). */
const clearMade = (cleared?: string): string => (cleared ? iso(Date.parse(cleared) + CLOCK_SLACK_MS) : "");

/** Empty these kinds, and note it so that no other copy brings them back. */
export function clearRows(store: StoreShape, now: number, ...kinds: ListKind[]): void {
  for (const kind of kinds) {
    putRows(store, kind, []);
    store.sync!.cleared[kind] = max(store.sync!.cleared[kind], iso(now - CLOCK_SLACK_MS));
  }
}

/** Take one of these out for good. Noted when there is none here too: the
 *  account may hold one this device has not seen. */
export function clearOne(store: StoreShape, now: number, kind: SingleKind): void {
  const at = changeTime(store, now);
  const sync = store.sync!;
  store[kind] = null;
  sync.changed[kind] = at;
  if (kind === "plan") {
    sync.planSet = at;
    delete sync.ticks;
  } else if (kind === "profile") {
    sync.cleared.profile = at;
    delete sync.changed.units;
  }
}

/** A copy to change, leaving `store` as it was for `noteChanges` to compare. */
export function draftOf(store: StoreShape): StoreShape {
  const draft = withNotes(store);
  for (const kind of LISTS) putRows(draft, kind, [...rowsOf(store, kind)]);
  return draft;
}

/** Date what differs between `before` and `after`, in `after`'s notes. */
export function noteChanges(before: StoreShape, after: StoreShape, at: string): void {
  const sync = after.sync!;
  if (text(after.goals) !== text(before.goals)) sync.changed.goals = at;
  noteProfile(before.profile, after.profile, sync, at);
  notePlan(before.plan, after.plan, sync, at);
  for (const kind of LISTS) {
    const was = rowsOf(before, kind);
    const is = rowsOf(after, kind);
    const rows = { ...sync.rows[kind] };
    const deleted = { ...sync.deleted[kind] };
    const cleared = sync.cleared[kind] ?? "";
    for (const [id, row] of is) {
      const old = was.get(id);
      if (old === row || (old && text(old) === text(row))) continue;
      if (kind === "dayLogs") {
        noteDay(id, old, row, sync, at);
        rows[id] = at;
        // In the order a merge gives it.
        (after.dayLogs as Record<string, Row>)[id] = dayFrom(id, factsOf(row));
        continue;
      }
      const made = madeAt(row);
      const saysSo = !old && !deleted[id] && made > cleared && Math.abs(Date.parse(made) - Date.parse(at)) < 1000;
      if (!saysSo) rows[id] = at;
      delete deleted[id];
    }
    for (const [id, row] of was) {
      if (is.has(id)) continue;
      // A clear already covers what is older than it.
      if ((rows[id] ?? madeAt(row)) > cleared) deleted[id] = at;
      delete rows[id];
      if (kind === "dayLogs") delete sync.days?.[id];
    }
    putTimes(sync.rows, kind, rows);
    putTimes(sync.deleted, kind, deleted);
  }
}

/** A profile without its units, to compare. */
const allButUnits = ({ units: _units, ...rest }: Profile): string =>
  text(Object.entries(rest).filter(([, v]) => v !== undefined).sort());

function noteProfile(was: Profile | null, is: Profile | null, sync: SyncNotes, at: string): void {
  if (text(is) === text(was)) return;
  if (!is) {
    sync.changed.profile = sync.cleared.profile = at;
    delete sync.changed.units;
    return;
  }
  // The units a first profile comes with were not chosen.
  if (is.units !== (was ?? DEFAULT_PROFILE).units) sync.changed.units = at;
  else sync.changed.units ??= UNDATED;
  // Nor was anything in one made only to hold the units.
  if (!was && !sync.cleared.profile && isPlaceholder(is) && allButUnits({ ...is, placeholderStats: undefined }) === allButUnits(DEFAULT_PROFILE)) sync.changed.profile = UNDATED;
  else if (!was || allButUnits(is) !== allButUnits(was)) sync.changed.profile = at;
}

function notePlan(was: Plan | null, is: Plan | null, sync: SyncNotes, at: string): void {
  if (text(is) === text(was)) return;
  sync.changed.plan = at;
  const ticks: Times = {};
  if (!is || is.id !== was?.id) sync.planSet = at;
  else {
    const old = new Map(workoutsOf(was).map((w) => [w.id, w]));
    for (const w of workoutsOf(is)) {
      const before = old.get(w.id);
      const last = before && !before.completedAt !== !w.completedAt ? at : sync.ticks?.[w.id];
      if (last) ticks[w.id] = last;
    }
  }
  if (Object.keys(ticks).length) sync.ticks = ticks;
  else delete sync.ticks;
}

/** Date what differs on one day. What did not change keeps the time it had. */
function noteDay(date: string, old: Row | undefined, row: Row, sync: SyncNotes, at: string): void {
  const was = old ? factsOf(old) : new Map<string, unknown>();
  const is = factsOf(row);
  const times: Times = { ...sync.days?.[date] };
  const rowAt = sync.rows.dayLogs?.[date] ?? UNDATED + (sync.before ?? "");
  for (const fact of new Set([...was.keys(), ...is.keys()])) {
    if (text(was.get(fact)) !== text(is.get(fact))) times[fact] = at;
    else times[fact] ??= rowAt;
  }
  putDay(sync, date, is, times, at);
}

/** Keep the times of a day's facts, but for what is there since its row changed. */
function putDay(sync: SyncNotes, date: string, facts: Map<string, unknown>, times: Times, rowAt: string): void {
  const kept = Object.entries(times).filter(([fact, at]) => !facts.has(fact) || (at !== rowAt && isDated(max(at, rowAt))));
  const days = { ...sync.days };
  if (kept.length) days[date] = sorted(kept);
  else delete days[date];
  if (Object.keys(days).length) sync.days = days;
  else delete sync.days;
}

const sorted = <T>(entries: [string, T][]): Record<string, T> =>
  Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));

function putTimes(all: Partial<Record<ListKind, Times>>, kind: ListKind, times: Times): void {
  const entries = Object.entries(times);
  if (entries.length) all[kind] = sorted(entries);
  else delete all[kind];
}

/** Which of two versions is the later: 1 the first, -1 the second. Two of the
 *  same moment are told apart by what they say, never by which came first. */
function order(a: { v: unknown; at: string }, b: { v: unknown; at: string }): number {
  if (a.at !== b.at) return a.at > b.at ? 1 : -1;
  return text(a.v) >= text(b.v) ? 1 : -1;
}

/** One copy's day and another's, each fact the later of its own. `lives` says
 *  whether something of that age is left by the deletes and clears. */
function mergeDay(
  mine: { v: Row; at: string; times?: Times } | undefined,
  theirs: { v: Row; at: string; times?: Times } | undefined,
  lives: (at: string) => boolean,
): { facts: Map<string, unknown>; times: Times } {
  const sides = [mine, theirs].map((s) => ({ facts: s ? factsOf(s.v) : new Map<string, unknown>(), times: s?.times ?? {}, at: s?.at ?? "" }));
  const facts = new Map<string, unknown>();
  const times: Times = {};
  for (const fact of new Set(sides.flatMap((s) => [...s.facts.keys(), ...Object.keys(s.times)]))) {
    const [a, b] = sides.map((s) => ({ v: s.facts.get(fact), at: s.times[fact] ?? (s.facts.has(fact) ? s.at : "") })) as [Side, Side];
    const last = order(a, b) > 0 ? a : b;
    if (!lives(last.at)) continue;
    times[fact] = last.at;
    if (last.v !== undefined) facts.set(fact, last.v);
  }
  return { facts, times };
}

interface Side<T = unknown> {
  v: T;
  at: string;
}

const BODY = ["sex", "age", "heightCm", "weightKg"] as const;

/** Body numbers nobody gave: a profile made to hold the units, or one other
 *  answer. Those were not marked at first. */
function isPlaceholder(p: Profile): boolean {
  return p.placeholderStats ?? BODY.every((field) => p[field] === DEFAULT_PROFILE[field]);
}

/**
 * One copy's profile and another's. Numbers the person gave stand over
 * placeholders whatever the times, or a new device where the units are chosen
 * before the account's file arrives would replace the person's own. What was
 * given on the other one, and is missing on the one that stands, is kept.
 */
function mergeProfiles(mine: Side<Profile | null>, theirs: Side<Profile | null>): Side<Profile | null> {
  if (!mine.v || !theirs.v) {
    const has = mine.v ? mine : theirs;
    return has.v ? has : { v: null, at: max(mine.at, theirs.at) };
  }
  const [a, b] = [mine, theirs] as [Side<Profile>, Side<Profile>];
  const [p, q] = [isPlaceholder(a.v), isPlaceholder(b.v)];
  const [last, other] = (p === q ? order(a, b) > 0 : q) ? [a, b] : [b, a];
  const out = { ...last.v } as unknown as Record<string, unknown>;
  const isGiven = (from: Profile, field: string): boolean => {
    const told = answersOf(from);
    if ((field === "age" && told?.ageGiven) || (field === "sex" && told?.sexGiven)) return true;
    const v = (from as unknown as Record<string, unknown>)[field];
    return v !== undefined && !(isPlaceholder(from) && v === (DEFAULT_PROFILE as unknown as Record<string, unknown>)[field]);
  };
  // Of the same moment: one may be the other with what was kept this way.
  if (p || q || a.at === b.at) {
    for (const [field, v] of Object.entries(other.v)) {
      if (field === "placeholderStats") continue;
      if (field === "aiJournalConsent" && (other.v.aiJournalConsent?.acceptedAt ?? "") <= dateIn(last.at)) continue;
      if (isGiven(other.v, field) && !isGiven(last.v, field)) out[field] = v;
    }
    if (p && q) out.placeholderStats = true;
  }
  // The safety answers are the last ones given, whatever else changed since, and
  // so are the age and sex that were given with them.
  const answers = answersOf(other.v);
  if (isLaterAnswer(answers, last.v)) {
    out.safety = answers;
    for (const field of ["age", "sex"] as const) if (isGiven(other.v, field)) out[field] = other.v[field];
  }
  return { v: agreementAsGiven(out as unknown as Profile, other), at: last.at };
}

/** The safety check's answers, on a plan or kept with the profile. */
interface Answers {
  answeredAt?: string;
  ageGiven?: true;
  sexGiven?: true;
}
const answersOf = (from: Profile | Plan | null): Answers | undefined => (from as { safety?: Answers } | null)?.safety;
const isLaterAnswer = <T extends Answers>(answers: T | undefined, than: Profile): answers is T => {
  const has = answersOf(than);
  return !!answers && (!has || (answers.answeredAt ?? "") > (has.answeredAt ?? ""));
};

/** The profile with the answers that were on a plan that is gone, if they are the
 *  latest: the app that ended it may be too old to have kept them. */
function withAnswersOf(plan: Plan, profile: Profile, cleared: string): Profile {
  const given = answersOf(plan);
  const safety = given && { ...given, answeredAt: given.answeredAt ?? plan.createdAt };
  return isLaterAnswer(safety, profile) && safety.answeredAt > cleared ? ({ ...profile, safety } as Profile) : profile;
}

/** The safety answers on a plan, and what of them is still to be asked. */
interface Asked {
  safety?: Answers & { pregnant?: boolean; cardiacFlag?: boolean; injuries?: string[] };
  safetyAsked?: boolean;
  safetyOpen?: object;
  safetyAskedAt?: string;
}

/**
 * `last` with the safety answers given last on either copy of the plan, and the
 * questions that were open last: an edit on a device that had not seen them must
 * not take them back, nor a question that came up since take back an answer.
 */
function withLastAnswers(last: Plan, other: Plan): Plan {
  const copies: Asked[] = [last, other];
  const latest = (at: (p: Asked) => string | undefined): Asked | undefined => {
    const [a, b] = copies.map((p) => at(p) ?? "") as [string, string];
    return a === b ? undefined : copies[a > b ? 0 : 1];
  };
  const asked: Asked =
    latest((p) => p.safetyAskedAt) ?? copies.find((p) => p.safetyOpen) ?? copies.find((p) => p.safetyAsked) ?? last;
  const out: Asked = { ...last, safetyAsked: asked.safetyAsked, safetyOpen: asked.safetyOpen, safetyAskedAt: asked.safetyAskedAt };
  for (const field of ["safetyAsked", "safetyOpen", "safetyAskedAt"] as const) if (out[field] === undefined) delete out[field];
  const given = latest((p) => p.safety?.answeredAt);
  if (given) out.safety = given.safety;
  else if (!out.safety?.answeredAt && copies.some((p) => p.safety)) {
    // Neither says when: whatever calls for care on either is kept.
    const safety: NonNullable<Asked["safety"]> = { ...out.safety };
    for (const flag of ["pregnant", "cardiacFlag"] as const) if (copies.some((p) => p.safety?.[flag])) safety[flag] = true;
    const injuries = new Set(copies.flatMap((p) => p.safety?.injuries ?? []));
    if (injuries.size > (safety.injuries?.length ?? 0)) safety.injuries = [...injuries].sort();
    out.safety = safety;
  }
  return out as Plan;
}

/** The parts of a plan's workouts that two devices add to. */
interface Workouts {
  workouts?: { id: string; completedAt?: string }[];
  benchmarks?: { id: string; baseline?: unknown; measuredAt?: string; history?: { at: string; sessionId?: string }[] }[];
}
const programOf = (plan: Plan | null): Workouts | undefined => (plan as { program?: Workouts } | null)?.program;
const workoutsOf = (plan: Plan | null) => programOf(plan)?.workouts ?? [];

/**
 * One copy's plan and another's. Of two plans the one that came later stands,
 * whatever was ticked in the other since; an ended plan counts from when it was
 * ended. Two copies of one plan are the later copy, with the workouts done and
 * the tests measured on both, and the safety answers given last.
 */
function mergePlans(mine: Side<Plan | null> & PlanNotes, theirs: Side<Plan | null> & PlanNotes): Side<Plan | null> & PlanNotes {
  const same = mine.v && mine.v.id === theirs.v?.id;
  const set = (s: PlanNotes) => s.set ?? "";
  const [last, other] = (!same && set(mine) !== set(theirs) ? set(mine) > set(theirs) : order(mine, theirs) > 0) ? [mine, theirs] : [theirs, mine];
  if (!same) return last;
  const ticks: Times = {};
  const plan = withLastAnswers(last.v!, other.v!);
  const out = { ...last, v: plan, set: max(mine.set, theirs.set) || undefined, ticks };
  const theirWorkouts = new Map(workoutsOf(other.v).map((w) => [w.id, w]));
  const workouts = workoutsOf(plan).map((w) => {
    const o = theirWorkouts.get(w.id);
    const noted = max(last.ticks?.[w.id], other.ticks?.[w.id]);
    if (noted) ticks[w.id] = noted;
    // A tick from before these notes says itself when it was made.
    const a = { v: w.completedAt, at: last.ticks?.[w.id] ?? w.completedAt ?? "" };
    const b = { v: o?.completedAt, at: other.ticks?.[w.id] ?? o?.completedAt ?? "" };
    const { completedAt: _was, ...rest } = w;
    const done = order(a, b) > 0 ? a.v : b.v;
    return done ? { ...rest, completedAt: done } : rest;
  });
  const program = programOf(plan);
  if (!program || !programOf(other.v)) return out;
  const benchmarks = program.benchmarks?.map((b) => {
    const o = programOf(other.v)!.benchmarks?.find((x) => x.id === b.id);
    if (!o?.history?.length) return b;
    const points = new Map([...o.history, ...(b.history ?? [])].map((h) => [h.sessionId ?? text(h), h]));
    const history = [...points.values()].sort((g, h) => (g.at === h.at ? (text(g) < text(h) ? -1 : 1) : g.at < h.at ? -1 : 1));
    return { ...b, baseline: b.baseline ?? o.baseline, ...(b.measuredAt ?? o.measuredAt ? { measuredAt: b.measuredAt ?? o.measuredAt } : {}), history };
  });
  return { ...out, v: { ...plan, program: { ...program, workouts, ...(benchmarks ? { benchmarks } : {}) } } as Plan };
}
interface PlanNotes {
  set?: string;
  ticks?: Times;
}

/** The merge of two copies of the store. See the top of the file. */
export function mergeStores(a: StoreShape, b: StoreShape): StoreShape {
  const x = notesOf(a);
  const y = notesOf(b);
  const since = x.since && y.since ? (x.since < y.since ? x.since : y.since) : (x.since ?? y.since);
  const before = max(x.before, y.before);
  const updatedAt = max(a.updatedAt, b.updatedAt);
  const undated = UNDATED + before;
  const sync: SyncNotes = {
    ...(since ? { since } : {}),
    ...(before ? { before } : {}),
    changed: {},
    rows: {},
    deleted: {},
    cleared: {},
  };
  const out: StoreShape = {
    v: 3,
    profile: null,
    goals: null,
    diary: [],
    weights: [],
    plan: null,
    dayLogs: {},
    workoutSessions: [],
    sleep: [],
    water: [],
    symptoms: [],
    ...(updatedAt ? { updatedAt } : {}),
    sync,
  };

  const profileCleared = max(x.cleared.profile, y.cleared.profile);
  if (profileCleared) sync.cleared.profile = profileCleared;
  const hasProfile = (store: StoreShape, notes: SyncNotes): boolean =>
    !!store.profile && !(profileCleared && (notes.changed.profile ?? "") <= profileCleared);

  const [mine, theirs] = [
    { store: a, notes: x },
    { store: b, notes: y },
  ].map(({ store, notes }) => ({
    profile: { v: hasProfile(store, notes) ? store.profile : null, at: notes.changed.profile ?? "" },
    units: { v: hasProfile(store, notes) ? store.profile!.units : undefined, at: notes.changed.units ?? "" },
    goals: { v: store.goals, at: notes.changed.goals ?? "" },
    plan: { v: store.plan, at: notes.changed.plan ?? "", set: notes.planSet, ticks: notes.ticks },
  })) as [Singles, Singles];

  const profile = mergeProfiles(mine.profile, theirs.profile);
  const units = !theirs.units.v || (mine.units.v && order(mine.units, theirs.units) > 0) ? mine.units : theirs.units;
  out.profile = profile.v && { ...profile.v, units: units.v! };
  if (profile.at) sync.changed.profile = profile.at;
  if (out.profile && units.at) sync.changed.units = units.at;

  const goals = order(mine.goals, theirs.goals) > 0 ? mine.goals : theirs.goals;
  out.goals = goals.v;
  if (goals.at) sync.changed.goals = goals.at;

  const plan = mergePlans(mine.plan, theirs.plan);
  out.plan = plan.v;
  if (plan.at) sync.changed.plan = plan.at;
  if (plan.set) sync.planSet = plan.set;
  if (plan.ticks && Object.keys(plan.ticks).length) sync.ticks = sorted(Object.entries(plan.ticks));
  if (SAFETY_OUTLIVES_PLAN && out.profile) {
    for (const { v } of [mine.plan, theirs.plan]) {
      if (v && v.id !== out.plan?.id) out.profile = withAnswersOf(v, out.profile, profileCleared);
    }
  }

  for (const kind of LISTS) {
    const cleared = max(x.cleared[kind], y.cleared[kind]);
    if (cleared) sync.cleared[kind] = cleared;
    const deleted: Times = { ...x.deleted[kind] };
    for (const [id, at] of Object.entries(y.deleted[kind] ?? {})) deleted[id] = max(deleted[id], at);
    const clearedAt = clearMade(cleared);

    const mine = rowsOf(a, kind);
    const theirs = rowsOf(b, kind);
    const stamps: Times = {};
    const kept: { made: string; id: string; row: Row }[] = [];
    for (const id of new Set([...mine.keys(), ...theirs.keys()])) {
      const lives = (made: string, at: string): boolean => {
        if (deleted[id] && !(isDated(at) && at > deleted[id]!)) return false;
        if (!cleared) return true;
        // The clocks' slack is for what was made just after a clear, not for an
        // edit, just before it, of what the clear was meant for.
        return isDated(at) ? at > (made && made <= cleared ? clearedAt : cleared) : made > cleared;
      };
      // What a delete or a clear took from one copy says nothing of the other's.
      const [m, t] = [{ row: mine.get(id), notes: x }, { row: theirs.get(id), notes: y }].map(({ row, notes }) => {
        const at = notes.rows[kind]?.[id] ?? UNDATED + (notes.before ?? "");
        return row && lives(madeAt(row), at) ? { v: row, at } : undefined;
      });
      const last = m && t ? (order(m, t) > 0 ? m : t) : (m ?? t);
      if (!last) continue;
      const made = madeAt(last.v);
      const dated = isDated(last.at);
      if (dated) stamps[id] = last.at;
      if (kind !== "dayLogs") {
        delete deleted[id];
        kept.push({ made, id, row: last.v });
        continue;
      }
      // The note of a deletion stays, for what else on that day is older.
      const day = mergeDay(m && { ...m, times: x.days?.[id] }, t && { ...t, times: y.days?.[id] }, (at) => lives(made, at));
      kept.push({ made, id, row: dayFrom(id, day.facts) });
      putDay(sync, id, day.facts, day.times, dated ? last.at : undated);
    }
    kept.sort((p, q) => (p.made === q.made ? (p.id < q.id ? -1 : 1) : p.made < q.made ? -1 : 1));
    putRows(out, kind, kept.map(({ id, row }) => [id, row]));
    putTimes(sync.rows, kind, stamps);
    putTimes(sync.deleted, kind, deleted);
  }
  return out;
}

interface Singles {
  profile: Side<Profile | null>;
  units: Side<Profile["units"] | undefined>;
  goals: Side<StoreShape["goals"]>;
  plan: Side<Plan | null> & PlanNotes;
}

/**
 * An agreement kept on the profile (features/aiConsent.ts) is not merged like
 * the rest of it: it stays only if the other copy has it too, or was last changed
 * before it was given. So a withdrawal on one device is never undone by an
 * edit on another that had not heard of it.
 */
function agreementAsGiven(profile: Profile | null, other: { v: unknown; at: string }): Profile | null {
  const theirs = other.v as Profile | null;
  if (!profile?.aiJournalConsent || !theirs || theirs.aiJournalConsent) return profile;
  if (profile.aiJournalConsent.acceptedAt > dateIn(other.at)) return profile;
  const { aiJournalConsent: _dropped, ...rest } = profile;
  return rest as Profile;
}

/**
 * The store without the notes of deletions, and of a day's facts, over a year
 * old. A device that has not opened the app for longer than that can bring such
 * an entry back; keeping every note for ever would grow the file for ever.
 */
export function forgetOldDeletions(store: StoreShape, now: number): StoreShape {
  const oldest = iso(now - DELETIONS_KEPT_MS);
  const out = withNotes(store);
  for (const kind of LISTS) {
    const times = Object.entries(out.sync!.deleted[kind] ?? {}).filter(([, at]) => at >= oldest);
    putTimes(out.sync!.deleted, kind, Object.fromEntries(times));
  }
  for (const [date, times] of Object.entries(out.sync!.days ?? {})) {
    if (Object.values(times).every((at) => at < oldest)) delete out.sync!.days![date];
  }
  return out;
}

/** Only what the person deleted, cleared or ended: merged into another copy it
 *  takes that out and brings nothing. */
export function removalsOf(store: StoreShape): StoreShape {
  const { changed, planSet, deleted, cleared } = notesOf(store);
  const gone: SyncNotes["changed"] = {};
  for (const kind of SINGLES) if (!store[kind] && isDated(changed[kind] ?? "")) gone[kind] = changed[kind];
  return {
    v: 3, profile: null, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [],
    sync: { changed: gone, ...(gone.plan ? { planSet } : {}), rows: {}, deleted, cleared },
  };
}

/** Whether two copies hold the same, whatever order they hold it in. */
export function sameStore(a: StoreShape, b: StoreShape): boolean {
  const plain = (s: StoreShape) => text({ ...mergeStores(s, s), updatedAt: undefined });
  return plain(a) === plain(b);
}

/** Whether there is anything in it a person would miss. */
export function isEmptyStore(store: StoreShape): boolean {
  const { changed, deleted, cleared } = notesOf(store);
  return (
    SINGLES.every((kind) => !store[kind] && !changed[kind]) &&
    LISTS.every((kind) => rowsOf(store, kind).size === 0 && !deleted[kind] && !cleared[kind])
  );
}
