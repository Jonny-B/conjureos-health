// @vitest-environment jsdom
/** Every sheet is a dialog for the keyboard and a screen reader (live finding L38). */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDialog } from "./useDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Sheet({ name, onClose, hold, children }: { name: string; onClose: () => void; hold?: boolean; children?: React.ReactNode }) {
  const { layer, dialog, close } = useDialog(name, onClose, hold);
  return (
    <div className={`layer-${name}`} {...layer}>
      <div {...dialog}>
        <button onClick={close}>{`Close ${name}`}</button>
        <button disabled>Off</button>
        <input aria-label={`Box ${name}`} />
      </div>
      {children}
    </div>
  );
}

let hold = false;
/** A page with a button that opens a sheet, which opens another. */
function Page() {
  const [first, setFirst] = useState(false);
  const [second, setSecond] = useState(false);
  return (
    <>
      <button onClick={() => setFirst(true)}>Open</button>
      <button>Behind</button>
      {first && (
        <Sheet name="one" onClose={() => setFirst(false)} hold={hold}>
          <button onClick={() => setSecond(true)}>More</button>
          <button
            onClick={() => {
              setFirst(false);
              setSecond(true);
            }}
          >
            Instead
          </button>
        </Sheet>
      )}
      {second && <Sheet name="two" onClose={() => setSecond(false)} />}
    </>
  );
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  hold = false;
  // jsdom lays nothing out, so nothing would count as visible.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Page />));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const button = (text: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === text)!;
const press = (text: string) =>
  act(async () => {
    button(text).focus();
    button(text).click();
  });
/** Whether the page took the key away from the browser. */
const key = async (k: string, shiftKey = false) => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true });
  await act(async () => void (document.activeElement ?? document.body).dispatchEvent(e));
  return e.defaultPrevented;
};
const dialogs = () => [...container.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute("aria-label"));

describe("a sheet", () => {
  it("is a named dialog, takes focus, and gives it back when Escape closes it", async () => {
    await press("Open");
    const d = container.querySelector('[role="dialog"]')!;
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(dialogs()).toEqual(["one"]);
    expect(document.activeElement).toBe(d);
    await key("Escape");
    expect(dialogs()).toEqual([]);
    expect(document.activeElement).toBe(button("Open"));
  });

  it("keeps Tab inside, from the last control to the first and back", async () => {
    await press("Open");
    const box = container.querySelector<HTMLInputElement>('[aria-label="Box one"]')!;
    box.focus();
    expect(await key("Tab")).toBe(true);
    expect(document.activeElement).toBe(button("Close one"));
    expect(await key("Tab", true)).toBe(true);
    expect(document.activeElement).toBe(box);
    // The browser's own step inside is left alone.
    button("Close one").focus();
    expect(await key("Tab")).toBe(false);
    // Focus lost to the page, as when the button that had it goes, comes back.
    (document.activeElement as HTMLElement).blur();
    await key("Tab");
    expect(document.activeElement).toBe(button("Close one"));
  });

  it("closes on a press beside it, not on one inside", async () => {
    await press("Open");
    await act(async () => container.querySelector<HTMLElement>('[role="dialog"]')!.click());
    expect(dialogs()).toEqual(["one"]);
    await act(async () => container.querySelector<HTMLElement>(".layer-one")!.click());
    expect(dialogs()).toEqual([]);
  });

  it("is not closed by anything while something in it is being saved", async () => {
    hold = true;
    await press("Open");
    await key("Escape");
    await press("Close one");
    await act(async () => container.querySelector<HTMLElement>(".layer-one")!.click());
    expect(dialogs()).toEqual(["one"]);
  });

  it("leaves an Escape alone that something inside already used", async () => {
    await press("Open");
    const box = container.querySelector<HTMLInputElement>('[aria-label="Box one"]')!;
    box.addEventListener("keydown", (e) => e.preventDefault());
    box.focus();
    await key("Escape");
    expect(dialogs()).toEqual(["one"]);
  });
});

describe("one sheet over another", () => {
  it("answers alone, then hands back to the one below", async () => {
    await press("Open");
    await press("More");
    expect(dialogs()).toEqual(["one", "two"]);
    await key("Escape");
    expect(dialogs()).toEqual(["one"]);
    expect(document.activeElement).toBe(button("More"));
    await key("Escape");
    expect(dialogs()).toEqual([]);
    expect(document.activeElement).toBe(button("Open"));
  });

  it("goes back to the page's button when the first closed as the second opened", async () => {
    await press("Open");
    await press("Instead");
    expect(dialogs()).toEqual(["two"]);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("two");
    await key("Escape");
    expect(document.activeElement).toBe(button("Open"));
  });
});
