/**
 * Mock data layer — the default backend.
 *
 * Holds everything in memory and keeps it in two places:
 *
 *  1. **`localStorage`.** This device's own copy, written first and at once, so
 *     a change is safe here whatever the file does. Each app runs on its own
 *     origin (desktop `<slug>.conjureos.app`, mobile
 *     `<slug>.mobile.conjureos.app`), so it is app-private, survives a reload,
 *     and is not part of ConjureOS's file sync.
 *
 *  2. **VFS `store.json`.** The account's copy, which ConjureOS syncs between
 *     devices as one whole file: the last device to save replaces it. So this
 *     layer never writes it blind. It reads the file and merges it with what is
 *     here (mergeStores.ts) when the app opens, comes back to the front, sees
 *     that the file changed, and before every write; only then does it write,
 *     and only when it holds something the file does not.
 *
 * A file that could not be read is not an empty account: it is left alone, the
 * change stays on the device, and the next look tries again.
 *
 * Behaviour is intended to match SupabaseRepository exactly — same method
 * contracts, same ordering guarantees — so swapping backends changes nothing
 * above the Repository interface.
 */

import type {
  DailyCheckoff,
  DiaryEntry,
  Goals,
  Plan,
  Profile,
  SleepEntry,
  SymptomEntry,
  WaterEntry,
  WeightEntry,
  WorkoutSession,
} from "../types";
import { DEFAULT_GOALS } from "../types";
import { isVfsAvailable, vfs } from "../bridge/vfs";
import type {
  DayLogPatch,
  NewDiaryEntry,
  NewSymptomEntry,
  NewWaterEntry,
  Repository,
} from "./repository";
import { newId } from "./id";
import {
  changeTime,
  clearRows,
  draftOf,
  forgetOldDeletions,
  isEmptyStore,
  mergeStores,
  noteChanges,
  sameStore,
  withNotes,
  type SyncNotes,
} from "./mergeStores";

const STORE_PATH = "store.json";
/** What ConjureOS keeps when two devices changed the file: the losing copy, as
 *  `store.json.conflict.<ms>` (`.conflict-<ms>` from older phones). */
const CONFLICT_COPY = /^store\.json\.conflict[.-](\d+)$/;
/** This device's own copy. App origins partition it per app already,
 *  but the name is explicit for clarity when inspecting devtools storage. It
 *  keeps the app's old name on purpose: every user's saved data sits under
 *  it, so renaming it would make that data vanish. */
const LOCAL_KEY = "conjure-fitness:store:v2";

/** v1: profile/goals/diary/weights only. Retained for the migration path. */
interface StoreShapeV1 {
  v: 1;
  profile: Profile | null;
  goals: Goals | null;
  diary: DiaryEntry[];
  weights: WeightEntry[];
}

/** v2: adds the plan / daily check-off / workout-session slices. */
interface StoreShapeV2 {
  v: 2;
  profile: Profile | null;
  goals: Goals | null;
  diary: DiaryEntry[];
  weights: WeightEntry[];
  plan: Plan | null;
  dayLogs: Record<string, DailyCheckoff>;
  workoutSessions: WorkoutSession[];
  updatedAt?: string;
}

/** v3: adds sleep, water and symptoms. */
export interface StoreShape {
  v: 3;
  profile: Profile | null;
  goals: Goals | null;
  diary: DiaryEntry[];
  weights: WeightEntry[];
  plan: Plan | null;
  /** Keyed by YYYY-MM-DD. */
  dayLogs: Record<string, DailyCheckoff>;
  workoutSessions: WorkoutSession[];
  sleep: SleepEntry[];
  water: WaterEntry[];
  symptoms: SymptomEntry[];
  /** Wall-clock of the last local write. */
  updatedAt?: string;
  /** When things changed, for merging. A version from before it drops it. */
  sync?: SyncNotes;
}

/** How long a first run waits before it creates a store.json that is not there.
 *  The account's own may still be on its way, and ConjureOS would let a new one
 *  replace it. Until then what is logged is on the device. */
const FIRST_FILE_AFTER_MS = 2 * 60_000;
/** Opening does not wait longer than this for the file when the device has a
 *  copy of its own to show. */
const OPEN_WAIT_MS = 1500;
/** How often an open app looks whether the file changed. Nothing tells an app
 *  that a sync brought a new one. */
const LOOK_EVERY_MS = 15_000;

const listeners = new Set<() => void>();

/** Hear when data from another device or tab arrived; returns the way to stop. */
export function onStoreArrived(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function tellArrived(): void {
  for (const fn of [...listeners]) fn();
}

/** Guarded access to `localStorage` — absent in SSR/tests, or throwing when a
 *  browser has storage disabled (private mode, blocked third-party storage). */
function localStore(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

/** This device's copy as it is stored, or null when absent/unreadable. */
function readLocal(): string | null {
  try {
    return localStore()?.getItem(LOCAL_KEY) || null;
  } catch {
    return null;
  }
}

/** Persist this device's copy. Returns whether it actually landed — a quota
 *  error or disabled storage must never THROW into a caller mid-save (see
 *  mutate(), which decides success from this and the file's), but the failure
 *  can no longer be silently swallowed. */
function writeLocal(text: string): boolean {
  const ls = localStore();
  if (!ls) return false;
  try {
    ls.setItem(LOCAL_KEY, text);
    return true;
  } catch {
    return false; // quota / disabled — store.json is the fallback
  }
}

/** The account's file as it is, or why there is none. Only a folder that was
 *  listed and does not hold it means there is no file: a failed read says
 *  nothing about what is there. */
async function readFile(): Promise<{ text: string } | "missing" | "failed"> {
  try {
    return { text: await vfs.read(STORE_PATH) };
  } catch {
    try {
      return (await vfs.ls("")).includes(STORE_PATH) ? "failed" : "missing";
    } catch {
      return "failed";
    }
  }
}

/** Changes whenever the file does; null when the host cannot say. */
async function fileMark(): Promise<string | null> {
  try {
    const stat = await window.__vfs?.stat?.(STORE_PATH);
    return stat ? `${stat.modifiedAt}:${stat.size}` : null;
  } catch {
    return null;
  }
}

const EMPTY: StoreShape = {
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
};

/**
 * Normalise whatever was on disk into the current StoreShape. A v1 document is
 * migrated by retaining its slices and synthesising empty v2 fields; anything
 * else (missing, corrupt, future version) resets to EMPTY.
 */
function migrate(loaded: unknown): StoreShape {
  if (!loaded || typeof loaded !== "object") return structuredClone(EMPTY);
  const doc = loaded as { v?: number };
  // Even a current-version document gets its collections normalised. Trusting
  // the shape wholesale means one truncated write, hand-edit or partial sync
  // turns every read into "Cannot read properties of undefined" — and the
  // fallback for a corrupt store is EMPTY, which would silently discard the
  // slices that ARE intact. Filling gaps keeps whatever survived.
  if (doc.v === 3) {
    const v3 = loaded as Partial<StoreShape>;
    return {
      v: 3,
      profile: v3.profile ?? null,
      goals: v3.goals ?? null,
      diary: Array.isArray(v3.diary) ? v3.diary : [],
      weights: Array.isArray(v3.weights) ? v3.weights : [],
      plan: v3.plan ?? null,
      dayLogs: v3.dayLogs && typeof v3.dayLogs === "object" ? v3.dayLogs : {},
      workoutSessions: Array.isArray(v3.workoutSessions) ? v3.workoutSessions : [],
      sleep: Array.isArray(v3.sleep) ? v3.sleep : [],
      water: Array.isArray(v3.water) ? v3.water : [],
      symptoms: Array.isArray(v3.symptoms) ? v3.symptoms : [],
      ...(v3.updatedAt ? { updatedAt: v3.updatedAt } : {}),
      ...(v3.sync && typeof v3.sync === "object" ? { sync: v3.sync } : {}),
    };
  }
  // v2 → v3 is purely additive: every existing slice is kept as-is and the
  // three new ones start empty. Losing a user's diary to a version bump would
  // be unforgivable, so this path never discards.
  if (doc.v === 2) {
    const v2 = loaded as Partial<StoreShapeV2>;
    return {
      v: 3,
      profile: v2.profile ?? null,
      goals: v2.goals ?? null,
      diary: Array.isArray(v2.diary) ? v2.diary : [],
      weights: Array.isArray(v2.weights) ? v2.weights : [],
      plan: v2.plan ?? null,
      dayLogs: v2.dayLogs && typeof v2.dayLogs === "object" ? v2.dayLogs : {},
      workoutSessions: Array.isArray(v2.workoutSessions) ? v2.workoutSessions : [],
      sleep: [],
      water: [],
      symptoms: [],
      ...(v2.updatedAt ? { updatedAt: v2.updatedAt } : {}),
    };
  }
  if (doc.v === 1) {
    const v1 = loaded as StoreShapeV1;
    return {
      ...structuredClone(EMPTY),
      profile: v1.profile ?? null,
      goals: v1.goals ?? null,
      diary: v1.diary ?? [],
      weights: v1.weights ?? [],
    };
  }
  return structuredClone(EMPTY);
}

/** A saved copy, or null for text this version cannot read: not JSON, or a
 *  version from the future. Never written over. */
function parseStore(text: string): StoreShape | null {
  try {
    const doc = JSON.parse(text) as { v?: unknown } | null;
    return doc && [1, 2, 3].includes(doc.v as number) ? migrate(doc) : null;
  } catch {
    return null;
  }
}

/** The row that matches, replaced in its list by a copy that may be edited. */
function editable<T>(rows: T[], match: (row: T) => boolean): T | undefined {
  const at = rows.findIndex(match);
  if (at < 0) return undefined;
  rows[at] = { ...rows[at]! };
  return rows[at];
}

/**
 * The default {@link Repository}: everything lives in one JSON blob held in
 * memory, in localStorage and in the app's VFS (see the top of the file), so a
 * fresh checkout runs end-to-end with zero configuration and no network.
 *
 * It is also the on-device store {@link SupabaseRepository} uses for the data
 * that has no server table (plans, check-offs, sessions, sleep, water, symptoms).
 * Reads are served from the in-memory copy; every mutation persists eagerly.
 */
export class MockRepository implements Repository {
  readonly kind = "mock" as const;
  private store: StoreShape = withNotes(EMPTY);
  /** `store` as it was last saved here; "" when it holds more than that. */
  private text = "";
  /** Whether localStorage has it. */
  private savedHere = false;
  /** The account's file as last read or written: all of it is in `store`. */
  private seen: string | null = null;
  private mark: string | null = null;
  /** Whether `store` holds something the file may not. */
  private unsent = true;
  private running: Promise<unknown> = Promise.resolve();
  private queued: Promise<boolean> | null = null;

  async init(): Promise<void> {
    const text = readLocal();
    const local = text ? parseStore(text) : null;
    if (local) {
      this.store = withNotes(local);
      this.text = text!;
      this.savedHere = true;
    }
    if (!this.store.sync!.since) {
      this.store.sync!.since = new Date().toISOString();
      this.keep();
    }
    const opened = this.look();
    await (local ? Promise.race([opened, new Promise((done) => setTimeout(done, OPEN_WAIT_MS))]) : opened);
    this.watch();
  }

  /** Save `store` on this device. */
  private keep(text = JSON.stringify(this.store)): void {
    this.text = text;
    this.savedHere = writeLocal(text);
  }

  /** Take in another copy. Returns whether it held anything new. */
  private takeIn(other: StoreShape): boolean {
    const merged = mergeStores(this.store, other);
    const news = !sameStore(merged, this.store);
    this.store = merged;
    if (news) this.text = "";
    return news;
  }

  /** Two tabs share one localStorage document with no coordination, so what
   *  another tab saved is taken in before this one changes anything. */
  private takeInLocal(): boolean {
    const text = readLocal();
    if (!text || text === this.text) return false;
    const other = parseStore(text);
    return other !== null && this.takeIn(other);
  }

  /**
   * Apply a mutation and persist it — the single path every mutator method
   * below goes through instead of poking `this.store` directly. `fn` gets a
   * copy whose lists it may change but whose rows it must replace, not edit:
   * what differs afterwards is what gets dated, for the merge. A list emptied
   * on purpose goes through clearRows, or other devices bring it back.
   *
   * It throws only when the change landed nowhere: not in localStorage and not
   * in the file. Silently resolving that was a bug, since callers reasonably
   * treat resolution as "this is saved".
   */
  private async mutate<T>(fn: (s: StoreShape, now: number) => T): Promise<T> {
    this.takeInLocal();
    const now = Date.now();
    const draft = draftOf(this.store);
    const result = fn(draft, now);
    noteChanges(this.store, draft, changeTime(this.store, now));
    draft.updatedAt = new Date(now).toISOString();
    this.store = draft;
    this.unsent = true;
    this.keep();
    const landed = this.savedHere;
    const sent = await this.syncFile();
    // No window at all is a test without a browser, where neither can work and
    // nothing is meant to last.
    if (!landed && !sent && typeof window !== "undefined") {
      throw new Error("MockRepository: failed to persist — both localStorage and store.json failed.");
    }
    return result;
  }

  /** Exchange with the account's file, one at a time. A call made while one
   *  waits its turn shares it. Returns whether the file has all we have. */
  private syncFile(): Promise<boolean> {
    if (this.queued) return this.queued;
    const next = this.running.then(() => {
      this.queued = null;
      return this.exchange();
    });
    this.queued = next;
    this.running = next.catch(() => undefined);
    return next;
  }

  private async exchange(): Promise<boolean> {
    const file = await readFile();
    // Everything from here to the write replaces localStorage.
    if (this.takeInLocal()) {
      this.unsent = true;
      tellArrived();
    }
    if (file === "failed") return false;
    if (file === "missing" || file.text === "") {
      if (isEmptyStore(this.store)) return true;
      const age = Date.now() - Date.parse(this.store.sync!.since!);
      if (file === "missing" && this.savedHere && age < FIRST_FILE_AFTER_MS) return false;
      this.unsent = true;
    } else if (file.text === this.text) {
      this.seen = file.text;
      this.unsent = false;
    } else if (file.text !== this.seen) {
      const theirs = parseStore(file.text);
      if (!theirs) return false;
      const news = this.takeIn(theirs);
      this.seen = file.text;
      this.unsent = !sameStore(this.store, theirs);
      // Kept as the file has it, so the next open sees at once that it is ours.
      if (!this.unsent) this.keep(file.text);
      if (news) tellArrived();
    }
    if (!this.unsent) return true;
    this.store = forgetOldDeletions(this.store, Date.now());
    this.keep();
    const text = this.text;
    this.unsent = false;
    try {
      await vfs.write(STORE_PATH, text);
      this.seen = text;
      return true;
    } catch {
      this.unsent = true;
      return false;
    }
  }

  /** Look for what other devices left: the file, and copies of it that lost to
   *  another device's save. Those go once the file holds what they did. Ones
   *  from before the merge are left alone, since what was deleted since then
   *  was not noted. */
  private async look(): Promise<void> {
    const since = Date.parse(this.store.sync!.since!);
    const names = (await vfs.ls("").catch(() => [])).filter((n) => Number(CONFLICT_COPY.exec(n)?.[1]) >= since);
    const taken: string[] = [];
    for (const name of names) {
      const text = await vfs.read(name).catch(() => "");
      const copy = text ? parseStore(text) : null;
      if (!copy) continue;
      taken.push(name);
      if (this.takeIn(copy)) {
        this.unsent = true;
        tellArrived();
      }
    }
    this.mark = await fileMark();
    if (!(await this.syncFile())) return;
    for (const name of taken) await vfs.rm(name).catch(() => undefined);
  }

  /** Keep up with other tabs and other devices while the app is open. */
  private watch(): void {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    window.addEventListener("storage", (e: StorageEvent) => {
      if (e.key === LOCAL_KEY && this.takeInLocal()) tellArrived();
    });
    if (typeof document === "undefined") return;
    const shown = () => document.visibilityState !== "hidden";
    const front = () => {
      if (shown()) void this.look();
    };
    document.addEventListener("visibilitychange", front);
    window.addEventListener("focus", front);
    window.addEventListener("pageshow", front);
    if (!isVfsAvailable()) return;
    setInterval(() => {
      if (shown()) void this.glance();
    }, LOOK_EVERY_MS);
  }

  /** Look again if the file changed, or if something here is still to be sent. */
  private async glance(): Promise<void> {
    const mark = await fileMark();
    if (!this.unsent && mark !== null && mark === this.mark) return;
    this.mark = mark;
    await this.syncFile();
  }

  async getProfile(): Promise<Profile | null> {
    return this.store.profile;
  }

  async saveProfile(profile: Profile): Promise<void> {
    // Never the agreement versions 1 and 2 of the AI agreement kept on the
    // profile. This version keeps it in a file of its own and never reads this
    // one, but an older version of the app still does, and callers save the
    // profile App read at startup, which carries whatever was there then: a
    // withdrawal dropped it, and a units change would put it back
    // (features/aiConsent.ts, ConjureOS #1163).
    const { aiJournalConsent: _legacy, ...rest } = profile;
    await this.mutate((s) => {
      s.profile = rest;
    });
  }

  async clearProfile(): Promise<void> {
    await this.mutate((s) => {
      s.profile = null;
    });
  }

  async getGoals(): Promise<Goals> {
    return this.store.goals ?? { ...DEFAULT_GOALS };
  }

  async saveGoals(goals: Goals): Promise<void> {
    await this.mutate((s) => {
      s.goals = goals;
    });
  }

  async clearGoals(): Promise<void> {
    await this.mutate((s) => {
      s.goals = null;
    });
  }

  async listDiary(date: string): Promise<DiaryEntry[]> {
    return this.store.diary
      .filter((e) => e.date === date)
      .sort((a, b) => a.loggedAt.localeCompare(b.loggedAt));
  }

  async getDiaryEntry(id: string): Promise<DiaryEntry | null> {
    return this.store.diary.find((e) => e.id === id) ?? null;
  }

  async addDiaryEntry(entry: NewDiaryEntry): Promise<DiaryEntry> {
    const full: DiaryEntry = { ...entry, id: newId(), loggedAt: new Date().toISOString() };
    return this.mutate((s) => {
      s.diary.push(full);
      return full;
    });
  }

  async updateDiaryEntry(
    id: string,
    patch: Partial<Pick<DiaryEntry, "quantity" | "meal" | "food">>,
  ): Promise<void> {
    await this.mutate((s) => {
      const e = editable(s.diary, (x) => x.id === id);
      if (!e) return;
      if (patch.quantity !== undefined) e.quantity = patch.quantity;
      if (patch.meal !== undefined) e.meal = patch.meal;
      if (patch.food !== undefined) e.food = patch.food;
    });
  }

  async removeDiaryEntry(id: string): Promise<void> {
    await this.mutate((s) => {
      s.diary = s.diary.filter((x) => x.id !== id);
    });
  }

  async listWeights(): Promise<WeightEntry[]> {
    return [...this.store.weights].sort((a, b) => b.date.localeCompare(a.date));
  }

  async upsertWeight(entry: WeightEntry): Promise<void> {
    await this.mutate((s) => {
      const existing = editable(s.weights, (w) => w.date === entry.date);
      if (existing) existing.weightKg = entry.weightKg;
      else s.weights.push(entry);
    });
  }

  async removeWeight(date: string): Promise<void> {
    await this.mutate((s) => {
      s.weights = s.weights.filter((w) => w.date !== date);
    });
  }

  async clearDiary(): Promise<void> {
    await this.mutate((s, now) => clearRows(s, now, "diary"));
  }

  async clearWeights(): Promise<void> {
    await this.mutate((s, now) => clearRows(s, now, "weights"));
  }

  async clearWorkoutHistory(): Promise<void> {
    await this.mutate((s, now) => clearRows(s, now, "workoutSessions", "dayLogs"));
  }

  async clearSleep(): Promise<void> {
    await this.mutate((s, now) => clearRows(s, now, "sleep"));
  }

  async clearWater(): Promise<void> {
    await this.mutate((s, now) => clearRows(s, now, "water"));
  }

  async clearSymptoms(): Promise<void> {
    await this.mutate((s, now) => clearRows(s, now, "symptoms"));
  }

  // ── Sleep, water & symptoms ────────────────────────────────────────
  //
  // All three are flat arrays filtered by `date`, matching how the diary
  // already works. Ranges are inclusive on both ends and compare the
  // YYYY-MM-DD strings directly, which sorts correctly because the format is
  // fixed-width — no Date parsing, no timezone to get wrong.

  async listSleep(date: string): Promise<SleepEntry[]> {
    return this.store.sleep.filter((e) => e.date === date);
  }

  async listSleepRange(from: string, to: string): Promise<SleepEntry[]> {
    return this.store.sleep
      .filter((e) => e.date >= from && e.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async saveSleep(entry: SleepEntry): Promise<void> {
    await this.mutate((s) => {
      const idx = s.sleep.findIndex((e) => e.id === entry.id);
      if (idx >= 0) s.sleep[idx] = entry;
      else s.sleep.push(entry);
    });
  }

  async removeSleep(id: string): Promise<void> {
    await this.mutate((s) => {
      s.sleep = s.sleep.filter((e) => e.id !== id);
    });
  }

  async listWater(date: string): Promise<WaterEntry[]> {
    return this.store.water
      .filter((e) => e.date === date)
      .sort((a, b) => a.loggedAt.localeCompare(b.loggedAt));
  }

  async listWaterRange(from: string, to: string): Promise<WaterEntry[]> {
    return this.store.water
      .filter((e) => e.date >= from && e.date <= to)
      .sort((a, b) => a.loggedAt.localeCompare(b.loggedAt));
  }

  async addWater(entry: NewWaterEntry): Promise<WaterEntry> {
    const stored: WaterEntry = {
      ...entry,
      id: newId(),
      loggedAt: entry.loggedAt ?? new Date().toISOString(),
    };
    return this.mutate((s) => {
      s.water.push(stored);
      return stored;
    });
  }

  async updateWater(id: string, patch: Partial<Pick<WaterEntry, "ml" | "loggedAt">>): Promise<void> {
    await this.mutate((s) => {
      const idx = s.water.findIndex((e) => e.id === id);
      if (idx < 0) return;
      s.water[idx] = { ...s.water[idx]!, ...patch };
    });
  }

  async removeWater(id: string): Promise<void> {
    await this.mutate((s) => {
      s.water = s.water.filter((e) => e.id !== id);
    });
  }

  async listSymptoms(date: string): Promise<SymptomEntry[]> {
    return this.store.symptoms
      .filter((e) => e.date === date)
      .sort((a, b) => a.loggedAt.localeCompare(b.loggedAt));
  }

  async listSymptomsRange(from: string, to: string): Promise<SymptomEntry[]> {
    return this.store.symptoms
      .filter((e) => e.date >= from && e.date <= to)
      .sort((a, b) => a.loggedAt.localeCompare(b.loggedAt));
  }

  async addSymptom(entry: NewSymptomEntry): Promise<SymptomEntry> {
    const stored: SymptomEntry = {
      ...entry,
      id: newId(),
      loggedAt: entry.loggedAt ?? new Date().toISOString(),
    };
    return this.mutate((s) => {
      s.symptoms.push(stored);
      return stored;
    });
  }

  async updateSymptom(
    id: string,
    patch: Partial<Pick<SymptomEntry, "label" | "severity" | "note" | "loggedAt">>,
  ): Promise<void> {
    await this.mutate((s) => {
      const idx = s.symptoms.findIndex((e) => e.id === id);
      if (idx < 0) return;
      const next = { ...s.symptoms[idx]!, ...patch };
      // An explicitly cleared severity/note must actually go away, not linger as
      // a stale value the user can no longer see.
      if (patch.severity === undefined && "severity" in patch) delete next.severity;
      if (patch.note === undefined && "note" in patch) delete next.note;
      s.symptoms[idx] = next;
    });
  }

  async removeSymptom(id: string): Promise<void> {
    await this.mutate((s) => {
      s.symptoms = s.symptoms.filter((e) => e.id !== id);
    });
  }

  // ── v2: plans + daily check-off + exercise entries ──────────────────

  async getPlan(): Promise<Plan | null> {
    return this.store.plan;
  }

  async savePlan(plan: Plan): Promise<void> {
    await this.mutate((s) => {
      s.plan = plan;
    });
  }

  async clearPlan(): Promise<void> {
    await this.mutate((s) => {
      s.plan = null;
    });
  }

  async getDayLog(date: string): Promise<DailyCheckoff | null> {
    return this.store.dayLogs[date] ?? null;
  }

  async saveDayLog(date: string, patch: DayLogPatch): Promise<void> {
    await this.mutate((s) => {
      const current = s.dayLogs[date] ?? { date, goalsCompleted: [] };
      s.dayLogs[date] = { ...current, ...patch, date };
    });
  }

  async markCheckoff(goalId: string, date: string, done: boolean): Promise<void> {
    await this.mutate((s) => {
      const current = s.dayLogs[date] ?? { date, goalsCompleted: [] };
      const set = new Set(current.goalsCompleted);
      if (done) set.add(goalId);
      else set.delete(goalId);
      s.dayLogs[date] = { ...current, date, goalsCompleted: [...set] };
    });
  }

  async listWorkoutSessions(limit?: number): Promise<WorkoutSession[]> {
    const sorted = [...this.store.workoutSessions].sort((a, b) =>
      b.completedAt.localeCompare(a.completedAt),
    );
    return limit != null ? sorted.slice(0, limit) : sorted;
  }

  async saveWorkoutSession(session: WorkoutSession): Promise<void> {
    await this.mutate((s) => {
      const idx = s.workoutSessions.findIndex((w) => w.id === session.id);
      if (idx >= 0) s.workoutSessions[idx] = session;
      else s.workoutSessions.push(session);
    });
  }

  async removeWorkoutSession(id: string): Promise<void> {
    await this.mutate((s) => {
      s.workoutSessions = s.workoutSessions.filter((w) => w.id !== id);
    });
  }
}
