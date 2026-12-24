// @vitest-environment jsdom
/** A save that failed while the plan wizard had the screen was told to nobody:
 *  the notice was not on that screen, and listened too late on the next. */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { dismissFailure, reportSaveFailure, sayNotSaved } from "../data/saveFailure";
import { SaveFailedNotice } from "./SaveFailedNotice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
const shown = () => container.querySelector('[role="alert"] span')?.textContent ?? null;
const mount = async () => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<SaveFailedNotice />));
};
beforeEach(dismissFailure);
afterEach(async () => act(async () => root.unmount()));

it("says what failed before it was on screen, until it is dismissed", async () => {
  reportSaveFailure("your plan", new Error("offline"));
  await mount();
  expect(shown()).toBe("We couldn't save your plan. Please try again.");
  await act(async () => container.querySelector("button")!.click());
  expect(shown()).toBeNull();
  await act(async () => root.unmount());
  await mount();
  expect(shown()).toBeNull();
});

it("says a new one while it is on screen", async () => {
  await mount();
  expect(shown()).toBeNull();
  await act(async () => sayNotSaved("This plan was removed."));
  expect(shown()).toBe("This plan was removed.");
});
