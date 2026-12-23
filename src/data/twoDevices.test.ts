/**
 * Two devices on one account (bug hunt D8, Health H2 and Fitness F10). Each has
 * its own localStorage and its own copy of the account's files, synced the way
 * ConjureOS does it: whole file, last writer wins, the loser kept beside it as
 * store.json.conflict.<ms>.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiaryEntry, Plan, Profile } from "../types";
import { DEFAULT_PROFILE } from "../types";
import { MockRepository, onStoreArrived } from "./mockRepository";

const START = Date.parse("2026-12-01T12:00:00.000Z");
const MIN = 60_000;
const LOCAL_KEY = "conjure-fitness:store:v2";

type Cloud = Map<string, { text: string; version: number }>;

class Device {
  readonly storage = new Map<string, string>();
  readonly files = new Map<string, string>();
  private synced = new Map<string, number>();
  private dirty = new Set<string>();
  repo!: MockRepository;
  /** How far this device's clock is ahead. */
  clock = 0;
  /** What a read answers instead of the file. */
  readFails = false;
  writes = 0;

  constructor(private cloud: Cloud) {}

  /** Everything the app does happens on the device it runs on. */
  async on<T>(fn: (repo: MockRepository) => Promise<T>): Promise<T> {
    const real = Date.now();
    vi.setSystemTime(real + this.clock);
    const map = this.storage;
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => void map.set(k, v),
        removeItem: (k: string) => void map.delete(k),
      },
      __vfs: {
        read: async (p: string) => {
          if (this.readFails) throw new Error("vfs.read timed out");
          const text = this.files.get(p);
          if (text === undefined) throw new Error(`Not a file: "${p}"`);
          return text;
        },
        write: async (p: string, text: string) => {
          this.writes++;
          this.files.set(p, text);
          this.dirty.add(p);
        },
        exists: async (p: string) => this.files.has(p),
        ls: async () => [...this.files.keys()],
        mkdir: async () => {},
        rm: async (p: string) => {
          this.files.delete(p);
          this.dirty.add(p);
        },
      },
    };
    try {
      return await fn(this.repo);
    } finally {
      vi.setSystemTime(real);
    }
  }

  async open(): Promise<void> {
    this.repo = new MockRepository();
    await this.on((r) => r.init());
  }

  /** What ConjureOS does when this device is online. */
  sync(): void {
    for (const [path, row] of this.cloud) {
      if (this.synced.get(path) === row.version) continue;
      const mine = this.files.get(path);
      if (this.dirty.has(path) && mine !== undefined && mine !== row.text) {
        // Both changed: the later one (this device's) stands, the other is kept.
        this.files.set(`${path}.conflict.${Date.now()}`, row.text);
        this.dirty.add(`${path}.conflict.${Date.now()}`);
      } else if (!this.dirty.has(path)) {
        this.files.set(path, row.text);
      }
      this.synced.set(path, row.version);
    }
    for (const path of this.dirty) {
      const text = this.files.get(path);
      if (text === undefined) {
        this.cloud.delete(path);
        continue;
      }
      const version = (this.cloud.get(path)?.version ?? 0) + 1;
      this.cloud.set(path, { text, version });
      this.synced.set(path, version);
    }
    this.dirty.clear();
  }
}

const food = (name: string): DiaryEntry["food"] => ({
  id: name,
  source: "custom",
  name,
  perServing: { calories: 70, protein: 6, carbs: 1, fat: 5 },
  servingSize: "1",
});
const DAY = "2026-12-01";
const log = (name: string) => (r: MockRepository) =>
  r.addDiaryEntry({ date: DAY, meal: "lunch", quantity: 1, food: food(name) });
const names = async (d: Device) => (await d.on((r) => r.listDiary(DAY))).map((e) => e.food.name).sort();
const plan = (id: string, over: Partial<Plan> = {}): Plan =>
  ({ id, mode: "simple", durationWeeks: 2, startDate: DAY, endDate: "2026-12-15", goals: [], createdAt: "2026-11-01T08:00:00.000Z", ...over }) as unknown as Plan;
const imperial: Profile = { ...DEFAULT_PROFILE, units: "imperial" };

let cloud: Cloud;
let phone: Device;
let desk: Device;
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** One device after the other opens the app online, then the first again. */
async function settle(): Promise<void> {
  for (const d of [phone, desk, phone, desk]) {
    later(1000);
    d.sync();
    await d.open();
    d.sync();
  }
}
/** Two devices that have both had the app for a while. */
async function bothOpen(): Promise<void> {
  await phone.open();
  later(10 * MIN);
  await phone.on(log("Porridge"));
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
  cloud = new Map();
  phone = new Device(cloud);
  desk = new Device(cloud);
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { window?: unknown }).window;
});

describe("two devices on one account", () => {
  it("each shows what the other logged, whichever saved last", async () => {
    await bothOpen();
    await phone.on(log("Eggs"));
    phone.sync();
    later(MIN);
    desk.sync();
    await desk.on(log("Soup"));
    desk.sync();
    await settle();
    expect(await names(phone)).toEqual(["Eggs", "Porridge", "Soup"]);
    expect(await names(desk)).toEqual(["Eggs", "Porridge", "Soup"]);
  });

  it("keeps what both logged while one was offline, even if only the loser's kept copy has it", async () => {
    await bothOpen();
    await phone.on(log("Eggs"));
    phone.sync();
    later(5 * MIN);
    await desk.on(log("Soup")); // offline: the phone's file has not arrived
    desk.sync();
    expect([...desk.files.keys()].some((k) => k.includes(".conflict."))).toBe(true);
    // The phone is gone: only the desktop is ever opened again.
    later(1000);
    await desk.open();
    desk.sync();
    expect(await names(desk)).toEqual(["Eggs", "Porridge", "Soup"]);
    expect([...desk.files.keys()]).toEqual(["store.json"]);
    await desk.open();
    expect(await names(desk)).toEqual(["Eggs", "Porridge", "Soup"]);
  });

  it("a clear on one side holds, and what was logged after it stays", async () => {
    await bothOpen();
    later(MIN);
    await phone.on((r) => r.clearDiary());
    phone.sync();
    later(10 * MIN);
    await desk.on(log("Soup")); // offline, still showing the old diary
    desk.sync();
    await settle();
    expect(await names(phone)).toEqual(["Soup"]);
    expect(await names(desk)).toEqual(["Soup"]);
  });

  it("a deleted entry does not come back from the other device", async () => {
    await bothOpen();
    const [e] = await phone.on((r) => r.listDiary(DAY));
    await phone.on((r) => r.removeDiaryEntry(e!.id));
    later(MIN);
    await desk.on(log("Soup"));
    desk.sync();
    phone.sync();
    await settle();
    expect(await names(phone)).toEqual(["Soup"]);
    expect(await names(desk)).toEqual(["Soup"]);
  });

  it("an entry edited after it was deleted elsewhere stays, and one deleted after an edit goes", async () => {
    await bothOpen();
    await phone.on(log("Eggs"));
    await settle();
    const entries = await phone.on((r) => r.listDiary(DAY));
    const id = (n: string) => entries.find((e) => e.food.name === n)!.id;
    await phone.on((r) => r.removeDiaryEntry(id("Eggs")));
    await desk.on((r) => r.updateDiaryEntry(id("Porridge"), { quantity: 2 }));
    later(MIN);
    await desk.on((r) => r.updateDiaryEntry(id("Eggs"), { quantity: 3 }));
    await phone.on((r) => r.removeDiaryEntry(id("Porridge")));
    await settle();
    for (const d of [phone, desk]) {
      const left = await d.on((r) => r.listDiary(DAY));
      expect(left.map((e) => [e.food.name, e.quantity])).toEqual([["Eggs", 3]]);
    }
  });

  it("the plan changed on both: the later one stands, and so does a plan that was ended", async () => {
    await bothOpen();
    await phone.on((r) => r.savePlan(plan("walks")));
    later(MIN);
    await desk.on((r) => r.savePlan(plan("runs")));
    await settle();
    expect((await phone.on((r) => r.getPlan()))?.id).toBe("runs");
    expect((await desk.on((r) => r.getPlan()))?.id).toBe("runs");
    later(MIN);
    await phone.on((r) => r.clearPlan());
    await desk.on(log("Soup"));
    await settle();
    expect(await desk.on((r) => r.getPlan())).toBeNull();
    expect(await phone.on((r) => r.getPlan())).toBeNull();
  });

  it("two facts about the same day, one from each, both stay", async () => {
    await bothOpen();
    await phone.on((r) => r.saveDayLog(DAY, { excludedWearableKeys: ["run"] }));
    later(MIN);
    await desk.on((r) => r.saveDayLog(DAY, { wearableKcalOverrides: { ride: 200 } }));
    await settle();
    for (const d of [phone, desk]) {
      expect(await d.on((r) => r.getDayLog(DAY))).toMatchObject({
        excludedWearableKeys: ["run"],
        wearableKcalOverrides: { ride: 200 },
      });
    }
  });

  it("changing one thing here does not undo another there", async () => {
    await bothOpen();
    await phone.on((r) => r.saveProfile(imperial));
    later(MIN);
    await desk.on((r) => r.saveGoals({ calories: 1800, protein: 100, carbs: 200, fat: 60 }));
    await settle();
    for (const d of [phone, desk]) {
      expect((await d.on((r) => r.getProfile()))?.units).toBe("imperial");
      expect((await d.on((r) => r.getGoals())).calories).toBe(1800);
    }
  });

  it("clocks five minutes apart: a change made after seeing the other's still wins", async () => {
    phone.clock = 5 * MIN;
    await bothOpen();
    await phone.on((r) => r.upsertWeight({ date: DAY, weightKg: 81 }));
    await settle();
    later(MIN);
    await desk.on((r) => r.upsertWeight({ date: DAY, weightKg: 80 }));
    await settle();
    expect((await phone.on((r) => r.listWeights()))[0]!.weightKg).toBe(80);
    // The fast phone clears; the desktop, unaware, logs a minute later.
    await phone.on((r) => r.clearDiary());
    later(MIN);
    await desk.on(log("Soup"));
    await settle();
    expect(await names(phone)).toEqual(["Soup"]);
    expect(await names(desk)).toEqual(["Soup"]);
    // The slow desktop logs again after a clear it has seen, then clears itself.
    await phone.on((r) => r.clearDiary());
    await settle();
    await desk.on(log("Tea"));
    await settle();
    expect(await names(phone)).toEqual(["Tea"]);
    await desk.on((r) => r.clearDiary());
    await settle();
    expect(await names(phone)).toEqual([]);
  });

  it("every kind of change reaches the other device over an older version of the same thing", async () => {
    const at = new Date(START).toISOString();
    const session = { id: "s", date: DAY, completedAt: at, caloriesBurned: 100 } as never;
    const sleep = { id: "n", date: DAY, bedAt: at, wakeAt: at };
    await phone.open();
    await phone.on(async (r) => {
      await r.addDiaryEntry({ date: DAY, meal: "lunch", quantity: 1, food: food("Eggs") });
      await r.addWater({ date: DAY, ml: 100 });
      await r.addSymptom({ date: DAY, label: "Headache" } as never);
      await r.upsertWeight({ date: DAY, weightKg: 80 });
      await r.saveSleep(sleep);
      await r.saveWorkoutSession(session);
      await r.markCheckoff("steps", DAY, true);
    });
    later(3 * MIN);
    await settle();
    const all = (d: Device) =>
      d.on(async (r) => ({
        diary: (await r.listDiary(DAY)).map((e) => [e.quantity, e.meal, e.food.name]),
        water: (await r.listWater(DAY)).map((w) => w.ml),
        symptoms: (await r.listSymptoms(DAY)).map((x) => x.label),
        weights: (await r.listWeights()).map((w) => w.weightKg),
        sleep: (await r.listSleep(DAY)).map((n) => n.note),
        sessions: (await r.listWorkoutSessions()).map((w) => w.caloriesBurned),
        ticked: (await r.getDayLog(DAY))?.goalsCompleted,
      }));
    expect((await all(desk)).weights).toEqual([80]);
    later(MIN);
    await desk.on(async (r) => {
      const [e] = await r.listDiary(DAY);
      await r.updateDiaryEntry(e!.id, { quantity: 2, meal: "dinner", food: food("Fried eggs") });
      await r.updateWater((await r.listWater(DAY))[0]!.id, { ml: 200 });
      await r.updateSymptom((await r.listSymptoms(DAY))[0]!.id, { label: "Migraine" });
      await r.upsertWeight({ date: DAY, weightKg: 79 });
      await r.saveSleep({ ...sleep, note: "ok" });
      await r.saveWorkoutSession({ ...(session as object), caloriesBurned: 300 } as never);
      await r.markCheckoff("steps", DAY, false);
    });
    await settle();
    const changed = {
      diary: [[2, "dinner", "Fried eggs"]], water: [200], symptoms: ["Migraine"], weights: [79], sleep: ["ok"], sessions: [300], ticked: [],
    };
    expect(await all(phone)).toEqual(changed);
    later(MIN);
    await phone.on(async (r) => {
      await r.removeDiaryEntry((await r.listDiary(DAY))[0]!.id);
      await r.removeWater((await r.listWater(DAY))[0]!.id);
      await r.removeSymptom((await r.listSymptoms(DAY))[0]!.id);
      await r.removeWeight(DAY);
      await r.removeSleep("n");
      await r.removeWorkoutSession("s");
    });
    await settle();
    expect(await all(desk)).toEqual({ diary: [], water: [], symptoms: [], weights: [], sleep: [], sessions: [], ticked: [] });
  });

  it("every clear reaches the other device", async () => {
    const at = new Date(START).toISOString();
    await phone.open();
    await phone.on(async (r) => {
      await r.addDiaryEntry({ date: DAY, meal: "lunch", quantity: 1, food: food("Eggs") });
      await r.addWater({ date: DAY, ml: 100 });
      await r.addSymptom({ date: DAY, label: "Headache" } as never);
      await r.upsertWeight({ date: DAY, weightKg: 80 });
      await r.saveSleep({ id: "n", date: DAY, bedAt: at, wakeAt: at });
      await r.saveWorkoutSession({ id: "s", date: DAY, completedAt: at } as never);
      await r.saveDayLog(DAY, { excludedWearableKeys: ["run"] });
    });
    later(3 * MIN);
    await settle();
    await phone.on(async (r) => {
      await Promise.all([r.clearDiary(), r.clearWater(), r.clearSymptoms(), r.clearWeights(), r.clearSleep(), r.clearWorkoutHistory()]);
    });
    later(MIN);
    await desk.on((r) => r.saveProfile(imperial));
    await settle();
    for (const d of [phone, desk]) {
      const doc = JSON.parse(d.files.get("store.json")!);
      for (const kind of ["diary", "water", "symptoms", "weights", "sleep", "workoutSessions"]) expect(doc[kind], kind).toEqual([]);
      expect(doc.dayLogs).toEqual({});
      expect(doc.profile.units).toBe("imperial");
    }
  });

  it("a tab writing the file does not undo what another tab just saved", async () => {
    await bothOpen();
    const other = new MockRepository();
    await desk.on(() => other.init());
    await desk.on(async (r) => {
      let go = () => {};
      const read = window.__vfs!.read;
      window.__vfs!.read = async (p) => {
        window.__vfs!.read = read;
        const text = await read(p);
        await new Promise<void>((done) => (go = done));
        return text;
      };
      const slow = r.addDiaryEntry({ date: DAY, meal: "lunch", quantity: 1, food: food("Eggs") });
      await new Promise((done) => setTimeout(done, 5));
      await other.addDiaryEntry({ date: DAY, meal: "lunch", quantity: 1, food: food("Soup") });
      go();
      await slow;
    });
    expect(JSON.parse(desk.storage.get(LOCAL_KEY)!).diary).toHaveLength(3);
    expect(JSON.parse(desk.files.get("store.json")!).diary).toHaveLength(3);
  });

  it("once both have the same, neither writes again", async () => {
    await bothOpen();
    await phone.on(log("Eggs"));
    await desk.on(log("Soup"));
    await settle();
    phone.writes = desk.writes = 0;
    await settle();
    expect([phone.writes, desk.writes]).toEqual([0, 0]);
  });

  it("an app left open takes in what arrived at its next save, and says so", async () => {
    await bothOpen();
    await phone.on(log("Eggs"));
    phone.sync();
    desk.sync();
    let arrived = 0;
    const off = onStoreArrived(() => arrived++);
    await desk.on(log("Soup"));
    off();
    expect(await names(desk)).toEqual(["Eggs", "Porridge", "Soup"]);
    expect(arrived).toBe(1);
  });
});

describe("the account's copy cannot be read", () => {
  it("is never written over, and the change waits on the device", async () => {
    await bothOpen();
    await phone.on(log("Eggs"));
    phone.sync();
    desk.sync();
    desk.readFails = true;
    desk.writes = 0;
    await desk.on(log("Soup"));
    expect(desk.writes).toBe(0);
    expect(await names(desk)).toEqual(["Porridge", "Soup"]);
    desk.readFails = false;
    await settle();
    expect(await names(phone)).toEqual(["Eggs", "Porridge", "Soup"]);
  });

  it("nor is one written by a version this one does not know", async () => {
    await bothOpen();
    desk.files.set("store.json", JSON.stringify({ v: 9, everything: "else" }));
    await desk.on(log("Soup"));
    expect(JSON.parse(desk.files.get("store.json")!).v).toBe(9);
    expect(await names(desk)).toEqual(["Porridge", "Soup"]);
  });

  it("a first open before the account's files arrive does not replace them", async () => {
    await bothOpen();
    const laptop = new Device(cloud);
    await laptop.open(); // nothing has been pulled yet
    await laptop.on(log("Toast"));
    expect(laptop.files.has("store.json")).toBe(false);
    later(MIN);
    laptop.sync();
    await laptop.open();
    laptop.sync();
    expect(await names(laptop)).toEqual(["Porridge", "Toast"]);
    await settle();
    expect(await names(phone)).toEqual(["Porridge", "Toast"]);
  });

  it("a new account gets its file once it is clear nothing is coming", async () => {
    await phone.open();
    await phone.on(log("Eggs"));
    expect(phone.files.has("store.json")).toBe(false);
    later(3 * MIN);
    await phone.open();
    expect(JSON.parse(phone.files.get("store.json")!).diary).toHaveLength(1);
  });
});

/** What an app from before the merge does with a save: it keeps its own
 *  localStorage copy, drops fields it does not know, and writes it all. */
async function oldAppSaves(d: Device, change: (doc: Record<string, unknown[]>) => void): Promise<void> {
  const doc = JSON.parse(d.storage.get(LOCAL_KEY) ?? "{}");
  delete doc.sync;
  change(doc);
  doc.updatedAt = new Date(Date.now()).toISOString();
  const text = JSON.stringify(doc);
  d.storage.set(LOCAL_KEY, text);
  await d.on(() => window.__vfs!.write("store.json", text));
}

describe("an older version of the app", () => {
  it("loses nothing it wrote, and nothing it wrote over is lost", async () => {
    await bothOpen();
    await phone.on((r) => r.saveProfile(imperial));
    await settle();
    await phone.on(log("Eggs"));
    phone.sync();
    later(MIN);
    // The desktop still runs the old page: it never reads the file again.
    await oldAppSaves(desk, (doc) => {
      doc.diary!.push({ id: "old-1", date: DAY, loggedAt: new Date().toISOString(), meal: "lunch", quantity: 1, food: food("Soup") });
    });
    desk.sync();
    expect(JSON.parse(cloud.get("store.json")!.text).diary).toHaveLength(2);
    later(MIN);
    phone.sync();
    await phone.open();
    phone.sync();
    expect(await names(phone)).toEqual(["Eggs", "Porridge", "Soup"]);
    expect((await phone.on((r) => r.getProfile()))?.units).toBe("imperial");
    // The file still opens in the old version: the shape it knows is all there.
    const file = JSON.parse(cloud.get("store.json")!.text);
    expect(file.v).toBe(3);
    expect(file.diary).toHaveLength(3);
  });

  it("left open in another tab, it neither undoes a deletion nor loses what it logs", async () => {
    await bothOpen();
    const [e] = await desk.on((r) => r.listDiary(DAY));
    const stale = desk.storage.get(LOCAL_KEY)!;
    await desk.on((r) => r.removeDiaryEntry(e!.id));
    desk.storage.set(LOCAL_KEY, stale); // as the old tab still has it
    await oldAppSaves(desk, (doc) => {
      doc.diary!.push({ id: "old-1", date: DAY, loggedAt: new Date().toISOString(), meal: "lunch", quantity: 1, food: food("Soup") });
    });
    await desk.on(log("Tea"));
    expect(await names(desk)).toEqual(["Soup", "Tea"]);
    await settle();
    expect(await names(phone)).toEqual(["Soup", "Tea"]);
  });

  it("two copies from before the update come together, and the plan that moved last stands", async () => {
    const old = (updatedAt: string, over: object) =>
      JSON.stringify({ v: 3, profile: DEFAULT_PROFILE, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [], updatedAt, ...over });
    // The desktop saved last, with the plan as it was a month ago.
    phone.storage.set(LOCAL_KEY, old("2026-11-20T08:00:00.000Z", {
      profile: imperial,
      plan: plan("p", { goalText: "moved on", program: { groups: [{ completedAt: "2026-11-19T08:00:00.000Z" }] } } as never),
      weights: [{ date: "2026-11-19", weightKg: 80 }],
    }));
    const stale = old("2026-11-25T08:00:00.000Z", { plan: plan("p"), weights: [{ date: "2026-11-25", weightKg: 79 }] });
    desk.storage.set(LOCAL_KEY, stale);
    phone.files.set("store.json", stale);
    desk.files.set("store.json", stale);
    await settle();
    for (const d of [phone, desk]) {
      expect((await d.on((r) => r.getPlan()))?.goalText).toBe("moved on");
      expect((await d.on((r) => r.getProfile()))?.units).toBe("imperial");
      expect((await d.on((r) => r.listWeights())).map((w) => w.weightKg)).toEqual([79, 80]);
    }
  });
});

describe("a large store", () => {
  it("opens and merges 5,000 entries quickly, and settles", async () => {
    await phone.open();
    const diary = Array.from({ length: 5000 }, (_, i) => ({
      id: `row-${i}`,
      date: `2025-${String((i % 12) + 1).padStart(2, "0")}-10`,
      loggedAt: new Date(START - (i + 10) * 60 * MIN).toISOString(),
      meal: "lunch",
      quantity: 1,
      food: food(`Food ${i}`),
    }));
    const doc = (rows: unknown[]) =>
      JSON.stringify({ v: 3, profile: null, goals: null, diary: rows, weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [] });
    phone.storage.set(LOCAL_KEY, doc(diary.slice(0, 4000)));
    phone.files.set("store.json", doc(diary.slice(1000)));
    let t = performance.now();
    await phone.open();
    const merging = performance.now() - t;
    phone.writes = 0;
    t = performance.now();
    await phone.open();
    const again = performance.now() - t;
    expect(JSON.parse(phone.files.get("store.json")!).diary).toHaveLength(5000);
    expect(phone.writes).toBe(0);
    // Generous for a busy machine: about 100 ms and 15 ms on their own.
    expect(merging).toBeLessThan(1500);
    expect(again).toBeLessThan(500);
  });
});
