// @vitest-environment jsdom
/**
 * What another device saved shows in an app that is already open (bug hunt D8,
 * Health H2): when it comes back to the front, and while it stays there. The
 * real store runs over a stand-in for the host's files.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { App } from "./App";
import { __resetRepository } from "./data/repository";
import { mergeStores } from "./data/mergeStores";
import { todayISO } from "./features/diary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const files = new Map<string, string>();
let mtime = 0;
let reads = 0;
let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  localStorage.clear();
  files.clear();
  reads = 0;
  const empty = { v: 3, profile: null, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [] };
  files.set("store.json", JSON.stringify(empty));
  files.set("health-consent.json", JSON.stringify({ version: 1, acceptedAt: "2026-01-01T00:00:00.000Z" }));
  (window as unknown as { __vfs?: unknown }).__vfs = {
    read: async (p: string) => {
      if (p === "store.json") reads++;
      const text = files.get(p);
      if (text === undefined) throw new Error(`Not a file: "${p}"`);
      return text;
    },
    write: async (p: string, text: string) => void (files.set(p, text), mtime++),
    exists: async (p: string) => files.has(p),
    ls: async () => [...files.keys()],
    mkdir: async () => {},
    rm: async (p: string) => void files.delete(p),
    stat: async (p: string) => ({ type: "file", size: files.get(p)!.length, modifiedAt: new Date(mtime).toISOString() }),
  };
  __resetRepository();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(<App />));
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as unknown as { __vfs?: unknown }).__vfs;
  vi.useRealTimers();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 30))));

/** ConjureOS brings the file another device saved. */
function arrives(saved: object): void {
  const here = JSON.parse(files.get("store.json")!);
  files.set("store.json", JSON.stringify(mergeStores(here, { ...here, sync: undefined, updatedAt: new Date().toISOString(), ...saved })));
  mtime++;
}

const food = (calories: number) => ({
  id: `${calories}`, date: todayISO(), loggedAt: new Date().toISOString(), meal: "lunch", quantity: 1,
  food: { id: "x", source: "custom", name: "Soup", perServing: { calories, protein: 6, carbs: 1, fat: 5 }, servingSize: "1" },
});

it("shows what arrived when it comes back to the front", async () => {
  expect(host.textContent).not.toContain("70 eaten");
  arrives({ diary: [food(70)] });
  await act(async () => void window.dispatchEvent(new Event("focus")));
  await settle();
  expect(host.textContent).toContain("70 eaten");
});

it("shows what arrives while it stays there, and reads the file only when it changed", async () => {
  arrives({ diary: [food(90)] });
  await act(async () => void vi.advanceTimersByTime(15_000));
  await settle();
  expect(host.textContent).toContain("90 eaten");
  reads = 0;
  for (let i = 0; i < 4; i++) {
    await act(async () => void vi.advanceTimersByTime(15_000));
    await settle();
  }
  // One more look at what this app itself may have written, then none.
  expect(reads).toBeLessThanOrEqual(1);
});
