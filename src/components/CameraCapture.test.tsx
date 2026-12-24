// @vitest-environment jsdom
/**
 * A picked photo is drawn down before it is sent, and one that cannot be
 * opened is refused in plain words (bug hunt D8 H12). jsdom has no pictures,
 * so the browser's decoder and canvas are stand-ins here.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CameraCapture } from "./CameraCapture";
import { PHOTO_NOT_READ } from "../features/photo";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let opens = true;
const drawn: number[][] = [];
let container: HTMLDivElement;
let root: Root;
const onCapture = vi.fn();

beforeEach(async () => {
  opens = true;
  drawn.length = 0;
  onCapture.mockClear();
  URL.createObjectURL = () => "blob:photo";
  URL.revokeObjectURL = () => {};
  vi.stubGlobal("Image", class {
    src = "";
    naturalWidth = 3024;
    naturalHeight = 4032;
    async decode() {
      if (!opens) throw new Error("not a picture");
    }
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    fillRect() {},
    drawImage: (_i: unknown, ...a: number[]) => drawn.push(a),
  } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, cb) {
    cb({ arrayBuffer: async () => new TextEncoder().encode(`${this.width}x${this.height}`).buffer } as Blob);
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(<CameraCapture onCapture={onCapture} />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const pick = async (file: File) => {
  const input = [...container.querySelectorAll<HTMLInputElement>('input[type="file"]')].at(-1)!;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await act(async () => new Promise((r) => setTimeout(r, 10)));
};

it("draws a phone's photo down to 1568 pixels and sends a JPEG", async () => {
  await pick(new File(["the whole 4 MB"], "dinner.png", { type: "image/png" }));
  expect(drawn).toEqual([[0, 0, 3024, 4032, 0, 0, 1176, 1568]]);
  const sent = onCapture.mock.calls[0]![0];
  expect(sent.mediaType).toBe("image/jpeg");
  expect(atob(sent.data)).toBe("1176x1568");
});

it("says so when the photo cannot be opened, and takes the next one", async () => {
  opens = false;
  await pick(new File(["heic"], "IMG_1.HEIC", { type: "image/heic" }));
  expect(onCapture).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(PHOTO_NOT_READ);
  opens = true;
  await pick(new File(["jpeg"], "a.jpg", { type: "image/jpeg" }));
  expect(onCapture).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
