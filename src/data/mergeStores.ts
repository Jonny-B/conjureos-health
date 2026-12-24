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
  /** Nothing of this kind from before this moment is kept. "answer:pregnant" and
   *  so on are the safety answers deleted with a plan in Conjure Fitness, and when
   *  the deleted one was given: one the deleting device had not heard is kept. */
  cleared: Partial<Record<ListKind | "profile" | `answer:${string}`, string>>;
  /** Safety answers given for a plan after it was ended on another device, in
   *  Conjure Fitness, which keeps them on the plan: they wait for the next one. */
  answers?: Answers;
  /** What on the profile changed at another time than it did last, by field. */
  fields?: Times;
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
const sorted = <T>(entries: [string, T][]): Record<string, T> =>
  Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));

/** A value and when it was given that value. */
interface Side<T = unknown> {
  v: T;
  at: string;
}

/** Which of two versions is the later: 1 the first, -1 the second. Two of the
 *  same moment are told apart by what they say, never by which came first. */
function order(a: Side, b: Side): number {
  if (a.at !== b.at) return a.at > b.at ? 1 : -1;
  return a.v === b.v || text(a.v) >= text(b.v) ? 1 : -1;
}

// ── The safety check's answers ───────────────────────────────────────

/** They are on the plan, and in Conjure Health with the profile as well. */
export interface Answers {
  ageBand?: string;
  pregnant?: boolean;
  cardiacFlag?: boolean;
  injuries?: string[];
  /** When the last of them was given. */
  answeredAt?: string;
  /** When each was given, by question (see `repliesTo`). One that is not here was
   *  never given. Absent on answers from before this was kept. */
  times?: Times;
  ageGiven?: true;
  sexGiven?: true;
}

const FLAGS = ["pregnant", "cardiacFlag"] as const;
const INJURY = "injury:";
/** From the least care to the most. */
const BANDS = ["18_39", "40_59", "60_plus", "under_18"];
const bandOf = (age: number): string => BANDS[age < 18 ? 3 : age >= 60 ? 2 : age >= 40 ? 1 : 0]!;

type Reply = Side<string | boolean>;
const careIn = (v: string | boolean): number => (typeof v === "string" ? BANDS.indexOf(v) : Number(v));

/**
 * Each question of the safety check with its answer: "ageBand", "pregnant",
 * "cardiacFlag", and "injury:knee" for every injury. In answers without times,
 * one that calls for care is as old as they are. Any other counts as never
 * given: a box nobody ticked, or an age an older version filled in.
 */
function repliesTo(s: Answers | undefined): Map<string, Reply> {
  const out = new Map<string, Reply>();
  const put = (question: string, v: string | boolean, care: boolean) =>
    out.set(question, { v, at: (s?.times ? s.times[question] : care && s?.answeredAt) || "" });
  if (s?.ageBand) put("ageBand", s.ageBand, careIn(s.ageBand) > 1);
  for (const flag of FLAGS) if (s?.[flag] !== undefined) put(flag, s[flag], s[flag]);
  for (const question of Object.keys(s?.times ?? {})) if (question.startsWith(INJURY)) put(question, false, false);
  for (const region of s?.injuries ?? []) put(INJURY + region, true, true);
  return out;
}

/** What is said of these answers besides them. */
function asideOf({ ageBand: _a, pregnant: _p, cardiacFlag: _c, injuries: _i, answeredAt: _at, times: _t, ageGiven: _ag, sexGiven: _sg, ...rest }: Answers): object {
  return rest;
}

function answersFrom<T extends Answers>(rest: T, replies: Map<string, Reply>): T {
  const out: Answers = { ...rest };
  const injuries: string[] = [];
  const times: Times = {};
  for (const [question, { v, at }] of [...replies].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (question.startsWith(INJURY)) v && injuries.push(question.slice(INJURY.length));
    else (out as Record<string, unknown>)[question] = v;
    if (at) times[question] = at;
  }
  if (injuries.length || out.injuries) out.injuries = injuries;
  out.answeredAt = Object.values(times).reduce(max, max(rest.answeredAt)) || undefined;
  out.times = times;
  return sorted(Object.entries(out).filter(([, v]) => v !== undefined)) as T;
}

/** Two copies of the answers as one: each question as it was answered last, or
 *  of the same moment, with the answer that calls for care. */
export function joinAnswers<T extends Answers>(a: T | undefined, b: T | undefined): T | undefined {
  if (!a || !b || text(a) === text(b)) return a ?? b;
  const [p, q] = [repliesTo(a), repliesTo(b)];
  const replies = new Map(p);
  for (const [question, theirs] of q) {
    const mine = p.get(question);
    const later = !mine || (mine.at === theirs.at ? careIn(theirs.v) > careIn(mine.v) : theirs.at > mine.at);
    if (later) replies.set(question, theirs);
  }
  const [x, y] = [a, b].map((s) => ({ v: asideOf(s), at: s.answeredAt ?? "" })) as [Side, Side];
  const last = order(x, y) > 0 ? a : b;
  const given = { ageGiven: a.ageGiven ?? b.ageGiven, sexGiven: a.sexGiven ?? b.sexGiven };
  return answersFrom({ ...last, ...given, injuries: a.injuries ?? b.injuries, answeredAt: max(a.answeredAt, b.answeredAt) }, replies);
}

/**
 * The answers in force (`stored`) with what the person changed of them. `seen`
 * is what the screen opened with, null for nothing: only a question answered
 * there gets a new time, so that a screen never takes back what it did not
 * show. `again` names a question that was answered though its answer reads the
 * same. A change is later than every answer known here, on a slow clock too.
 */
export function changeAnswers<T extends Answers>(stored: T | undefined, seen: Answers | null, edited: T, now: number, again: string[] = []): T {
  const known = joinAnswers<Answers>(stored, seen ?? undefined);
  const replies = repliesTo(known);
  const last = [...replies.values()].reduce((at, reply) => max(at, reply.at), max(known?.answeredAt));
  const at = max(iso(now), last && iso(Date.parse(last) + 1));
  const [was, is] = [repliesTo(seen ?? undefined), repliesTo(edited)];
  for (const question of new Set([...was.keys(), ...is.keys(), ...again])) {
    const v = is.get(question)?.v ?? false;
    if (v !== (was.get(question)?.v ?? false) || again.includes(question)) replies.set(question, { v, at });
    else if (!replies.has(question)) replies.set(question, { v, at: "" });
  }
  const given = { ageGiven: edited.ageGiven ?? known?.ageGiven, sexGiven: edited.sexGiven ?? known?.sexGiven };
  return answersFrom({ ...known, ...asideOf(edited), ...given, injuries: known?.injuries ?? edited.injuries } as T, replies);
}

const answersOf = (from: Profile | Plan | null): Answers | undefined => (from as { safety?: Answers } | null)?.safety;

/** The answers on a plan. It says itself when, in a copy that says no more. */
export function answersOn<T extends Answers>(plan: { safety?: T; createdAt?: string } | null | undefined): T | undefined {
  const safety = plan?.safety;
  return safety && !safety.answeredAt && plan.createdAt ? { ...safety, answeredAt: plan.createdAt } : safety;
}

type Cleared = SyncNotes["cleared"];

/** Up to when the answers to this question were deleted, "" for never. */
const deletedTo = (cleared: Cleared, question: string): string => max(cleared.profile, cleared[`answer:${question}`]);

/** Only what was not deleted of these answers. */
function answersLeft(answers: Answers | undefined, cleared: Cleared): Answers | undefined {
  const all = [...repliesTo(answers)];
  const left = all.filter(([question, { at }]) => !deletedTo(cleared, question) || at > deletedTo(cleared, question));
  if (!answers || left.length === all.length) return answers;
  return left.length ? answersFrom(asideOf(answers), new Map(left)) : undefined;
}

/** `to`, with what was answered since `known` dated after what was deleted of the
 *  same question. A clock behind the deleting device's says it was before that,
 *  and then it would be deleted as well. */
function answeredSince<T extends Profile | Plan>(to: T, known: Answers | undefined, cleared: Cleared, at: string): T {
  const own = answersOf(to);
  const [was, is] = [repliesTo(known), repliesTo(own)];
  const early = [...is].filter(([q, reply]) => reply.at && reply.at !== was.get(q)?.at && reply.at <= deletedTo(cleared, q));
  if (!own || !early.length) return to;
  for (const [question, reply] of early) is.set(question, { ...reply, at });
  return { ...to, safety: answersFrom(own, is) };
}

/** `to` with these answers joined to its own. */
function withAnswers<T extends Profile | Plan>(to: T, answers: Answers | undefined): T {
  const own = "createdAt" in to ? answersOn(to as { safety?: Answers }) : answersOf(to);
  const safety = joinAnswers(own, answers);
  return text(safety) === text(own) ? to : { ...to, safety };
}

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
    const { since, before, planSet, ticks, changed, rows, deleted, cleared, days, fields, answers } = store.sync;
    const sync: SyncNotes = {
      since, before, planSet, ticks, changed: { ...changed }, rows: { ...rows }, deleted: { ...deleted }, cleared: { ...cleared },
      ...(days ? { days: { ...days } } : {}),
      ...(fields ? { fields } : {}),
      ...(answers ? { answers } : {}),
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
  const { changed, planSet, ticks, rows, deleted, cleared, days, answers } = notesOf(store);
  let last = "";
  const all = [changed, { planSet }, ticks, cleared, ...[rows, deleted, days].flatMap((x) => Object.values(x ?? {}))];
  for (const times of all) for (const t of Object.values(times ?? {})) if (t && isDated(t) && t > last) last = t;
  for (const kind of LISTS) last = max(last, clearMade(cleared[kind]));
  // An answer that outlived its plan can be later than all of these.
  for (const s of [answersOf(store.profile), answersOn<Answers>(store.plan), answers]) last = max(last, s?.answeredAt);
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
  const answers = kind === "plan" && !SAFETY_OUTLIVES_PLAN ? joinAnswers<Answers>(answersOn<Answers>(store.plan), sync.answers) : undefined;
  store[kind] = null;
  sync.changed[kind] = at;
  if (kind === "plan") {
    sync.planSet = at;
    delete sync.ticks;
    delete sync.answers;
    for (const [question, given] of repliesTo(answers)) sync.cleared[`answer:${question}`] = max(sync.cleared[`answer:${question}`], given.at || UNDATED);
  } else if (kind === "profile") {
    for (const key of Object.keys(sync.cleared) as (keyof Cleared)[]) if (key.startsWith("answer:")) delete sync.cleared[key];
    sync.cleared.profile = at;
    delete sync.changed.units;
    delete sync.fields;
  }
}

/** A copy to change, leaving `store` as it was for `noteChanges` to compare. */
export function draftOf(store: StoreShape): StoreShape {
  const draft = withNotes(store);
  for (const kind of LISTS) putRows(draft, kind, [...rowsOf(store, kind)]);
  return draft;
}

/** Date what differs between `before` and `after`, in `after`'s notes. A safety
 *  answer that was there stays: a save that says nothing newer of it was made
 *  from a copy that had not heard it. */
export function noteChanges(before: StoreShape, after: StoreShape, at: string): void {
  const sync = after.sync!;
  if (after.profile) {
    const known = answersOf(before.profile);
    after.profile = answeredSince(withAnswers(after.profile, known), known, sync.cleared, at);
  }
  if (after.plan) {
    const known = before.plan ? answersOn<Answers>(before.plan) : sync.answers;
    after.plan = answeredSince(withAnswers(after.plan, known), known, sync.cleared, at);
  }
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

const BODY = ["age", "sex", "heightCm", "weightKg"] as const;
/** What of a profile is not merged field by field. */
const APART = ["units", "safety", "given", "placeholderStats", "aiJournalConsent"];
const fieldsOf = (...profiles: (Profile | null)[]): string[] =>
  [...new Set(profiles.flatMap((p) => Object.keys(p ?? {})))].filter((field) => !APART.includes(field)).sort();
const valueOf = (p: Profile | null, field: string): unknown => (p as unknown as Record<string, unknown> | null)?.[field];

/** The person said this one is theirs, whatever it reads. */
const isTold = (p: Profile, field: string): boolean =>
  !!(p as { given?: string[] }).given?.includes(field) ||
  !!((field === "age" && answersOf(p)?.ageGiven) || (field === "sex" && answersOf(p)?.sexGiven));

/** How sure it is that a person gave it: 0 for what a profile starts from, 1 for
 *  another body number on a profile that says those are nobody's, 2 for anything
 *  else, emptied (`at`) included, and 3 where the app kept word of it. */
function givenness(p: Profile, field: string, at = ""): number {
  const v = valueOf(p, field);
  if (v === undefined) return at ? 2 : 0;
  if (isTold(p, field)) return 3;
  if (!isPlaceholder(p)) return 2;
  if (v === valueOf(DEFAULT_PROFILE, field)) return 0;
  return (BODY as readonly string[]).includes(field) ? 1 : 2;
}

/** When the person answered how old they are. The age on a profile goes with that
 *  answer, or the two could come from different copies. */
const ageAt = (p: Profile): string => repliesTo(answersOf(p)).get("ageBand")?.at ?? "";

/** When a field of a profile got its value. "" for one that was never there. */
const fieldAt = ({ v, at, fields }: ProfileSide<Profile>, field: string): string =>
  fields?.[field] || (field === "age" && ageAt(v)) || (valueOf(v, field) === undefined ? "" : at);

function noteProfile(was: Profile | null, is: Profile | null, sync: SyncNotes, at: string): void {
  if (text(is) === text(was)) return;
  if (!is) {
    sync.changed.profile = sync.cleared.profile = at;
    delete sync.changed.units;
    delete sync.fields;
    return;
  }
  // The units a first profile comes with were not chosen.
  if (is.units !== (was ?? DEFAULT_PROFILE).units) sync.changed.units = at;
  else sync.changed.units ??= UNDATED;
  // Nor was anything in one made only to hold the units.
  if (!was && !sync.cleared.profile && isPlaceholder(is) && allButUnits({ ...is, placeholderStats: undefined }) === allButUnits(DEFAULT_PROFILE)) sync.changed.profile = UNDATED;
  else if (!was) sync.changed.profile = at;
  else if (allButUnits(is) !== allButUnits(was)) {
    const before = { v: was, at: sync.changed.profile ?? UNDATED, fields: sync.fields };
    const times: Times = { ...sync.fields };
    for (const field of fieldsOf(was, is)) {
      const given = givenness(is, field) > givenness(was, field);
      const answered = field === "age" && ageAt(is) !== ageAt(was);
      const changed = given || answered || text(valueOf(was, field)) !== text(valueOf(is, field));
      const last = fieldAt(before, field);
      times[field] = !changed ? last : answered && ageAt(is) > last ? ageAt(is) : at;
    }
    sync.changed.profile = at;
    putFields(sync, is, times);
  }
}

/** Keep the times of a profile's fields, but for what changed when it did last. */
function putFields(sync: SyncNotes, profile: Profile, times: Times): void {
  const { changed } = sync;
  const kept = Object.entries(times).filter(([field, at]) => at && at !== fieldAt({ v: profile, at: changed.profile ?? "" }, field));
  if (kept.length) sync.fields = sorted(kept);
  else delete sync.fields;
}

function notePlan(was: Plan | null, is: Plan | null, sync: SyncNotes, at: string): void {
  if (text(is) === text(was)) return;
  sync.changed.plan = at;
  delete sync.answers;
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

function putTimes(all: Partial<Record<ListKind, Times>>, kind: ListKind, times: Times): void {
  const entries = Object.entries(times);
  if (entries.length) all[kind] = sorted(entries);
  else delete all[kind];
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

/** Body numbers nobody gave: a profile made to hold the units, or one other
 *  answer. Those were not marked at first. */
function isPlaceholder(p: Profile): boolean {
  return p.placeholderStats ?? BODY.every((field) => p[field] === DEFAULT_PROFILE[field]);
}

/**
 * One copy's profile and another's, field by field: each as it was given last.
 * What a person gave stands over a placeholder whatever the times (`givenness`),
 * or a new device where the units are chosen before the account's file arrives
 * would replace the person's own.
 */
function mergeProfiles(mine: ProfileSide, theirs: ProfileSide): ProfileSide {
  if (!mine.v && !theirs.v) return { v: null, at: max(mine.at, theirs.at) };
  // One alone is given the same form as two together.
  const both = [mine.v ? mine : theirs, theirs.v ? theirs : mine] as [ProfileSide<Profile>, ProfileSide<Profile>];
  const profiles = both.map((s) => s.v);
  const out: Record<string, unknown> = {};
  const fields: Times = {};
  for (const field of [...new Set([...fieldsOf(...profiles), ...both.flatMap((s) => Object.keys(s.fields ?? {}))])].sort()) {
    const [a, b] = both.map((s) => {
      const [v, at] = [valueOf(s.v, field), fieldAt(s, field)];
      return { v, at, given: givenness(s.v, field, at) };
    }) as [Side & { given: number }, Side & { given: number }];
    const care = field === "age" && a.at === b.at ? careIn(bandOf(a.v as number)) - careIn(bandOf(b.v as number)) : 0;
    const last = (a.given - b.given || care || order(a, b)) > 0 ? a : b;
    fields[field] = last.at;
    if (last.v !== undefined) out[field] = last.v;
  }
  const real = profiles.filter((p) => !isPlaceholder(p));
  if (!real.length) out.placeholderStats = true;
  // Conjure Fitness says so of numbers that are the person's.
  else if (real.some((p) => (p as { placeholderStats?: boolean }).placeholderStats === false)) out.placeholderStats = false;
  const given = BODY.filter((field) => profiles.some((p) => (p as { given?: string[] }).given?.includes(field)));
  if (profiles.some((p) => "given" in p)) out.given = given;
  const safety = joinAnswers(answersOf(both[0].v), answersOf(both[1].v));
  if (safety) out.safety = safety;
  const agreement = agreementAsGiven(...both);
  if (agreement) out.aiJournalConsent = agreement;
  return { v: out as unknown as Profile, at: max(both[0].at, both[1].at), fields };
}
interface ProfileSide<T = Profile | null> extends Side<T> {
  fields?: Times;
}

/** What of a plan's safety answers is still to be asked, in Conjure Fitness. */
interface Asked {
  safetyAsked?: boolean;
  safetyOpen?: object;
  safetyAskedAt?: string;
}

/** `last` with the questions that were open last on either copy of the plan: one
 *  that came up on a device the other had not heard is not taken back. */
function withLastQuestions(last: Plan, other: Plan): Plan {
  const copies = [last, other] as Asked[];
  const [a, b] = copies.map((p) => p.safetyAskedAt ?? "") as [string, string];
  const asked = (a !== b ? copies[a > b ? 0 : 1] : (copies.find((p) => p.safetyOpen) ?? copies.find((p) => p.safetyAsked) ?? copies[0]))!;
  const out: Asked = { ...last, safetyAsked: asked.safetyAsked, safetyOpen: asked.safetyOpen, safetyAskedAt: asked.safetyAskedAt };
  for (const field of ["safetyAsked", "safetyOpen", "safetyAskedAt"] as const) if (out[field] === undefined) delete out[field];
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
 * the tests measured on both. The safety answers of a plan that is gone are kept
 * elsewhere (see `mergeStores`).
 */
function mergePlans(mine: Side<Plan | null> & PlanNotes, theirs: Side<Plan | null> & PlanNotes): Side<Plan | null> & PlanNotes {
  const same = mine.v && mine.v.id === theirs.v?.id;
  const set = (s: PlanNotes) => s.set ?? "";
  const [last, other] = (!same && set(mine) !== set(theirs) ? set(mine) > set(theirs) : order(mine, theirs) > 0) ? [mine, theirs] : [theirs, mine];
  if (!same) return last;
  const ticks: Times = {};
  const plan = withLastQuestions(withAnswers(last.v!, answersOn(other.v)), other.v!);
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
  for (const key of [...Object.keys(x.cleared), ...Object.keys(y.cleared)] as (keyof Cleared)[]) {
    const last = max(x.cleared[key], y.cleared[key]);
    // Deleting the profile takes every answer, and what they were about.
    if (key.startsWith("answer:") && last > profileCleared) sync.cleared[key] = last;
  }
  const hasProfile = (store: StoreShape, notes: SyncNotes): boolean =>
    !!store.profile && !(profileCleared && (notes.changed.profile ?? "") <= profileCleared);

  const [mine, theirs] = [
    { store: a, notes: x },
    { store: b, notes: y },
  ].map(({ store, notes }) => ({
    profile: { v: hasProfile(store, notes) ? store.profile : null, at: notes.changed.profile ?? "", fields: notes.fields },
    units: { v: hasProfile(store, notes) ? store.profile!.units : undefined, at: notes.changed.units ?? "" },
    goals: { v: store.goals, at: notes.changed.goals ?? "" },
    plan: { v: store.plan, at: notes.changed.plan ?? "", set: notes.planSet, ticks: notes.ticks },
  })) as [Singles, Singles];

  const profile = mergeProfiles(mine.profile, theirs.profile);
  const units = !theirs.units.v || (mine.units.v && order(mine.units, theirs.units) > 0) ? mine.units : theirs.units;
  out.profile = profile.v && { ...profile.v, units: units.v! };
  if (profile.at) sync.changed.profile = profile.at;
  if (out.profile) putFields(sync, out.profile, profile.fields ?? {});
  if (out.profile && units.at) sync.changed.units = units.at;

  const goals = order(mine.goals, theirs.goals) > 0 ? mine.goals : theirs.goals;
  out.goals = goals.v;
  if (goals.at) sync.changed.goals = goals.at;

  const plan = mergePlans(mine.plan, theirs.plan);
  out.plan = plan.v;
  if (plan.at) sync.changed.plan = plan.at;
  if (plan.set) sync.planSet = plan.set;
  if (plan.ticks && Object.keys(plan.ticks).length) sync.ticks = sorted(Object.entries(plan.ticks));
  // The device that ended or replaced a plan may not have heard the last of its
  // safety answers. What was not deleted with it goes to the profile in Conjure
  // Health, and in Fitness to the plan that stands, or the next one.
  const ended = [mine.plan.v, theirs.plan.v].flatMap((v) => (v && v.id !== out.plan?.id ? [answersOn(v)] : []));
  const left = [x.answers, y.answers, ...ended].map((s) => answersLeft(s, sync.cleared)).reduce(joinAnswers, undefined);
  if (left && !SAFETY_OUTLIVES_PLAN) {
    if (out.plan) out.plan = withAnswers(out.plan, left);
    else sync.answers = left;
  } else if (left) {
    if (!out.profile) {
      out.profile = { ...DEFAULT_PROFILE, placeholderStats: true };
      sync.changed.profile = profileCleared ? left.answeredAt! : UNDATED;
      sync.changed.units = UNDATED;
    }
    out.profile = withAnswers(out.profile, left);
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
  profile: ProfileSide;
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
function agreementAsGiven(a: Side<Profile>, b: Side<Profile>): Profile["aiJournalConsent"] {
  const [x, y] = [a.v.aiJournalConsent, b.v.aiJournalConsent];
  if (x && y) return order({ v: x, at: x.acceptedAt }, { v: y, at: y.acceptedAt }) > 0 ? x : y;
  const given = x ?? y;
  return given && given.acceptedAt > dateIn((x ? b : a).at) ? given : undefined;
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

/**
 * Only what the person deleted, cleared or ended: merged into another copy it
 * takes that out and brings nothing. A clear is noted as some minutes earlier
 * than it was, for the clocks of devices that had not been heard. `from` is a
 * copy that is there to be read, so what it has from those minutes goes too.
 */
export function removalsOf(store: StoreShape, from?: StoreShape): StoreShape {
  const { changed, planSet, deleted: noted, cleared } = notesOf(store);
  const gone: SyncNotes["changed"] = {};
  for (const kind of SINGLES) if (!store[kind] && isDated(changed[kind] ?? "")) gone[kind] = changed[kind];
  const deleted = { ...noted };
  for (const kind of from ? LISTS : []) {
    const at = clearMade(cleared[kind]);
    const times = { ...deleted[kind] };
    for (const [id, row] of at ? rowsOf(from!, kind) : []) {
      const last = from!.sync?.rows[kind]?.[id] ?? madeAt(row);
      if (last > cleared[kind]! && last <= at) times[id] = max(times[id], at);
    }
    putTimes(deleted, kind, times);
  }
  return {
    v: 3, profile: null, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [],
    sync: { changed: gone, ...(gone.plan ? { planSet } : {}), rows: {}, deleted, cleared },
  };
}

/** The same text for the same value, whatever order its fields are in. */
const plain = (v: unknown): string =>
  text(v && typeof v === "object" ? JSON.parse(text(v), (_key, x) => (x && typeof x === "object" && !Array.isArray(x) ? sorted(Object.entries(x)) : x)) : v);
const isSame = (a: unknown, b: unknown): boolean => a === b || text(a) === text(b) || plain(a) === plain(b);

/** Whether two copies hold the same, whatever order they hold it in. */
export function sameStore(a: StoreShape, b: StoreShape): boolean {
  return (
    [...SINGLES, "sync" as const].every((kind) => isSame(kind === "sync" ? notesOf(a) : a[kind], kind === "sync" ? notesOf(b) : b[kind])) &&
    LISTS.every((kind) => {
      const [mine, theirs] = [rowsOf(a, kind), rowsOf(b, kind)];
      return mine.size === theirs.size && [...mine].every(([id, row]) => theirs.has(id) && isSame(row, theirs.get(id)));
    })
  );
}

/** Whether there is anything in it a person would miss. */
export function isEmptyStore(store: StoreShape): boolean {
  const { changed, deleted, cleared } = notesOf(store);
  return (
    SINGLES.every((kind) => !store[kind] && !changed[kind]) &&
    LISTS.every((kind) => rowsOf(store, kind).size === 0 && !deleted[kind] && !cleared[kind])
  );
}
