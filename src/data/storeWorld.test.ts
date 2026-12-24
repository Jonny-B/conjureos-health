/**
 * Random histories of one account on two or three devices (bug hunt D8, Health
 * H2 and Fitness F10). The real store runs in every tab of every device, over a
 * model of how ConjureOS syncs files, in virtual time. Afterwards every device
 * must hold the same, and all of it must be what the people did last. The same
 * file in Conjure Health and Conjure Fitness.
 *
 * One history again, step by step: STORE_WORLD="plans 17" npx vitest run storeWorld
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Plan, Profile } from "../types";
import { DEFAULT_PROFILE, SAFETY_OUTLIVES_PLAN } from "../types";
import { type Answers, answersOn, changeAnswers, joinAnswers } from "./mergeStores";
import { MockRepository, type StoreShape } from "./mockRepository";

// No Node types in this project: loaded without naming them to the compiler.
const hooks = "node:async_hooks";
const { AsyncLocalStorage } = (await import(/* @vite-ignore */ hooks)) as {
  AsyncLocalStorage: new () => { run<T>(tab: Tab | undefined, fn: () => T): T; getStore(): Tab | undefined };
};
const nextTurn = (globalThis as unknown as { setImmediate: (fn: () => void) => void }).setImmediate;
const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = "2026-12-01";
const STORE = "store.json";
const CONSENT = "health-consent.json";
const LOCAL = "conjure-fitness:store:v2";

/** Which tab the code now running belongs to, through every await; none for
 *  ConjureOS, which goes on when a tab closes. */
const here = new AsyncLocalStorage();
let world: World;

interface Tab {
  dev: Device;
  dead: boolean;
  ready: boolean;
  repo: MockRepository;
  handlers: Map<string, ((e: unknown) => void)[]>;
  window: object;
  document: object;
  given: () => void;
  /** The safety check as it stands open here, since before other answers came. */
  open?: { plan?: string; answers: Answers | undefined };
}

/** Virtual time, chance, and the account's files. */
class World {
  now = Date.parse(`${DAY}T08:00:00Z`);
  private queue: { at: number; n: number; fn: () => void }[] = [];
  private n = 0;
  cloud = new Map<string, { text: string | null; version: number; at: number }>();
  devices: Device[] = [];
  /** Entries in the account's file, but for what a device wrote over that had an
   *  earlier file: ConjureOS sends without looking, and that is its to prevent.
   *  Not to make a file while the account's may be on its way is the store's. */
  reached = new Set<string>();

  constructor(private seed: number, readonly say: (...what: unknown[]) => void) {}

  chance(): number {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  between = (a: number, b: number): number => a + this.chance() * (b - a);
  pick = <T>(list: T[]): T | undefined => list[Math.floor(this.chance() * list.length)];

  /** Later, unless the tab that asked is closed by then. */
  at(ms: number, fn: () => void): void {
    const tab = here.getStore();
    this.queue.push({ at: this.now + ms, n: this.n++, fn: tab ? () => void (tab.dead || here.run(tab, fn)) : fn });
  }
  wait = (ms: number): Promise<void> => new Promise((done) => this.at(ms, done));

  async run(ms: number): Promise<void> {
    const until = this.now + ms;
    await new Promise<void>(nextTurn);
    for (;;) {
      let next = -1;
      this.queue.forEach((e, i) => {
        const best = this.queue[next];
        if (e.at <= until && (!best || e.at < best.at || (e.at === best.at && e.n < best.n))) next = i;
      });
      if (next < 0) break;
      const [e] = this.queue.splice(next, 1);
      this.now = Math.max(this.now, e!.at);
      e!.fn();
      await new Promise<void>(nextTurn);
    }
    this.now = until;
  }

  put(path: string, text: string | null, seen: number | undefined): number {
    const was = this.cloud.get(path);
    if (path === STORE) {
      const now = text === null ? [] : idsIn(text);
      if (was?.text && seen !== undefined && was.version !== seen) for (const id of idsIn(was.text)) this.reached.delete(id);
      for (const id of now) this.reached.add(id);
    }
    const version = this.n++;
    this.cloud.set(path, { text, version, at: this.now });
    return version;
  }
}

/** What a tab holds now. */
const storeOf = (tab: Tab): StoreShape => (tab.repo as unknown as { store: StoreShape }).store;
const idsIn = (text: string): string[] => {
  const s = JSON.parse(text) as StoreShape;
  return [...s.water, ...s.sleep].map((r) => r.id);
};
/** The same for the same content, whatever its order. */
const sorted = (x: unknown): unknown =>
  Array.isArray(x)
    ? x.map(sorted).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1))
    : x && typeof x === "object"
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]))
      : x;
const contentOf = (text: string | null | undefined): string[] => {
  if (!text) return [];
  const s = JSON.parse(text) as StoreShape;
  return [...s.water, ...s.sleep, ...s.weights, s.plan, s.profile, s.goals, s.sync?.answers].filter(Boolean).map((x) => JSON.stringify(sorted(x)));
};

class Device {
  files = new Map<string, { text: string | null; at: number; dirty: boolean; seen?: number }>();
  storage = new Map<string, string>();
  tabs: Tab[] = [];
  online = true;
  visible = true;
  gone = false;
  /** Every file operation may fail. */
  flaky = false;
  /** How long the first files take to arrive. */
  slow = 0;
  private pulling = false;
  private sending = false;
  /** Since when the agreement is withdrawn here. */
  withdrawn = 0;
  /** Where its owner did something last, and when. */
  acted: { tab: Tab; at: number } | null = null;

  constructor(readonly name: string, readonly clock: number, readonly live: boolean) {
    world.devices.push(this);
    this.poll();
  }

  // ── ConjureOS ──
  /** Send what changed, two seconds after the last change. It does not look
   *  whether the account has a version this device has not seen. */
  private send(): void {
    if (this.sending || this.gone) return;
    this.sending = true;
    here.run(undefined, () => world.at(2 * SEC, async () => {
      this.sending = false;
      for (const [path, f] of this.files) {
        if (!f.dirty || !this.online || this.gone) continue;
        const { text } = f;
        await world.wait(world.between(60, 600));
        if (!this.online || this.gone) return;
        if (world.cloud.get(path)?.text !== text) f.seen = world.put(path, text, f.seen);
        else f.seen = world.cloud.get(path)!.version;
        world.say(this.name, "sent", path);
        if (this.files.get(path)?.text === text) f.dirty = false;
        for (const d of world.devices) if (d !== this && d.live) world.at(world.between(100, 800), () => void d.fetch());
      }
      if ([...this.files.values()].some((f) => f.dirty)) world.at(10 * SEC, () => this.send());
    }));
  }

  /** One that is not told of changes looks every minute it is in front. */
  private poll(): void {
    here.run(undefined, () =>
      world.at(MIN, () => {
        if (this.visible) void this.fetch();
        if (!this.gone) this.poll();
      }),
    );
  }

  /** Fetch what changed. Changed here too: the later one stands, the other is
   *  kept beside it. */
  async fetch(): Promise<void> {
    if (this.pulling) return;
    this.pulling = true;
    await world.wait(world.between(80, 500) + this.slow);
    for (const [path, row] of [...world.cloud]) {
      if (!this.online || this.gone) break;
      const f = this.files.get(path);
      if (f?.seen === row.version) continue;
      if (!f && row.text === null) continue;
      if (f?.dirty && f.text !== row.text) {
        const mineStands = row.at < f.at;
        const loser = mineStands ? row.text : f.text;
        if (loser !== null && path !== CONSENT) this.files.set(`${path}.conflict.${this.time()}`, { text: loser, at: this.time(), dirty: true });
        world.say(this.name, "both changed", path, mineStands ? "mine stands" : "theirs stands");
        if (mineStands) {
          f.seen = row.version;
          continue;
        }
      }
      this.files.set(path, { text: row.text, at: this.time(), dirty: false, seen: row.version });
      world.say(this.name, "fetched", path);
    }
    this.pulling = false;
    if ([...this.files.values()].some((f) => f.dirty)) this.send();
  }

  time = (): number => Math.floor(world.now) + this.clock;

  // ── the app ──
  agreed(): boolean {
    return JSON.parse(this.files.get(CONSENT)?.text ?? "null") === "yes";
  }
  agree(yes: boolean): void {
    this.withdrawn = yes ? 0 : world.now;
    this.files.set(CONSENT, { ...this.files.get(CONSENT), text: yes ? '"yes"' : "null", at: this.time(), dirty: true });
    this.send();
    if (yes) for (const tab of this.tabs) here.run(tab, tab.given);
  }

  private vfs() {
    const op = <T>(fn: () => T): Promise<T> =>
      new Promise((ok, no) => {
        const fails = this.flaky && world.chance() < 0.25;
        world.at(world.between(1, 30), () => {
          // One that timed out may have been done all the same.
          if (fails && world.chance() < 0.7) return no(new Error("timed out"));
          try {
            const answer = fn();
            if (fails) no(new Error("timed out"));
            else ok(answer);
          } catch (err) {
            no(err);
          }
        });
      });
    const text = (p: string): string => {
      const f = this.files.get(p);
      if (!f || f.text === null) throw new Error(`no file ${p}`);
      return f.text;
    };
    return {
      read: (p: string) => op(() => text(p)),
      write: (p: string, t: string) => {
        if (!this.agreed() && this.withdrawn && world.now - this.withdrawn > SEC) {
          const had = contentOf(this.files.get(p)?.text);
          if (contentOf(t).some((x) => !had.includes(x))) problems.push(`${this.name} wrote health data to ${p} after a withdrawal`);
        }
        return op(() => {
          this.files.set(p, { ...this.files.get(p), text: t, at: this.time(), dirty: true });
          world.say(this.name, "writes", p);
          this.send();
        });
      },
      exists: (p: string) => op(() => this.files.has(p)),
      ls: () => op(() => [...this.files].filter(([, f]) => f.text !== null).map(([p]) => p)),
      mkdir: () => op(() => {}),
      rm: (p: string) =>
        op(() => {
          text(p);
          this.files.set(p, { ...this.files.get(p), text: null, at: this.time(), dirty: true });
          this.send();
        }),
      stat: (p: string) => op(() => ({ size: text(p).length, modifiedAt: new Date(this.files.get(p)!.at).toISOString() })),
    };
  }

  open(): void {
    if (this.gone) return;
    const handlers: Tab["handlers"] = new Map();
    const addEventListener = (type: string, fn: () => void) => void handlers.set(type, [...(handlers.get(type) ?? []), fn]);
    const dev = this;
    const localStorage = {
      getItem: (k: string) => dev.storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (dev.withdrawn && !dev.agreed() && world.now - dev.withdrawn > SEC && k === LOCAL) {
          const had = contentOf(dev.storage.get(k));
          if (contentOf(v).some((x) => !had.includes(x))) problems.push(`${dev.name} took in health data after a withdrawal`);
        }
        dev.storage.set(k, v);
        for (const other of dev.tabs) if (other !== tab) here.run(other, () => world.at(2, () => dev.tell(other, "storage", { key: k })));
      },
      removeItem: (k: string) => void dev.storage.delete(k),
    };
    const tab: Tab = {
      dev, dead: false, ready: false, handlers, given: () => {},
      window: { localStorage, addEventListener, __vfs: this.vfs() },
      document: { get visibilityState() { return dev.visible ? "visible" : "hidden"; }, addEventListener },
      repo: new MockRepository({ holds: async () => (await world.wait(5), dev.agreed()), onGiven: (fn) => void (tab.given = fn) }),
    };
    this.tabs.push(tab);
    world.say(this.name, "opens");
    // The agreement is asked for before anything else is shown.
    if (!this.withdrawn && !this.files.get(CONSENT)) this.agree(true);
    here.run(tab, () => void tab.repo.init().then(() => (tab.ready = true)));
  }
  close(tab = world.pick(this.tabs)): void {
    if (!tab) return;
    tab.dead = true;
    this.tabs = this.tabs.filter((t) => t !== tab);
    world.say(this.name, "closes");
  }
  tell(tab: Tab, type: string, e: unknown = {}): void {
    if (!tab.dead) here.run(tab, () => tab.handlers.get(type)?.forEach((fn) => fn(e)));
  }
  front(): void {
    this.visible = true;
    for (const tab of this.tabs) for (const type of ["visibilitychange", "focus"]) this.tell(tab, type);
    void this.fetch();
  }
}

/** The safety check's questions, and what is answered to one. */
const QUESTIONS = ["pregnant", "cardiacFlag", "knee", "back"] as const;
const says = (s: Answers | undefined, q: (typeof QUESTIONS)[number]): boolean => (q === "knee" || q === "back" ? !!s?.injuries?.includes(q) : !!s?.[q]);
const bandOf = (age: number): string => (age < 18 ? "under_18" : age < 40 ? "18_39" : age < 60 ? "40_59" : "60_plus");
/** The answers in force: on the plan, and in Conjure Health with the profile. */
function inForce(s: StoreShape): Answers | undefined {
  const onPlan = answersOn(s.plan as { safety?: Answers; createdAt?: string } | null);
  return SAFETY_OUTLIVES_PLAN ? joinAnswers(onPlan, (s.profile as { safety?: Answers } | null)?.safety) : onPlan;
}
/** With those that wait for the next plan, in Conjure Fitness. */
const known = (s: StoreShape): Answers | undefined => joinAnswers(inForce(s), s.sync?.answers);
/** When the answer to a question was given. */
const givenAt = (s: Answers | undefined, q: (typeof QUESTIONS)[number]): string => s?.times?.[q === "knee" || q === "back" ? `injury:${q}` : q] ?? "";

/** One thing someone did to `what`; `v` is what it is from then on, null for gone. */
interface Did {
  what: string;
  v: unknown;
  at: number;
  dev: Device;
  /** A clear: the entries as that device had them, which go whatever the clocks say. */
  saw?: string[];
  /** A safety answer: when it was given, as the store has it. Of a plan ended, the
   *  yes that went with it: one that device had not heard was not taken back. */
  given?: string;
}

interface Row {
  devices?: number;
  clocks?: number;
  flaky?: boolean;
  /** Less time than usual between one thing and the next. */
  hurry?: number;
  /** How much likelier than usual each thing is. */
  more: Partial<Record<keyof typeof USUAL, number>>;
  /** One more device joins late: its files are slow, and units come first. */
  joins?: boolean;
}
const USUAL = {
  log: 20, edit: 6, remove: 6, clear: 2, weight: 4, goals: 2, tick: 5, override: 4, plan: 1, endPlan: 0.5, workout: 2, planEdit: 1,
  units: 1, body: 1, age: 1, answer: 1, look: 1, reload: 5, tab: 2, close: 3, offline: 4, online: 7, back: 5, front: 8, flaky: 2, lose: 0, withdraw: 0, agree: 0,
};

let problems: string[] = [];

async function play(row: Row, seed: number, say: (...what: unknown[]) => void = () => {}): Promise<string[]> {
  problems = [];
  world = new World(seed, (...what) => say(new Date(world.now).toISOString().slice(11, 23), ...what));
  const { between, pick } = world;
  // As far as two clocks can be apart, and changes are dated by the millisecond.
  const tolerance = 2 * (row.clocks ?? 0) + 1;
  const did: Did[] = [];
  let nth = 0;
  for (let i = 0; i < (row.devices ?? 2 + Math.round(world.chance())); i++) {
    const dev = new Device(`D${i}`, Math.round(between(-1, 1) * (row.clocks ?? 0)), world.chance() < 0.6);
    void dev.fetch();
    world.at(i && between(0, 10 * MIN), () => dev.open());
  }
  await world.run(100);

  const weights = Object.entries({ ...USUAL, ...row.more }) as [keyof typeof USUAL, number][];
  const total = weights.reduce((n, [, w]) => n + w, 0);
  const steps = 10 + Math.floor(between(0, 25));
  const joinsAt = row.joins ? Math.floor(between(steps / 2, steps)) : -1;
  for (let i = 0; i < steps; i++) {
    await world.run(pick([1, between(0, 5 * SEC), between(0, MIN), between(0, 6 * MIN), between(0, 30 * MIN)])! * (row.hurry ?? 1));
    let x = between(0, total);
    const drawn = weights.find(([, w]) => (x -= w) < 0)![0];
    const other = pick(world.devices)!;
    const joins = i === joinsAt;
    const act = joins ? "units" : drawn;
    const dev = joins ? new Device("late", 0, true) : other;
    if (joins) {
      dev.slow = between(MIN / 2, 1.5 * MIN);
      void dev.fetch();
      dev.open();
      await world.run(MIN / 2);
    }
    if (dev.gone) continue;
    // Nobody goes from one tab to another faster than one hears of the other.
    const busy = dev.acted && world.now - dev.acted.at < 100;
    const tab = pick(dev.tabs.filter((t) => t.ready && (!busy || t === dev.acted!.tab)));
    world.say("--", dev.name, act);
    // ── what a device or its owner does ──
    if (act === "reload" || act === "close") dev.close();
    if (act === "reload" || (act === "tab" && dev.tabs.length < 2)) dev.open();
    if (act === "offline" || act === "online") dev.online = act === "online";
    if (act === "back") {
      dev.visible = false;
      for (const t of dev.tabs) dev.tell(t, "visibilitychange");
    }
    if (act === "front") {
      dev.front();
      if (!dev.tabs.length) dev.open();
    }
    if (act === "flaky") dev.flaky = !!row.flaky && !dev.flaky;
    if (act === "withdraw" && dev.agreed()) dev.agree(false);
    if (act === "agree" && !dev.agreed()) dev.agree(true);
    if (act === "lose" && world.devices.filter((d) => !d.gone).length > 1) {
      dev.gone = true;
      for (const t of [...dev.tabs]) dev.close(t);
    }
    // ── what someone does in the app: behind the agreement screen, only clears ──
    if (!tab || !dev.visible || (!dev.agreed() && act !== "clear" && act !== "endPlan")) continue;
    const { repo } = tab;
    dev.acted = { tab, at: world.now };
    const s = storeOf(tab);
    const v = ++nth;
    const note = (what: string, to: unknown = v, saw?: string[]) => void did.push({ what, v: to, at: world.now, dev, saw });
    const save = (p: Promise<unknown>) => void p.catch(() => problems.push(`${dev.name} could not save`));
    const list = world.chance() < 0.5 ? "water" : "sleep";
    const entry = pick<{ id: string }>(s[list]);
    const profile: Profile = s.profile ?? ({ ...DEFAULT_PROFILE, placeholderStats: true } as Profile);
    const saveProfile = (over: object) => {
      const next = { ...profile, ...over } as Profile;
      const real = !next.placeholderStats;
      if (!("units" in over)) note("profile", { real, weightKg: next.weightKg });
      save(repo.saveProfile(next));
    };
    const { plan } = s;
    // Before other answers came, sometimes, if it is for the same plan.
    const open = world.chance() < 0.5 && tab.open && tab.open.plan === plan?.id ? tab.open.answers : inForce(s);
    const savePlan = (to: Plan) => {
      note(`plan ${to.id}`, to.endDate);
      save(repo.savePlan(to));
    };
    here.run(tab, () => {
      if (act === "log" && list === "water") {
        save(repo.addWater({ date: DAY, ml: v }));
        note(`water ${storeOf(tab).water.at(-1)!.id}`);
      } else if (act === "log") {
        note(`sleep s${v}`);
        save(repo.saveSleep({ id: `s${v}`, date: DAY, quality: v } as never));
      } else if (act === "edit" && entry) {
        note(`${list} ${entry.id}`);
        save(list === "water" ? repo.updateWater(entry.id, { ml: v }) : repo.saveSleep({ ...entry, quality: v } as never));
      } else if (act === "remove" && entry) {
        note(`${list} ${entry.id}`, null);
        save(list === "water" ? repo.removeWater(entry.id) : repo.removeSleep(entry.id));
      } else if (act === "clear") {
        const had = s[list].map((r) => r.id);
        note(`${list} *`, null, s[list].map((r) => `${r.id} ${(r as { ml?: number }).ml ?? (r as { quality?: number }).quality}`));
        const cleared = list === "water" ? repo.clearWater() : repo.clearSleep();
        save(cleared);
        // "Cleared" is only said once the account's file is without them.
        void cleared.then(() => repo.deletionsReachedAccount()).then((reached) => {
          const file = dev.files.get("store.json")?.text;
          if (reached && file && had.some((id) => file.includes(`"id":"${id}"`))) problems.push(`${dev.name} said ${list} was gone from the account`);
        });
      } else if (act === "weight") {
        const date = `2026-11-1${v % 4}`;
        note(`weights ${date}`);
        save(repo.upsertWeight({ date, weightKg: v }));
      } else if (act === "goals") {
        note("goals");
        save(repo.saveGoals({ calories: v, protein: 1, carbs: 1, fat: 1 }));
      } else if (act === "tick") {
        const done = !s.dayLogs[DAY]?.goalsCompleted.includes(`g${v % 3}`);
        note(`tick g${v % 3}`, done);
        save(repo.markCheckoff(`g${v % 3}`, DAY, done));
      } else if (act === "override") {
        note(`override o${v % 3}`);
        save(repo.saveDayLog(DAY, { wearableKcalOverrides: { ...s.dayLogs[DAY]?.wearableKcalOverrides, [`o${v % 3}`]: v } }));
      } else if (act === "plan") {
        note("plan", `p${v}`);
        savePlan({
          id: `p${v}`, goals: [], endDate: `${v}`, createdAt: new Date(dev.time()).toISOString(),
          program: { workouts: [{ id: "a" }, { id: "b" }], benchmarks: [] },
        } as unknown as Plan);
      } else if (act === "endPlan") {
        note("plan", null);
        // The answers outlive it in Conjure Health, and go with it in Fitness.
        if (!SAFETY_OUTLIVES_PLAN) for (const q of QUESTIONS) note(`deletes ${q}`, null), (did.at(-1)!.given = givenAt(known(s), q));
        else if (plan && inForce(s)) save(repo.saveProfile({ ...profile, safety: inForce(s) } as Profile));
        save(repo.clearPlan());
      } else if (act === "planEdit" && plan) savePlan({ ...plan, endDate: `${v}`, safety: open } as unknown as Plan);
      else if (act === "workout" && plan) {
        type Program = { workouts: { id: string; completedAt?: string }[] };
        const w = v % 2;
        const { workouts, ...rest } = (plan as unknown as { program: Program }).program;
        const done = workouts[w]!.completedAt ? undefined : new Date(dev.time()).toISOString();
        note(`workout ${plan.id} ${w}`, !!done);
        const program = { ...rest, workouts: workouts.map((x, k) => (k === w ? { id: x.id, ...(done ? { completedAt: done } : {}) } : x)) };
        savePlan({ ...plan, program } as unknown as Plan);
      } else if (act === "look") tab.open = { plan: plan?.id, answers: inForce(s) };
      else if (act === "answer" && (plan || SAFETY_OUTLIVES_PLAN)) {
        const q = pick([...QUESTIONS])!;
        const now = !says(open, q);
        const edited: Answers = q === "knee" || q === "back" ? { ...open, injuries: [...(open?.injuries ?? []).filter((r) => r !== q), ...(now ? [q] : [])] } : { ...open, [q]: now };
        const safety = changeAnswers(inForce(s), open ?? null, edited, dev.time());
        note(`says ${q}`, now);
        const said = did.at(-1)!;
        if (plan) savePlan({ ...plan, safety } as unknown as Plan);
        else save(repo.saveProfile({ ...profile, safety } as Profile));
        said.given = givenAt(inForce(storeOf(tab)), q);
      } else if (act === "units") {
        const units = profile.units === "metric" ? "imperial" : "metric";
        note("units", units);
        saveProfile({ units });
      } else if (act === "body") saveProfile({ weightKg: 40 + v, heightCm: 180, placeholderStats: undefined });
      else if (act === "age") {
        const was = (profile as { safety?: Answers }).safety;
        const age = 10 + v;
        note("age", age);
        save(repo.saveProfile({ ...profile, age, safety: changeAnswers(was, was ?? null, { ...was, ageBand: bandOf(age), ageGiven: true }, dev.time(), ["ageBand"]) } as unknown as Profile));
      }
    });
  }

  // Everyone who is left comes back, online and agreeing, one after another.
  await world.run(20 * SEC);
  const left = world.devices.filter((d) => !d.gone);
  for (const d of left) Object.assign(d, { online: true, flaky: false, slow: 0 });
  await world.run(5 * SEC);
  for (const d of left) {
    d.front();
    if (!d.tabs.length) d.open();
    await world.run(5 * SEC);
    if (!d.agreed()) d.agree(true);
  }
  const plain = (d: Device) => {
    const { updatedAt: _u, sync: _s, ...rest } = storeOf(d.tabs[0]!);
    return JSON.stringify(sorted(rest));
  };
  const beside = () => [...world.cloud].filter(([p, f]) => p !== STORE && p !== CONSENT && f.text !== null).map(([p]) => p);
  for (let round = 0; round < 15 && (round < 5 || beside().length > 0 || left.some((d) => plain(d) !== plain(left[0]!))); round++) {
    for (const d of left) d.front();
    await world.run(35 * SEC);
  }
  if (left.some((d) => plain(d) !== plain(left[0]!))) problems.push(`devices differ:\n${left.map(plain).join("\n")}`);
  const versions = () => [...world.cloud.values()].map((f) => f.version).join();
  const before = versions();
  for (let i = 0; i < 3; i++) {
    for (const d of left) d.front();
    await world.run(MIN);
  }
  if (versions() !== before) problems.push("still writing with nothing to say");
  if (beside().length) problems.push(`left beside the file: ${beside().join()}`);
  judge(storeOf(left[0]!.tabs[0]!), did, tolerance);
  for (const d of left) for (const t of [...d.tabs]) d.close(t);
  return problems;
}

/** What is there must be what somebody did last, as far as the clocks tell. */
function judge(s: StoreShape, did: Did[], tolerance: number): void {
  const check = (what: string, has: unknown, all: Did[], before: unknown = null) => {
    const staying = all.filter((e) => !e.dev.gone);
    const from = Math.max(0, ...staying.map((e) => e.at)) - tolerance;
    // What a device that never came back did may have stayed on it.
    const last = all.filter((e) => e.at >= from);
    if (!staying.length) last.push({ what, v: before, at: 0, dev: all[0]!.dev });
    if (!last.some((e) => JSON.stringify(e.v) === JSON.stringify(has ?? null))) {
      const story = all.map((e) => `${e.dev.name} ${new Date(e.at).toISOString().slice(11, 23)} ${JSON.stringify(e.v)}`);
      problems.push(`${what} is ${JSON.stringify(has)} after: ${story.join(", ")}`);
    }
  };
  const of = (what: string) => did.filter((e) => e.what === what);
  const whats = [...new Set(did.map((e) => e.what))];

  for (const [list, field] of [["water", "ml"], ["sleep", "quality"], ["weights", "weightKg"]] as const) {
    const rows = new Map((s[list] as unknown as Record<string, unknown>[]).map((r) => [(list === "weights" ? r.date : r.id) as string, r[field]]));
    const clears = of(`${list} *`);
    for (const what of whats.filter((w) => w.startsWith(`${list} `) && !w.endsWith("*"))) {
      const id = what.slice(list.length + 1);
      const all = [...of(what), ...clears].sort((a, b) => a.at - b.at);
      const writes = all.filter((e) => e.v !== null);
      // Made or changed just before a clear that did not know of it, it may stay.
      const excused = clears.filter((c) => writes.some((e) => !c.saw!.includes(`${id} ${e.v}`) && e.at < c.at && e.at > c.at - 5 * MIN - tolerance));
      const has = rows.get(id);
      check(what, has, has === undefined ? all : all.filter((e) => !excused.includes(e)));
      if (has === undefined && world.reached.has(id) && all.every((e) => e.v !== null)) problems.push(`${what} was in the account and is gone`);
    }
  }
  if (of("goals").length) check("goals", s.goals?.calories, of("goals"));
  const day = s.dayLogs[DAY];
  for (const what of whats) {
    const key = what.split(" ")[1]!;
    if (what.startsWith("tick ")) check(what, !!day?.goalsCompleted.includes(key), of(what), false);
    if (what.startsWith("override ")) check(what, day?.wearableKcalOverrides?.[key], of(what));
  }
  if (of("plan").length) check("plan", s.plan?.id, of("plan"));
  if (s.plan) {
    const { id, program } = s.plan as unknown as { id: string; program: { workouts: { completedAt?: string }[] } };
    check(`plan ${id}`, s.plan.endDate, of(`plan ${id}`));
    program.workouts.forEach((w, i) => {
      const what = `workout ${id} ${i}`;
      if (of(what).length) check(what, !!w.completedAt, of(what), false);
    });
  }
  if (of("units").length) check("units", s.profile?.units ?? DEFAULT_PROFILE.units, of("units"), DEFAULT_PROFILE.units);
  for (const q of QUESTIONS) {
    const deleted = of(`deletes ${q}`).reduce((last, e) => (e.given! > last ? e.given! : last), "");
    const said = of(`says ${q}`);
    const all = said.map((e) => (e.given! > deleted ? e : { ...e, v: false }));
    if (!all.length) continue;
    // A device that had not heard of the end may have taken a deleted one along to
    // the plan that stands.
    check(`says ${q}`, says(known(s), q), s.plan ? [...said, ...all] : all, false);
    // However far apart the clocks are: a yes nobody answered after, and nobody deleted.
    const last = all.reduce((a, b) => (b.given! > a.given! ? b : a));
    if (last.v && !last.dev.gone && !says(known(s), q)) problems.push(`the yes to ${q} of ${last.given} is lost`);
  }
  if (of("age").length) {
    check("age", s.profile?.age, of("age"), DEFAULT_PROFILE.age);
    const { ageBand } = (s.profile as { safety?: Answers } | null)?.safety ?? {};
    if (ageBand !== bandOf(s.profile!.age)) problems.push(`the age ${s.profile!.age} is not the one answered, ${ageBand}`);
  }
  // Body numbers somebody gave stand over none, whenever that was.
  const given = of("profile").filter((e) => (e.v as { real: boolean }).real).map((e) => ({ ...e, v: (e.v as { weightKg: number }).weightKg }));
  if (given.length) check("weight on the profile", s.profile?.placeholderStats ? undefined : s.profile?.weightKg, given);
}

const ENDED: Row["more"] = { plan: 8, endPlan: 6, answer: 24, look: 12, planEdit: 10, offline: 8, log: 0, edit: 0, remove: 0 };
const ROWS: Record<string, Row> = {
  "devices that go offline, close and come back": { more: {} },
  "failing reads and writes, clocks three minutes apart": { clocks: 3 * MIN, flaky: true, more: {} },
  "a device that never returns": { devices: 3, joins: true, more: { lose: 5, offline: 0, back: 0 } },
  "two tabs": { devices: 2, flaky: true, hurry: 0.1, more: { tab: 14, close: 8, reload: 8, flaky: 8 } },
  plans: { more: { plan: 6, endPlan: 3, workout: 16, planEdit: 5, log: 5 } },
  "the safety answers, each on its own": { more: { plan: 4, answer: 24, look: 12, planEdit: 16, offline: 8, log: 0, edit: 0, remove: 0 } },
  "safety answers, and plans ended": { more: ENDED },
  "safety answers, and plans ended, clocks an hour apart": { clocks: 60 * MIN, more: ENDED },
  "safety answers, and plans ended, clocks a day apart": { clocks: 24 * 60 * MIN, more: ENDED },
  "the facts of a day": { more: { tick: 20, override: 20, log: 5 } },
  "the agreement withdrawn and given again": { flaky: true, more: { withdraw: 8, agree: 10, clear: 16, flaky: 8 } },
  "units, body numbers and safety answers, on a new device before its files": { joins: true, more: { units: 10, body: 8, age: 8, answer: 8, log: 5 } },
};

describe("random histories of one account", () => {
  const was = new Map<string, PropertyDescriptor | undefined>();
  const RealDate = Date;
  beforeAll(() => {
    const now = () => here.getStore()?.dev.time() ?? world?.now ?? 0;
    class VirtualDate extends RealDate {
      constructor(...a: []) {
        super(...((a.length ? a : [now()]) as []));
      }
      static override now = now;
    }
    const put = (name: string, get: () => unknown) => {
      was.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { get, configurable: true });
    };
    put("window", () => here.getStore()?.window);
    put("document", () => here.getStore()?.document);
    put("navigator", () => ({ onLine: here.getStore()?.dev.online ?? true }));
    vi.stubGlobal("Date", VirtualDate);
    vi.stubGlobal("setTimeout", (fn: () => void, ms = 0) => world.at(ms, fn));
    vi.stubGlobal("setInterval", (fn: () => void, ms: number) => {
      const again = () => world.at(ms, () => (fn(), again()));
      again();
    });
    vi.spyOn(Math, "random").mockImplementation(() => world.chance());
    let id = 0;
    vi.spyOn(crypto, "randomUUID").mockImplementation(() => `id${String(++id).padStart(6, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const [name, d] of was) d ? Object.defineProperty(globalThis, name, d) : Reflect.deleteProperty(globalThis, name);
  });

  const [only, seed] = env.STORE_WORLD ? [env.STORE_WORLD.replace(/ \d+$/, ""), Number(/\d+$/.exec(env.STORE_WORLD)![0])] : [];
  const seeds = Number(env.STORE_WORLD_SEEDS ?? 40);
  for (const [name, row] of Object.entries(ROWS)) {
    it.runIf(!only || name === only)(name, { timeout: 60_000 + seeds * 1000 }, async () => {
      const wrong: string[] = [];
      for (let n = seed ?? 1; n <= (seed ?? seeds); n++) {
        for (const p of await play(row, n, seed ? console.log : undefined)) wrong.push(`${name} ${n}: ${p}`);
      }
      expect(wrong.join("\n")).toBe("");
    });
  }
});
