import { useRef, type MouseEvent } from "react";

/** The second tap of a double tap comes within about this long of the first. */
const DOUBLE_TAP_MS = 500;

/**
 * For a button that asks "Tap to confirm" in its own place: the second tap of a
 * double tap lands on the question, and is not an answer to it.
 */
export function useSureTap() {
  const askedAt = useRef(-Infinity);
  return {
    asked: () => void (askedAt.current = performance.now()),
    /** A keyboard's click has no detail, and is never the second of two taps. */
    sure: (e: MouseEvent) => e.detail === 0 || performance.now() - askedAt.current > DOUBLE_TAP_MS,
  };
}
