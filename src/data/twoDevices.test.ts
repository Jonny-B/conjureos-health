/**
 * Two devices on one account (bug hunt D8, Health H2 and Fitness F10), as
 * devices.testkit.ts models them. storeWorld.test.ts plays random histories of
 * the same.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiaryEntry, Plan, Profile } from "../types";
import { DEFAULT_PROFILE } from "../types";
import { Device, later, settle as settleAll, type Cloud } from "./devices.testkit";
import { MockRepository, onStoreArrived } from "./mockRepository";

const START = Date.parse("2026-12-01T12:00:00.000Z");
const MIN = 60_000;
const LOCAL_KEY = "conjure-fitness:store:v2";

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
const settle = () => settleAll(phone, desk);
/** Two devices that have both had the app for a while. */
async function bothOpen(): Promise<void> {
  await phone.open();
  await phone.stay(3 * MIN);
  await phone.on(log("Porridge"));
  await phone.stay(MIN);
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(START);
  cloud = new Map();
  phone = new Device(cloud);
  desk = new Device(cloud);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
    await desk.stay(MIN);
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
    await phone.stay(3 * MIN);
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

  it("nor is a damaged one before its text is kept, and a clear takes that too", async () => {
    await bothOpen();
    desk.files.set("store.json", '{"v":3,"diary":[{"id":');
    desk.writeFails = true;
    await desk.on(log("Soup"));
    expect(desk.files.get("store.json")).toBe('{"v":3,"diary":[{"id":');
    desk.writeFails = false;
    await desk.hear("focus");
    expect(JSON.parse(desk.files.get("store.json")!).diary).toHaveLength(2);
    const kept = () => [...desk.files].filter(([k]) => k.includes("damaged"));
    expect(kept().map(([, text]) => text)).toEqual(['{"v":3,"diary":[{"id":']);
    await settle();
    expect(await names(phone)).toEqual(["Porridge", "Soup"]);
    await desk.on((r) => r.clearWater());
    expect(kept()).toEqual([]);
  });
});

describe("the device's own copy cannot be read", () => {
  it("one from a later version is left as it is, and the account's file is used", async () => {
    await bothOpen();
    const later4 = JSON.stringify({ v: 4, everything: "else" });
    desk.storage.set(LOCAL_KEY, later4);
    await desk.open();
    await desk.on(log("Soup"));
    expect(desk.storage.get(LOCAL_KEY)).toBe(later4);
    await settle();
    expect(await names(phone)).toEqual(["Porridge", "Soup"]);
    // Also when another tab puts one there while this one is open.
    phone.storage.set(LOCAL_KEY, later4);
    await phone.on(log("Tea"));
    expect(phone.storage.get(LOCAL_KEY)).toBe(later4);
  });

  it("damaged text is kept apart before a good copy takes its place, and is not lost if it cannot be", async () => {
    await bothOpen();
    desk.storage.set(LOCAL_KEY, "{half");
    desk.storageFails = true;
    await desk.open();
    expect(desk.storage.get(LOCAL_KEY)).toBe("{half");
    desk.storageFails = false;
    await desk.open();
    expect([...desk.storage.values()]).toContain("{half");
    expect(JSON.parse(desk.storage.get(LOCAL_KEY)!).diary).toHaveLength(1);
    expect(await names(desk)).toEqual(["Porridge"]);
    await desk.on((r) => r.clearDiary());
    expect([...desk.storage.values()]).not.toContain("{half");
  });
});

describe("the account's file is not there", () => {
  const beside = (d: { keys(): Iterable<string> }) => [...d.keys()].filter((k) => k !== "store.json");

  it("what is logged is in the account at once, and replaces nothing on its way", async () => {
    await bothOpen();
    const laptop = new Device(cloud);
    const tablet = new Device(cloud);
    // Both new, both before anything has been fetched; neither is opened again.
    for (const [d, name] of [[laptop, "Toast"], [tablet, "Tea"]] as const) {
      await d.open();
      await d.on(log(name));
      expect(d.files.has("store.json")).toBe(false);
      d.sync();
    }
    expect(beside(cloud)).toHaveLength(2);
    phone.sync();
    await phone.stay(MIN);
    expect(await names(phone)).toEqual(["Porridge", "Tea", "Toast"]);
    phone.sync();
    expect(beside(cloud)).toEqual([]);
    await desk.stay(MIN);
    desk.sync();
    await desk.hear("focus");
    expect(await names(desk)).toEqual(["Porridge", "Tea", "Toast"]);
  });

  it("one that hears of another waits for the file that one may be making", async () => {
    await phone.open();
    await phone.on(log("Eggs"));
    await desk.open();
    await desk.on(log("Toast"));
    await phone.stay(1.5 * MIN);
    desk.sync();
    phone.sync();
    await phone.hear("focus");
    expect(await names(phone)).toEqual(["Eggs", "Toast"]);
    await phone.stay(MIN);
    expect(phone.files.has("store.json")).toBe(false);
    await phone.stay(1.5 * MIN);
    expect(JSON.parse(phone.files.get("store.json")!).diary).toHaveLength(2);
  });

  it("a new account gets its file once it is clear nothing is coming", async () => {
    await phone.open();
    await phone.on(log("Eggs"));
    await phone.stay(MIN);
    expect(phone.files.has("store.json")).toBe(false);
    await phone.stay(2 * MIN);
    expect(JSON.parse(phone.files.get("store.json")!).diary).toHaveLength(1);
    expect(beside(phone.files)).toEqual([]);
    // The next one opened there finds what one that was opened briefly left.
    cloud.clear();
    const first = new Device(cloud);
    await first.open();
    await first.on(log("Rice"));
    first.sync();
    const second = new Device(cloud);
    second.sync();
    await second.open();
    expect(await names(second)).toEqual(["Rice"]);
  });

  it("does not make one while offline, away or just back, however long it was", async () => {
    await bothOpen();
    const laptop = new Device(cloud);
    laptop.online = false;
    await laptop.open();
    await laptop.on(log("Toast"));
    await laptop.stay(10 * MIN);
    laptop.online = true;
    await laptop.stay(MIN);
    later(60 * MIN); // closed the lid
    await laptop.stay(MIN);
    expect(laptop.files.has("store.json")).toBe(false);
    laptop.sync();
    await laptop.stay(MIN);
    laptop.sync();
    expect(await names(laptop)).toEqual(["Porridge", "Toast"]);
    expect(JSON.parse(cloud.get("store.json")!.text).diary).toHaveLength(2);
  });

  it("an app where nothing was logged leaves nothing beside it", async () => {
    await phone.open();
    await phone.stay(3 * MIN);
    expect([...phone.files.keys()]).toEqual([]);
  });

  it("a browser that cannot store keeps it beside the file, and says so when that fails too", async () => {
    phone.storageFails = true;
    await phone.open();
    await phone.on(log("Eggs"));
    expect(beside(phone.files)).toHaveLength(1);
    phone.writeFails = true;
    await expect(phone.on(log("Soup"))).rejects.toThrow("failed to persist");
    phone.writeFails = false;
    await phone.stay(3 * MIN);
    phone.sync();
    desk.sync();
    await desk.open();
    expect(await names(desk)).toEqual(["Eggs", "Soup"]);
  });

  it("a browser whose storage is full does not read its old copy again at every save", async () => {
    await bothOpen();
    phone.storageFails = true;
    const old = phone.storage.get(LOCAL_KEY)!;
    const parse = vi.spyOn(JSON, "parse");
    for (const name of ["Eggs", "Soup", "Toast"]) await phone.on(log(name));
    expect(parse.mock.calls.filter(([text]) => text === old).length).toBeLessThan(2);
    // One that was changed in another tab is.
    phone.storage.set(LOCAL_KEY, JSON.stringify({ ...JSON.parse(old), updatedAt: "2020-01-01T00:00:00.000Z" }));
    parse.mockClear();
    await phone.on(log("Tea"));
    expect(parse.mock.calls.filter(([text]) => text === phone.storage.get(LOCAL_KEY))).toHaveLength(1);
    parse.mockRestore();
    expect(await names(phone)).toEqual(["Eggs", "Porridge", "Soup", "Tea", "Toast"]);
  });
});

describe("the agreement to keep health data", () => {
  it("without it nothing is sent or taken in, and once it is given again all of it comes together", async () => {
    await bothOpen();
    phone.writeFails = true;
    await phone.on(log("Eggs"));
    phone.writeFails = false;
    phone.agreed = false; // withdrawn before it was sent
    await desk.on(log("Soup"));
    desk.sync();
    phone.sync();
    const before = [phone.files.get("store.json"), phone.storage.get(LOCAL_KEY)];
    phone.reads = 0;
    await phone.stay(3 * MIN);
    expect(phone.reads).toBeLessThan(2);
    await phone.open();
    await phone.stay(MIN);
    expect([phone.files.get("store.json"), phone.storage.get(LOCAL_KEY)]).toEqual(before);
    expect(await names(phone)).toEqual(["Eggs", "Porridge"]);
    phone.agreed = true;
    await phone.on(async () => {
      phone.given();
      await new Promise((done) => setTimeout(done));
    });
    expect(await names(phone)).toEqual(["Eggs", "Porridge", "Soup"]);
    phone.sync();
    await settle();
    expect(await names(desk)).toEqual(["Eggs", "Porridge", "Soup"]);
  });

  it("nothing is put beside a file that is not there, and nothing beside it is taken in", async () => {
    phone.agreed = false;
    await phone.open();
    await phone.on(log("Eggs"));
    await phone.stay(3 * MIN);
    expect([...phone.files.keys()]).toEqual([]);
    await desk.open();
    await desk.on(log("Soup"));
    desk.sync();
    phone.sync();
    await phone.stay(MIN);
    expect(await names(phone)).toEqual(["Eggs"]);
  });

  it("a withdrawal while the file is being read stops what would follow", async () => {
    await bothOpen();
    await desk.on(log("Soup"));
    desk.sync();
    phone.sync();
    let go = () => {};
    phone.slow = new Promise((done) => (go = done));
    phone.writes = 0;
    await phone.on(async (r) => {
      const logging = log("Eggs")(r);
      phone.agreed = false;
      go();
      await logging;
    });
    expect(phone.writes).toBe(0);
    expect(await names(phone)).toEqual(["Eggs", "Porridge"]);
  });

  it("what was deleted before it was withdrawn still leaves the account, and nothing else changes there", async () => {
    await bothOpen();
    await phone.on((r) => r.addWater({ date: DAY, ml: 100 }));
    await settle();
    phone.writeFails = true;
    await phone.on((r) => r.clearDiary());
    await phone.on((r) => r.addWater({ date: DAY, ml: 200 }));
    phone.writeFails = false;
    phone.agreed = false;
    await desk.on((r) => r.addWater({ date: DAY, ml: 300 }));
    desk.sync();
    phone.sync();
    await phone.open();
    phone.sync();
    const file = JSON.parse(cloud.get("store.json")!.text);
    expect(file.diary).toEqual([]);
    expect(file.water.map((w: { ml: number }) => w.ml)).toEqual([100, 300]);
    phone.writes = 0;
    await phone.stay(MIN);
    expect(phone.writes).toBe(0);
    later(MIN);
    desk.sync();
    await desk.hear("focus");
    expect(await names(desk)).toEqual([]);
  });

  it("what is deleted after it was withdrawn leaves the account at once", async () => {
    await bothOpen();
    phone.agreed = false;
    await phone.on((r) => r.clearDiary());
    expect(JSON.parse(phone.files.get("store.json")!).diary).toEqual([]);
    expect(await phone.on((r) => r.deletionsReachedAccount())).toBe(true);
  });

  it.each([["without the agreement", false], ["while the file cannot be read", true]])(
    "a plan this device has not seen is deleted too, %s",
    async (_when, agreed) => {
      await desk.open();
      await desk.on((r) => r.savePlan(plan("walks")));
      await desk.on(log("Soup"));
      await desk.stay(3 * MIN);
      desk.sync();
      phone.sync();
      later(MIN * 10);
      phone.agreed = agreed;
      phone.readFails = agreed;
      await phone.open();
      expect(await phone.on((r) => r.getPlan())).toBeNull();
      await phone.on((r) => r.clearDiary());
      await phone.on((r) => r.clearPlan());
      phone.readFails = false;
      await phone.stay(MIN);
      expect(JSON.parse(phone.files.get("store.json")!)).toMatchObject({ plan: null, diary: [] });
      expect(await phone.on((r) => r.getPlan())).toBeNull();
      expect(await phone.on((r) => r.deletionsReachedAccount())).toBe(true);
    },
  );

  // The other device's clock says it was all written after the delete (bug hunt
  // D8, third merge review S1).
  it.each([[0, "heard"], [60, "heard"], [24 * 60, "heard"], [60, "not heard"]])(
    "what another device %i min ahead saved is deleted at the agreement screen too, and nothing it logs after (%s before)",
    async (ahead, heard) => {
      await bothOpen();
      desk.clock = ahead * MIN;
      phone.agreed = false;
      later(10 * MIN);
      await desk.open();
      const said = { ageBand: "18_39", pregnant: true, answeredAt: new Date(Date.now() + desk.clock).toISOString() };
      await desk.on(async (r) => {
        await r.saveProfile({ ...DEFAULT_PROFILE, weightKg: 91, safety: said } as unknown as Profile);
        await r.savePlan(plan("walks", { createdAt: said.answeredAt, safety: said } as unknown as Partial<Plan>));
        await r.saveGoals({ calories: 1500, protein: 90, carbs: 150, fat: 50 });
        await r.upsertWeight({ date: DAY, weightKg: 91 });
        await r.saveDayLog(DAY, { goalsCompleted: ["g"] });
        await r.addWater({ date: DAY, ml: 250 });
        await r.addWater({ date: DAY, ml: 500 });
        await log("Eggs")(r);
      });
      desk.sync();
      later(MIN);
      phone.sync();
      if (heard === "heard") await phone.open();
      await phone.on(async (r) => {
        for (const clear of ["clearPlan", "clearGoals", "clearDiary", "clearWeights", "clearWorkoutHistory", "clearWater", "clearProfile", "clearGoals"] as const) await r[clear]();
      });
      const { v, updatedAt, sync, ...left } = JSON.parse(phone.files.get("store.json")!);
      expect(left).toEqual({ profile: null, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [] });
      expect(phone.files.get("store.json")).not.toMatch(/pregnant|walks/);
      expect(await phone.on((r) => r.deletionsReachedAccount())).toBe(true);
      expect(await phone.on((r) => r.holdsAnything())).toBe(false);
      phone.sync();
      // It had not heard of it.
      phone.agreed = true;
      later(MIN);
      await desk.on(log("Soup"));
      await settle();
      expect(await names(phone)).toEqual(["Soup"]);
      expect(await names(desk)).toEqual(["Soup"]);
      expect(await desk.on((r) => r.getProfile())).toBeNull();
    },
  );

  it("so is what another device logged in the last minutes before, and nothing it logs after", async () => {
    await bothOpen();
    later(10 * MIN);
    await phone.on(log("Eggs"));
    phone.sync();
    phone.agreed = desk.agreed = false;
    later(2 * MIN);
    desk.sync();
    await desk.open();
    await desk.on((r) => r.clearDiary());
    expect(await desk.on((r) => r.deletionsReachedAccount())).toBe(true);
    expect(JSON.parse(desk.files.get("store.json")!).diary).toEqual([]);
    // The phone had not heard of it.
    phone.agreed = desk.agreed = true;
    later(MIN);
    await phone.on(log("Soup"));
    await settle();
    expect(await names(phone)).toEqual(["Soup"]);
    expect(await names(desk)).toEqual(["Soup"]);
  });

  it("a safety answer that outlived its plan goes with everything else, though its clock was an hour ahead", async () => {
    await bothOpen();
    await phone.on((r) => r.savePlan(plan("walks")));
    await settle();
    // Ended here before it heard of the answer.
    later(MIN);
    await phone.on((r) => r.clearPlan());
    desk.clock = 60 * MIN;
    await desk.on(async (r) => {
      const at = new Date().toISOString();
      await r.savePlan({ ...(await r.getPlan())!, safety: { pregnant: true, answeredAt: at, times: { pregnant: at } } } as unknown as Plan);
    });
    desk.sync();
    phone.sync();
    await phone.open();
    expect(phone.files.get("store.json")).toMatch(/pregnant/);
    later(MIN);
    await phone.on(async (r) => {
      await r.clearPlan();
      await r.clearProfile();
    });
    await settle();
    for (const d of [phone, desk]) expect(d.files.get("store.json")).not.toMatch(/pregnant/);
  });

  it("what is deleted on another device goes from this one too, and nothing else of it is taken in", async () => {
    await bothOpen();
    phone.changed = new Map();
    phone.agreed = false;
    await phone.open();
    const kept = () => JSON.parse(phone.storage.get(LOCAL_KEY)!);
    for (const deleted of ["clearDiary", "clearWater"] as const) {
      later(10 * MIN);
      await phone.on((r) => r.addWater({ date: DAY, ml: 100 }));
      later(10 * MIN);
      await desk.on((r) => r[deleted]());
      await desk.on((r) => r.addSymptom({ date: DAY, label: "Cramps" }));
      desk.sync();
      phone.sync();
      await phone.stay(MIN);
      expect(kept()).toMatchObject({ diary: [], symptoms: [] });
    }
    expect(kept().water).toEqual([]);
    expect(await phone.on((r) => r.listDiary(DAY))).toEqual([]);
    expect(JSON.parse(phone.files.get("store.json")!).symptoms).toHaveLength(2);
  });

  it("whether anything is stored also counts what only a copy beside the file holds, and not what was deleted elsewhere", async () => {
    const holds = () => desk.on((r) => r.holdsAnything());
    desk.agreed = false;
    await phone.open();
    await phone.on(log("Eggs")); // too soon for a file: it goes beside where one will be
    desk.sync();
    await desk.open();
    expect(await holds()).toBe(false);
    phone.sync();
    desk.sync();
    expect([...desk.files.keys()]).not.toContain("store.json");
    expect(await holds()).toBe(true);
    await phone.stay(3 * MIN);
    await settle();
    await phone.stay(3 * MIN);
    await phone.on((r) => r.clearDiary());
    phone.sync();
    desk.sync();
    expect(await holds()).toBe(false);
  });

  it("and leaves what this device had put there before there was a file", async () => {
    await phone.open();
    await phone.on(log("Eggs"));
    const [aside] = [...phone.files.keys()];
    expect(JSON.parse(phone.files.get(aside!)!).diary).toHaveLength(1);
    phone.agreed = false;
    await phone.on((r) => r.clearDiary());
    expect(JSON.parse(phone.files.get(aside!)!).diary).toEqual([]);
    // A file may still be on its way, and is not left out when it comes.
    expect(await phone.on((r) => r.deletionsReachedAccount())).toBe(false);
    await phone.stay(3 * MIN);
    expect(await phone.on((r) => r.deletionsReachedAccount())).toBe(true);
    expect([...phone.files.keys()]).toEqual([aside]);
  });
});

describe("whether what was deleted has left the account", () => {
  it("only once the file was written, with the device online; and it is tried again", async () => {
    await bothOpen();
    const gone = () => phone.on((r) => r.deletionsReachedAccount());
    await phone.on((r) => r.clearDiary());
    expect(await gone()).toBe(true);
    await phone.on((r) => r.clearWater());
    phone.online = false;
    expect(await gone()).toBe(false);
    phone.online = true;
    for (const how of ["readFails", "writeFails"] as const) {
      await phone.on(log("Eggs"));
      phone[how] = true;
      await phone.on((r) => r.clearDiary());
      expect(await gone()).toBe(false);
      expect(JSON.parse(phone.files.get("store.json")!).diary).toHaveLength(1);
      phone[how] = false;
      await phone.stay(15_000);
      expect(JSON.parse(phone.files.get("store.json")!).diary).toEqual([]);
      expect(await gone()).toBe(true);
    }
    // Nor while the account's file may still be on its way.
    const laptop = new Device(cloud);
    await laptop.open();
    await laptop.on((r) => r.clearDiary());
    expect(await laptop.on((r) => r.deletionsReachedAccount())).toBe(false);
    laptop.sync();
    await laptop.stay(15_000);
    expect(await laptop.on((r) => r.deletionsReachedAccount())).toBe(true);
  });
});

describe("two tabs", () => {
  it("one sends what another saved and could not send, as soon as it hears of it", async () => {
    await bothOpen();
    const other = desk.another();
    desk.writeFails = true;
    await desk.on(async () => {
      window.addEventListener = () => {}; // closed before it hears anything more
      await other.init();
      await log("Eggs")(other);
    });
    desk.writeFails = false;
    let arrived = 0;
    const off = onStoreArrived(() => arrived++);
    await desk.hear("storage");
    off();
    expect(arrived).toBe(1);
    await desk.stay(15_000);
    expect(JSON.parse(desk.files.get("store.json")!).diary).toHaveLength(2);
  });

  it("a change is made to what another tab saved, not over it", async () => {
    await bothOpen();
    const other = desk.another();
    await desk.on(() => other.init());
    const [e] = await desk.on((r) => r.listDiary(DAY));
    await desk.on(() => other.updateDiaryEntry(e!.id, { meal: "dinner" }));
    await desk.on((r) => r.updateDiaryEntry(e!.id, { quantity: 2 }));
    expect((await desk.on((r) => r.listDiary(DAY)))[0]).toMatchObject({ meal: "dinner", quantity: 2 });
  });
});

describe("looking", () => {
  it("what another device saved is taken in when asked for, with the app off screen", async () => {
    // An action called in an app behind Home (ConjureOS bug hunt d14). The copy
    // that lost to another device's save counts too.
    await bothOpen();
    await desk.on(log("Eggs"));
    desk.sync();
    phone.sync();
    const copy = "store.json.conflict." + (Date.now() + 1);
    phone.files.set(copy, JSON.stringify({ ...JSON.parse(phone.files.get("store.json")!), diary: [{ id: "x", date: DAY, loggedAt: new Date().toISOString(), meal: "lunch", quantity: 1, food: food("Soup") }] }));
    expect(await names(phone)).toEqual(["Porridge"]);
    await phone.on(async (r) => {
      vi.stubGlobal("document", { visibilityState: "hidden" });
      await r.refresh();
    });
    expect(await names(phone)).toEqual(["Eggs", "Porridge", "Soup"]);
  });

  it("coming back to the front is one look, however the browser says it", async () => {
    await bothOpen();
    phone.reads = phone.lists = 0;
    await phone.hear("focus", "visibilitychange", "pageshow");
    expect([phone.reads, phone.lists]).toEqual([1, 1]);
  });

  it("a copy beside the file stays until the file has what it holds, and was sent", async () => {
    await bothOpen();
    const copy = "store.json.conflict." + (Date.now() + 1);
    const text = JSON.stringify({ ...JSON.parse(phone.files.get("store.json")!), diary: [{ id: "x", date: DAY, loggedAt: new Date().toISOString(), meal: "lunch", quantity: 1, food: food("Eggs") }] });
    phone.files.set(copy, text);
    phone.writeFails = true;
    await phone.stay(MIN);
    expect(await names(phone)).toEqual(["Eggs", "Porridge"]);
    expect(phone.files.has(copy)).toBe(true);
    phone.writeFails = false;
    await phone.hear("focus");
    expect(phone.files.has(copy)).toBe(true);
    await phone.stay(45_000);
    expect(phone.files.has(copy)).toBe(false);
  });

  it("opens with what the device has when the file is slow, and shows the rest when it comes", async () => {
    await bothOpen();
    await phone.on(log("Eggs"));
    phone.sync();
    desk.sync();
    let go = () => {};
    desk.slow = new Promise((done) => (go = done));
    await desk.open();
    expect(await names(desk)).toEqual(["Porridge"]);
    let arrived = 0;
    const off = onStoreArrived(() => arrived++);
    await desk.on(async () => {
      go();
      await new Promise((done) => setTimeout(done));
    });
    off();
    expect(arrived).toBe(1);
    expect(await names(desk)).toEqual(["Eggs", "Porridge"]);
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
  it("opens and merges 5,000 entries, and settles", async () => {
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
    await phone.open();
    phone.writes = 0;
    await phone.open();
    expect(JSON.parse(phone.files.get("store.json")!).diary).toHaveLength(5000);
    expect(phone.writes).toBe(0);
  });
});
