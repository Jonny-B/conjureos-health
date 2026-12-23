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

import type { Profile } from "../types";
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
  /** Last change of each single value. */
  changed: Partial<Record<SingleKind, string>>;
  /** Last change of each row, by id. A row that says when it was made and has
   *  not changed since needs none. */
  rows: Partial<Record<ListKind, Times>>;
  /** Rows deleted, by id. Kept a year (see `forgetOldDeletions`). */
  deleted: Partial<Record<ListKind, Times>>;
  /** Nothing of this kind from before this moment is kept. */
  cleared: Partial<Record<ListKind, string>>;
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
    const { since, before, changed, rows, deleted, cleared } = store.sync;
    return {
      ...store,
      sync: { since, before, changed: { ...changed }, rows: { ...rows }, deleted: { ...deleted }, cleared: { ...cleared } },
    };
  }
  const times = text(store.plan).match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? [];
  const stamp = `${UNDATED}${times.reduce(max, "")}|${store.updatedAt ?? ""}`;
  const changed: SyncNotes["changed"] = {};
  for (const kind of SINGLES) if (store[kind]) changed[kind] = stamp;
  return { ...store, sync: { before: store.updatedAt, changed, rows: {}, deleted: {}, cleared: {} } };
}

const notesOf = (store: StoreShape): SyncNotes => withNotes(store).sync!;

/**
 * The time to give a change made now: later than everything this device has
 * seen, so a change made after seeing another device's wins over it even when
 * this device's clock is behind.
 */
export function changeTime(store: StoreShape, now: number): string {
  const { changed, rows, deleted, cleared } = notesOf(store);
  let last = "";
  for (const times of [changed, cleared, ...Object.values(rows), ...Object.values(deleted)]) {
    for (const t of Object.values(times)) if (isDated(t) && t > last) last = t;
  }
  return max(iso(now), last && iso(Date.parse(last) + 1));
}

/** Empty these kinds, and note it so that no other copy brings them back. */
export function clearRows(store: StoreShape, now: number, ...kinds: ListKind[]): void {
  for (const kind of kinds) {
    putRows(store, kind, []);
    store.sync!.cleared[kind] = max(store.sync!.cleared[kind], iso(now - CLOCK_SLACK_MS));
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
  for (const kind of SINGLES) {
    if (after[kind] !== before[kind] && text(after[kind]) !== text(before[kind])) sync.changed[kind] = at;
  }
  for (const kind of LISTS) {
    const was = rowsOf(before, kind);
    const is = rowsOf(after, kind);
    const rows = { ...sync.rows[kind] };
    const deleted = { ...sync.deleted[kind] };
    const cleared = sync.cleared[kind] ?? "";
    for (const [id, row] of is) {
      const old = was.get(id);
      if (old === row || (old && text(old) === text(row))) continue;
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
    }
    putTimes(sync.rows, kind, rows);
    putTimes(sync.deleted, kind, deleted);
  }
}

function putTimes(all: Partial<Record<ListKind, Times>>, kind: ListKind, times: Times): void {
  const entries = Object.entries(times).sort(([a], [b]) => (a < b ? -1 : 1));
  if (entries.length) all[kind] = Object.fromEntries(entries);
  else delete all[kind];
}

/** Which of two versions is the later: 1 the first, -1 the second. Two of the
 *  same moment are told apart by what they say, never by which came first. */
function order(a: { v: unknown; at: string }, b: { v: unknown; at: string }): number {
  if (a.at !== b.at) return a.at > b.at ? 1 : -1;
  return text(a.v) >= text(b.v) ? 1 : -1;
}

/** One copy's row and another's. A day's check-off holds separate facts (goals
 *  ticked, a weigh-in, a check-in), so each keeps the later of its own. */
function laterRow(kind: ListKind, a: { v: Row; at: string }, b: { v: Row; at: string }): { v: Row; at: string } {
  const [last, first] = order(a, b) > 0 ? [a, b] : [b, a];
  if (kind !== "dayLogs" || text(a.v) === text(b.v)) return last;
  const old = first.v as Record<string, unknown>;
  const now = last.v as Record<string, unknown>;
  const v: Record<string, unknown> = {};
  for (const field of Object.keys({ ...old, ...now }).sort()) {
    const tie = a.at === b.at && text(old[field]) > text(now[field]);
    v[field] = now[field] === undefined || tie ? old[field] : now[field];
  }
  return { v: v as Row, at: last.at };
}

/** The merge of two copies of the store. See the top of the file. */
export function mergeStores(a: StoreShape, b: StoreShape): StoreShape {
  const x = notesOf(a);
  const y = notesOf(b);
  const since = x.since && y.since ? (x.since < y.since ? x.since : y.since) : (x.since ?? y.since);
  const before = max(x.before, y.before);
  const updatedAt = max(a.updatedAt, b.updatedAt);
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

  for (const kind of SINGLES) {
    const mine = { v: a[kind], at: x.changed[kind] ?? "" };
    const theirs = { v: b[kind], at: y.changed[kind] ?? "" };
    const [last, first] = order(mine, theirs) > 0 ? [mine, theirs] : [theirs, mine];
    (out as unknown as Record<SingleKind, unknown>)[kind] =
      kind === "profile" ? agreementAsGiven(last.v as Profile | null, first) : last.v;
    if (last.at) sync.changed[kind] = last.at;
  }

  for (const kind of LISTS) {
    const cleared = max(x.cleared[kind], y.cleared[kind]);
    if (cleared) sync.cleared[kind] = cleared;
    const deleted: Times = { ...x.deleted[kind] };
    for (const [id, at] of Object.entries(y.deleted[kind] ?? {})) deleted[id] = max(deleted[id], at);

    const mine = rowsOf(a, kind);
    const theirs = rowsOf(b, kind);
    const stamps: Times = {};
    const kept: { made: string; id: string; row: Row }[] = [];
    for (const id of new Set([...mine.keys(), ...theirs.keys()])) {
      const m = mine.get(id) && { v: mine.get(id)!, at: x.rows[kind]?.[id] ?? UNDATED + (x.before ?? "") };
      const t = theirs.get(id) && { v: theirs.get(id)!, at: y.rows[kind]?.[id] ?? UNDATED + (y.before ?? "") };
      const last = m && t ? laterRow(kind, m, t) : (m ?? t)!;
      const made = madeAt(last.v);
      const dated = isDated(last.at);
      if (deleted[id] && !(dated && last.at > deleted[id]!)) continue;
      if (cleared && (dated ? last.at : made) <= cleared) continue;
      delete deleted[id];
      if (dated) stamps[id] = last.at;
      kept.push({ made, id, row: last.v });
    }
    kept.sort((p, q) => (p.made === q.made ? (p.id < q.id ? -1 : 1) : p.made < q.made ? -1 : 1));
    putRows(out, kind, kept.map(({ id, row }) => [id, row]));
    putTimes(sync.rows, kind, stamps);
    putTimes(sync.deleted, kind, deleted);
  }
  return out;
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
  const changed = other.at.slice(other.at.lastIndexOf("|") + 1);
  if (profile.aiJournalConsent.acceptedAt > changed) return profile;
  const { aiJournalConsent: _dropped, ...rest } = profile;
  return rest as Profile;
}

/**
 * The store without deletions over a year old. A device that has not opened the
 * app for longer than that can bring such an entry back; keeping every deletion
 * for ever would grow the file for ever.
 */
export function forgetOldDeletions(store: StoreShape, now: number): StoreShape {
  const oldest = iso(now - DELETIONS_KEPT_MS);
  const out = withNotes(store);
  for (const kind of LISTS) {
    const times = Object.entries(out.sync!.deleted[kind] ?? {}).filter(([, at]) => at >= oldest);
    putTimes(out.sync!.deleted, kind, Object.fromEntries(times));
  }
  return out;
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
