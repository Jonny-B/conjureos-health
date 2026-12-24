// @vitest-environment jsdom
/**
 * The app left open overnight (bug hunt D8 H3): what is logged in the morning
 * goes to the new day, unless the person had picked another one.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const addWater = vi.fn(async (_w: { date: string; ml: number }) => {});
vi.mock("./bridge/actions", () => ({ registerActions: async () => {} }));
vi.mock("./features/healthConsent", async (orig) => ({
  ...(await orig<typeof import("./features/healthConsent")>()),
  loadHealthConsent: async () => true,
}));
vi.mock("./features/aiConsent", async (orig) => ({
  ...(await orig<typeof import("./features/aiConsent")>()),
  hasAiJournalConsent: async () => false,
}));
vi.mock("./bridge/intents", () => ({ readLaunchIntent: async () => null }));
vi.mock("./features/exercise", async (orig) => ({
  ...(await orig<typeof import("./features/exercise")>()),
  exerciseCaloriesForDate: async () => 0,
}));
vi.mock("./data/repository", () => {
  const repo = new Proxy({} as Record<string, unknown>, {
    get: (_t, key) =>
      key === "then"
        ? undefined
        : key === "addWater"
          ? addWater
          : async () =>
              key === "getGoals"
                ? { calories: 2000, protein: 120, carbs: 200, fat: 67 }
                : String(key).startsWith("list")
                  ? []
                  : null,
  });
  return { getRepository: async () => repo };
});

const { App } = await import("./App");

let container: HTMLDivElement;
let root: Root;
beforeEach(async () => {
  addWater.mockClear();
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(2026, 11, 22, 22, 0));
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<App />));
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const day = () => container.querySelector(".date-label")!.textContent;
const drink = async () => {
  const b = [...container.querySelectorAll("button")].find((x) => /^\+\s?250/.test(x.textContent ?? ""))!;
  await act(async () => b.click());
  await settle();
  return addWater.mock.calls.at(-1)![0].date;
};

it.each([
  ["the window comes back", () => document.dispatchEvent(new Event("visibilitychange"))],
  ["it gets focus", () => window.dispatchEvent(new Event("focus"))],
  ["a minute passes on screen", () => vi.advanceTimersByTime(60_000)],
])("moves to the new day when %s", async (_name, wake) => {
  expect(await drink()).toBe("2026-12-22");
  vi.setSystemTime(new Date(2026, 11, 23, 8, 0));
  await act(async () => void wake());
  await settle();
  expect(day()).toBe("Today");
  expect(await drink()).toBe("2026-12-23");
});

it("stays on a day the person picked", async () => {
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Previous day"]')!.click());
  await settle();
  vi.setSystemTime(new Date(2026, 11, 23, 8, 0));
  await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  await settle();
  expect(await drink()).toBe("2026-12-21");
});
