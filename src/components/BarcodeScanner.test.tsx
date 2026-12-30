// @vitest-environment jsdom
/** The camera is on only while the scanner is on screen and showing it. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BarcodeScanner } from "./BarcodeScanner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The scanner on screen, with the camera question up until `allow`. */
async function open(onError?: (message: string) => void) {
  const stop = vi.fn();
  const track = { stop, getCapabilities: () => ({}) };
  let answer = (_: unknown) => {};
  const asked = new Promise((r) => (answer = r));
  vi.stubGlobal("BarcodeDetector", class { detect = async () => []; });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => asked } });
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<BarcodeScanner onDetected={() => {}} onError={onError} />));
  const allow = () => act(async () => answer({ getTracks: () => [track], getVideoTracks: () => [track] }));
  return { stop, allow, close: () => act(async () => root.unmount()) };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("BarcodeScanner", () => {
  it("turns the camera off when it is allowed after the scanner was closed", async () => {
    const { stop, allow, close } = await open();
    await close();
    await allow();
    expect(stop).toHaveBeenCalled();
  });

  it("turns the camera off when its picture will not play", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(new Error("no picture"));
    const onError = vi.fn();
    const { stop, allow, close } = await open(onError);
    await allow();
    expect(onError).toHaveBeenCalledWith("no picture");
    expect(stop).toHaveBeenCalled();
    await close();
  });
});
