import { describe, it, expect, vi, beforeEach } from "vitest";
import { HISTORY_ITEMS, clearAllHistories, deleteEverything, visibleHistoryItems, type HistoryKind } from "./resetData";

const calls: string[] = [];
/** Files that cannot be deleted. */
const stuck = new Set<string>();
const rm = async (p: string) => {
  if (stuck.has(p)) throw new Error("disk full");
  calls.push(`rm:${p}`);
};
const repo = {
  clearDiary: async () => void calls.push("diary"),
  clearWeights: async () => void calls.push("weights"),
  clearWorkoutHistory: async () => void calls.push("workouts"),
  clearSleep: async () => void calls.push("sleep"),
  clearWater: async () => void calls.push("water"),
  clearSymptoms: async () => void calls.push("symptoms"),
  getPlan: async () => null,
  getProfile: async () => null,
  clearPlan: async () => void calls.push("plan"),
  clearProfile: async () => void calls.push("profile"),
  clearGoals: async () => void calls.push("goals"),
};
vi.mock("../data/repository", () => ({ getRepository: async () => repo }));
vi.mock("../bridge/vfs", () => ({
  vfs: {
    exists: async () => false,
    write: async (p: string) => rm(p),
    ls: async () => ["store.json", "ai-consent.json", "store.json.conflict.1760000000000", "ask-health.json.conflict-1760000000000"],
  },
  removeFile: async (p: string) => rm(p),
  readJson: async (_p: string, d: unknown) => d,
  writeJson: async () => {},
  writeJsonOrThrow: async () => {},
}));

beforeEach(() => {
  calls.length = 0;
  stuck.clear();
});

/**
 * The bug this guards: sleep, water and symptoms shipped with storage but no
 * Settings row, so they were unclearable AND survived "Clear all history" —
 * which iterates this very list. Any future slice hits the same trap.
 */
describe("every clearable slice is actually offered", () => {
  it("lists a row for each HistoryKind", () => {
    const listed = new Set(HISTORY_ITEMS.map((i) => i.kind));
    const known: HistoryKind[] = [
      "diary", "weights", "workouts", "askHealth",
      "sleep", "water", "symptoms", "planHistory", "plan",
    ];
    for (const k of known) expect(listed.has(k)).toBe(true);
    expect(listed.size).toBe(known.length);
  });

  it("gives every row a label and a description", () => {
    for (const i of HISTORY_ITEMS) {
      expect(i.label.length).toBeGreaterThan(0);
      expect(i.desc.length).toBeGreaterThan(0);
    }
  });
});

describe("clearAllHistories", () => {
  it("really does clear everything, including the wellbeing slices", async () => {
    await clearAllHistories();
    for (const kind of ["diary", "weights", "workouts", "sleep", "water", "symptoms", "plan"]) {
      expect(calls).toContain(kind);
    }
    // The VFS-backed slices go too.
    expect(calls).toContain("rm:coach.json");
    expect(calls).toContain("rm:ask-health.json");
    expect(calls).toContain("rm:coach-chat.json");
    expect(calls).toContain("rm:plan-archive.json");
    expect(calls).toContain("rm:food-cache.json");
  });

  it("removes the summary ConjureOS Chat reads (ConjureOS #1230)", async () => {
    await clearAllHistories();
    expect(calls).toContain("rm:nutrition-summary.json");
  });

  it("covers every kind in the list, not a hand-maintained subset", async () => {
    await clearAllHistories();
    // One clear per row (some rows clear more than one thing, hence >=).
    expect(calls.length).toBeGreaterThanOrEqual(HISTORY_ITEMS.length);
  });
});

// Bug hunt D8 H13.
describe("a clear that fails", () => {
  it("is named, and the rest is still cleared", async () => {
    stuck.add("ask-health.json");
    vi.spyOn(repo, "clearSleep").mockRejectedValueOnce(new Error("disk full"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await clearAllHistories()).toEqual(["Sleep", "Ask Health"]);
    expect(calls).toContain("symptoms");
    expect(calls).toContain("rm:coach-chat.json");
    expect(calls).toContain("rm:plan-archive.json");
  });

  it("rejects from its own row", async () => {
    const { clearHistory } = await import("./resetData");
    stuck.add("plan-archive.json");
    await expect(clearHistory("planHistory")).rejects.toThrow("disk full");
  });
});

describe("deleteEverything (bug hunt D8 H13)", () => {
  it("also deletes the profile and the saved foods, and keeps what was agreed to", async () => {
    expect(await deleteEverything()).toEqual([]);
    for (const c of ["diary", "plan", "profile", "rm:custom-foods.json", "rm:food-cache.json", "rm:nutrition-summary.json"]) {
      expect(calls).toContain(c);
    }
    expect(calls).toContain("rm:store.json.conflict.1760000000000");
    expect(calls).toContain("rm:ask-health.json.conflict-1760000000000");
    // The store is emptied by its own clears: a missing file reads as "nothing
    // here yet", and another device would put its copy back.
    expect(calls).not.toContain("rm:store.json");
    expect(calls.join()).not.toContain("consent");
  });

  it("leaves the profile and saved foods to it alone", async () => {
    expect(await clearAllHistories()).toEqual([]);
    expect(calls).not.toContain("profile");
    expect(calls).not.toContain("rm:custom-foods.json");
  });
});

/**
 * Older versions kept the retired trainer's memory in `coach.json`, and the
 * questions asked in-app, with that trainer's replies, in `coach-chat.json`.
 * Nothing reads either (Ask Health keeps its own file), and nothing deletes a
 * user's stored data for them, so both stay on disk until the user clears
 * them here.
 */
describe("stored files from older versions", () => {
  it("offers Ask Health as its own row, and it clears both conversation files", async () => {
    const { clearHistory } = await import("./resetData");
    const row = HISTORY_ITEMS.find((i) => i.kind === "askHealth");
    expect(row?.label).toBe("Ask Health");
    expect(row?.desc).toMatch(/Find patterns/);
    await clearHistory("askHealth");
    // Ask Health's own file, and the older one it never reads.
    expect(calls).toEqual(["rm:ask-health.json", "rm:coach-chat.json"]);
  });

  it("clears the old trainer memory with Current plan, the only row that reaches it", async () => {
    const { clearHistory } = await import("./resetData");
    await clearHistory("plan");
    expect(calls).toEqual(["plan", "goals", "rm:coach.json"]);
  });

  it("names no coach and no old name in any row a person reads", () => {
    for (const i of HISTORY_ITEMS) {
      expect(`${i.kind} ${i.label} ${i.desc}`).not.toMatch(/coach|trainer|food questions|about food/i);
    }
  });
});

describe("visibleHistoryItems", () => {
  it("offers the food and wellbeing rows", () => {
    const kinds = visibleHistoryItems().map((i) => i.kind);
    expect(kinds).toContain("diary");
    expect(kinds).toContain("weights");
    expect(kinds).toContain("sleep");
    expect(kinds).toContain("water");
    expect(kinds).toContain("symptoms");
    expect(kinds).toContain("askHealth");
  });

  it("offers the exercise on the ring, which the user can see and add to", () => {
    expect(visibleHistoryItems().map((i) => i.kind)).toContain("workouts");
  });

  it("offers every row: no slice is hidden from Settings", () => {
    expect(visibleHistoryItems()).toEqual(HISTORY_ITEMS);
  });
});
