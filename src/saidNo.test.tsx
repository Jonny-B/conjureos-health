// @vitest-environment jsdom
/**
 * "Not now" on the agreement screen, over the real store (bug hunt D8, merge
 * review): someone who saved things before is not told nothing is saved, and
 * can delete it all from there. Settings is out of reach without the agreement.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { App } from "./App";
import { __resetRepository } from "./data/repository";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const files = new Map<string, string>();
const EMPTY = { v: 3, profile: null, goals: null, diary: [], weights: [], plan: null, dayLogs: {}, workoutSessions: [], sleep: [], water: [], symptoms: [] };
let host: HTMLDivElement;
let root: Root;
let failRm = false;

beforeEach(() => {
  localStorage.clear();
  files.clear();
  failRm = false;
  (window as unknown as { __vfs?: unknown }).__vfs = {
    read: async (p: string) => {
      const text = files.get(p);
      if (text === undefined) throw new Error(`Not a file: "${p}"`);
      return text;
    },
    write: async (p: string, text: string) => void files.set(p, text),
    exists: async (p: string) => files.has(p),
    ls: async () => [...files.keys()],
    mkdir: async () => {},
    rm: async (p: string) => {
      if (failRm) throw new Error("EIO");
      files.delete(p);
    },
    stat: async (p: string) => ({ type: "file", size: files.get(p)!.length, modifiedAt: "2026-12-23T00:00:00.000Z" }),
  };
  __resetRepository();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as unknown as { __vfs?: unknown }).__vfs;
});

const settle = () => act(async () => new Promise((r) => setTimeout(r, 60)));
const open = async () => {
  await act(async () => root.render(<App />));
  await settle();
};
const tap = async (label: string) => {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`no "${label}" in: ${host.textContent}`);
  await act(async () => b.click());
  await settle();
};
const WEIGHT = { date: "2026-12-20", weightKg: 70 };

it("someone new is told nothing they do here is saved, and there is nothing to delete", async () => {
  await open();
  await tap("Not now");
  expect(host.textContent).toContain("Nothing you do here is saved.");
  expect(host.textContent).not.toContain("Delete everything");
});

it("someone with a record in their account hears it is still here, and can delete all of it", async () => {
  files.set("store.json", JSON.stringify({ ...EMPTY, weights: [WEIGHT] }));
  files.set("ask-health.json", "[]");
  await open();
  await tap("Not now");
  expect(host.textContent).not.toContain("Nothing you do here is saved.");
  expect(host.textContent).toContain("What you saved before is still here.");
  await tap("Delete");
  expect(files.get("store.json")).toContain("2026-12-20");
  await tap("Delete it all");
  expect(files.get("store.json") ?? "").not.toContain("2026-12-20");
  expect(files.has("ask-health.json")).toBe(false);
  expect(host.textContent).not.toContain("What you saved before is still here.");
  expect(host.textContent).toContain("What you saved before is deleted. You can close the app.");
  await tap("Not now");
  expect(host.textContent).toContain("Nothing you do here is saved.");
});

it("a delete that fails says so, and it is still here", async () => {
  files.set("store.json", JSON.stringify({ ...EMPTY, weights: [WEIGHT] }));
  files.set("ask-health.json", "[]");
  await open();
  await tap("Not now");
  failRm = true;
  await tap("Delete");
  await tap("Delete it all");
  expect(host.textContent).toContain("Could not delete: Ask Health");
  expect(host.textContent).toContain("What you saved before is still here.");
});

it("a copy of a file two devices changed counts, and goes too", async () => {
  files.set("ask-health.json.conflict.1766000000000", "[]");
  files.set("health-consent.json.conflict.1766000000000", "null");
  await open();
  await tap("Not now");
  expect(host.textContent).toContain("What you saved before is still here.");
  await tap("Delete");
  await tap("Delete it all");
  expect(files.has("ask-health.json.conflict.1766000000000")).toBe(false);
  await tap("Not now");
  expect(host.textContent).toContain("Nothing you do here is saved.");
});

it("does not say the account is empty while it is not known to be", async () => {
  localStorage.setItem("conjure-fitness:store:v2", JSON.stringify({ ...EMPTY, weights: [WEIGHT] })); // and the account's file has not come
  await open();
  await tap("Not now");
  await tap("Delete");
  await tap("Delete it all");
  expect(host.textContent).toContain("What you saved before is deleted on this device.");
  expect(host.textContent).toContain("It leaves your account the next time Conjure Health is open and online.");
  expect(host.textContent).not.toContain("You can close the app.");
});
