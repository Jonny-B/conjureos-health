// @vitest-environment jsdom
/**
 * Agreeing while the agreement cannot be saved, from the home card and the
 * Journal: nothing is sent, the sheet says so, and the question is still
 * there for the next try (bug hunt D8 H23). Also: no Print button in the
 * phone app, whose web view cannot print (H31).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { todayISO } from "../features/diary";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const files: Record<string, string> = {};
let failWrites = false;
const write = async (p: string, v: unknown) => {
  if (failWrites) throw new Error("disk full");
  files[p] = JSON.stringify(v);
};
vi.mock("../bridge/vfs", () => ({
  readJson: async (p: string, d: unknown) => (files[p] ? JSON.parse(files[p]!) : d),
  writeJson: write,
  writeJsonOrThrow: write,
}));
const complete = vi.fn(async (_r: { messages: { content: string }[] }) => "ok");
vi.mock("../bridge/ai", async (orig) => ({
  ...(await orig<typeof import("../bridge/ai")>()),
  complete,
  isAiAvailable: () => true,
}));
vi.mock("../data/repository", () => ({
  getRepository: async () =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, key) =>
        key === "then"
          ? undefined
          : async (d: string) =>
              key === "listSymptoms" && d === todayISO()
                ? [{ id: "s", date: d, label: "Hives", loggedAt: new Date().toISOString() }]
                : String(key).startsWith("list")
                  ? []
                  : null,
    }),
}));
vi.mock("../features/exercise", () => ({ listCompletedWorkouts: async () => [], removeSession: async () => {} }));

const { AskHealthCard } = await import("../components/AskHealthCard");
const { JournalScreen } = await import("./JournalScreen");
const { AI_AGREEMENT_NOT_SAVED } = await import("../features/aiConsent");

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  complete.mockClear();
  failWrites = true;
  for (const k of Object.keys(files)) delete files[k];
  Element.prototype.scrollIntoView = () => {};
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as { ReactNativeWebView?: unknown }).ReactNativeWebView;
});
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const button = (label: string) => [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const tap = async (label: string) => {
  await act(async () => button(label)!.click());
  await settle();
};

describe("an agreement that could not be saved (H23)", () => {
  it("keeps the home card's question", async () => {
    const onAsk = vi.fn();
    await act(async () => root.render(<AskHealthCard onAsk={onAsk} />));
    const input = container.querySelector<HTMLInputElement>(".ask-input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Is tofu a protein?");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await tap("Ask");
    await tap("Send and ask");
    expect(onAsk).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(AI_AGREEMENT_NOT_SAVED);
    failWrites = false;
    await tap("Send and ask");
    expect(onAsk).toHaveBeenCalledWith("Is tofu a protein?");
    expect(button("Send and ask")).toBeUndefined();
  });

  it("keeps Find patterns waiting", async () => {
    await act(async () => root.render(<JournalScreen units="metric" nonce={0} />));
    await settle();
    await tap("Find patterns");
    await tap("Send and find patterns");
    expect(complete).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(AI_AGREEMENT_NOT_SAVED);
    failWrites = false;
    await tap("Send and find patterns");
    expect(complete.mock.calls[0]?.[0].messages.at(-1)?.content).toContain("Hives");
  });
});

describe("Print (H31)", () => {
  const journal = async () => {
    await act(async () => root.render(<JournalScreen units="metric" nonce={0} />));
    await settle();
  };

  it("is offered in a browser", async () => {
    window.print = () => {};
    await journal();
    expect(button("Print")).toBeDefined();
  });

  it("is not offered in the phone app", async () => {
    (window as { ReactNativeWebView?: unknown }).ReactNativeWebView = {};
    await journal();
    expect(button("Print")).toBeUndefined();
    expect(button("Find patterns")).toBeDefined();
  });
});
