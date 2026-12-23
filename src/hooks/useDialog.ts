/**
 * Makes a sheet or an overlay a dialog for the keyboard and a screen reader.
 *
 *   const { layer, dialog, close } = useDialog("Edit item", onClose, saving);
 *   <div className="backdrop" {...layer}><div className="sheet" {...dialog}>…
 *
 * It says what it is and its name; focus moves in when it opens and goes back
 * to what opened it; Tab stays inside; Escape or a press on the layer around it
 * closes it. With one over another only the top one answers. While `hold` is
 * true (something is being saved or paid for, and closing would lose it or how
 * it went) nothing closes it, so give `close` to its own Close button too.
 *
 * It names no app and needs nothing but React: other apps take it as it is.
 */

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";

interface OpenDialog {
  el: HTMLElement;
  /** What to give focus back to, best first. */
  openers: HTMLElement[];
}

/** The open dialogs, the top one last. */
const open: OpenDialog[] = [];

/** The controls inside `root` that Tab reaches, in page order. */
function tabbable(root: HTMLElement): HTMLElement[] {
  const all = root.querySelectorAll<HTMLElement>(
    'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]',
  );
  return [...all].filter((el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length > 0);
}

/** What had focus, then what the dialog it was in would have given focus back
 *  to: one dialog can close as the next one opens. */
function openersNow(): HTMLElement[] {
  if (typeof document === "undefined") return [];
  const had = document.activeElement;
  const before = open[open.length - 1]?.openers ?? [];
  return had instanceof HTMLElement && had !== document.body ? [had, ...before] : before;
}

export function useDialog(name: string, onClose: () => void, hold = false) {
  // State, not a ref: a component may draw its dialog later than it starts.
  const [el, ref] = useState<HTMLDivElement | null>(null);
  // Read while rendering: an autoFocus inside moves focus before any effect.
  const [openers] = useState(openersNow);
  const latest = useRef({ onClose, hold });
  latest.current = { onClose, hold };
  const close = useCallback(() => {
    if (!latest.current.hold) latest.current.onClose();
  }, []);

  const pressedInside = useRef(false);

  useEffect(() => {
    if (!el) return;
    const me: OpenDialog = { el, openers };
    // On top, unless it opened with another already inside it: a child's effect
    // runs first, and the inner one is the one in front.
    const inner = open.findIndex((d) => el.contains(d.el));
    open.splice(inner < 0 ? open.length : inner, 0, me);
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });

    // On the document, because focus is on the page when the control that had it
    // was disabled or went away.
    const onKeyDown = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me || e.defaultPrevented || e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        const controls = tabbable(el);
        const at = controls.indexOf(document.activeElement as HTMLElement);
        const inside = el.contains(document.activeElement);
        // Mid-way the browser's own step is right.
        const leaving = e.shiftKey ? at <= 0 : at === controls.length - 1 || !inside;
        if (!leaving) return;
        e.preventDefault();
        (controls[e.shiftKey ? controls.length - 1 : 0] ?? el).focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      open.splice(open.indexOf(me), 1);
      // Unless closing it put focus somewhere on purpose.
      const now = document.activeElement;
      if (now && now !== document.body && now.isConnected) return;
      for (const back of [...openers, ...open.map((d) => d.el).reverse()]) {
        if (back.isConnected) back.focus({ preventScroll: true });
        if (document.activeElement === back) return;
      }
    };
  }, [el, openers, close]);

  return {
    close,
    layer: {
      // Text selected inside and let go of out here clicks the layer too.
      onMouseDown: (e: MouseEvent) => {
        pressedInside.current = e.target !== e.currentTarget;
      },
      onClick: (e: MouseEvent) => {
        if (e.target === e.currentTarget && !pressedInside.current) close();
      },
    },
    dialog: { ref, role: "dialog", "aria-modal": true, "aria-label": name, tabIndex: -1 } as const,
  };
}
