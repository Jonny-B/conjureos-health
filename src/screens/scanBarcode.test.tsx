// @vitest-environment jsdom
/**
 * The Scan tab: a lookup nobody answered can be tried again and is not called
 * a miss (bug hunt D8 H8, H28), a 6-digit barcode can be typed (H27), and the
 * camera keeps looking for as long as it is open (H26).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LookupUnansweredError } from "../features/foods/http";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lookupBarcode = vi.fn();
vi.mock("../features/foods/foodSearch", async (orig) => ({
  ...(await orig<typeof import("../features/foods/foodSearch")>()),
  lookupBarcode: (...a: unknown[]) => lookupBarcode(...a),
}));
vi.mock("../features/recentFoods", () => ({ recentFoodsForMeal: async () => [] }));

const { AddFoodScreen } = await import("./AddFoodScreen");
const { scanFromVideo } = await import("../features/barcode");

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  lookupBarcode.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const tap = (label: string) => act(async () => button(label).click());

async function typeBarcode(code: string) {
  await act(async () =>
    root.render(
      <AddFoodScreen date="2026-10-20" defaultMeal="lunch" defaultMode="scan" onLogged={() => {}} onCancel={() => {}} />,
    ),
  );
  await tap("Enter barcode");
  const input = container.querySelector<HTMLInputElement>('input[placeholder="Barcode number"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, code);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Scan", () => {
  it("offers to try again when nobody answered, and does not say it checked", async () => {
    lookupBarcode.mockRejectedValueOnce(new LookupUnansweredError("01234565"));
    await typeBarcode("01234565");
    await tap("Look up");
    expect(container.textContent).toContain("did not answer");
    expect(container.textContent).not.toContain("We checked");
    expect(container.textContent).not.toContain("Looking up");
    lookupBarcode.mockResolvedValueOnce(null);
    await tap("Try again");
    expect(lookupBarcode).toHaveBeenLastCalledWith("01234565");
    expect(container.textContent).toContain("No match");
  });

  it("takes a 6-digit barcode", async () => {
    await typeBarcode("012345");
    expect(button("Look up").disabled).toBe(false);
  });

  it("is still looking after an hour", async () => {
    vi.useFakeTimers();
    const detect = vi.fn(async () => [] as { rawValue: string }[]);
    vi.stubGlobal("BarcodeDetector", class { detect = detect; });
    const video = { readyState: 4, videoWidth: 100 } as HTMLVideoElement;
    const found = scanFromVideo(video);
    await vi.advanceTimersByTimeAsync(3_600_000);
    detect.mockResolvedValue([{ rawValue: "012345" }]);
    await vi.advanceTimersByTimeAsync(300);
    expect(await found).toBe("012345");
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
