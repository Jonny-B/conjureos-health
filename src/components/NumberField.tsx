import { useEffect, useRef, useState } from "react";

/** Digits with one point or comma, or "1,200" with commas between thousands.
 *  Nothing starts a thousand with a 0, so "0,125" is an eighth. */
const NUMERIC_SHAPE = /^(\d*([.,]\d*)?|[1-9]\d{0,2}(,\d{3})+(\.\d*)?)$/;

/** What typed text means as a number. A comma is a decimal point ("82,5"),
 *  except before a group of three ("1,200"), unless the box cannot hold a
 *  thousand: 1,250 servings is one and a quarter, never 99. NaN when it is not
 *  a number. */
export function parseTyped(text: string, max = Infinity): number {
  const thousands = /^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(text) && !(max < 1000 && /^\d+,\d+$/.test(text));
  return Number(thousands ? text.replace(/,/g, "") : text.replace(",", "."));
}

/** Pasted text as the box takes it: no spaces around it or before a group of
 *  three ("1 200"), and "1.234,5" as 1234.5. */
function tidy(text: string): string {
  const s = text.trim().replace(/(\d)\s(?=\d{3}(\D|$))/g, "$1");
  return /^[1-9]\d{0,2}(\.\d{3})+,\d*$/.test(s) ? s.replace(/\./g, "").replace(",", ".") : s;
}

interface Props {
  /** The committed numeric value, or undefined when the field is empty. */
  value: number | undefined;
  onChange: (n: number | undefined) => void;
  min?: number;
  max?: number;
  /** Decimal places kept on blur (default 0 = whole numbers). Weight fields
   *  pass 1 so a typed 182.4 isn't silently rounded to 182 when leaving. */
  decimals?: number;
  /** Drop what is past those places instead of rounding: nobody of 17.9 is 18. */
  roundDown?: boolean;
  className?: string;
  placeholder?: string;
  "aria-label"?: string;
}

/**
 * A numeric input that lets you actually type. The old profile/goals form
 * clamped every keystroke, so `Number("")===0` snapped a cleared field to the
 * min and a partial "7" (toward "70") jumped to 25 mid-entry. This holds a
 * RAW STRING while editing, allows empty, emits the parsed value live
 * (unclamped, so multi-digit entry isn't fought), and only clamps + rounds on
 * blur. Same pattern the plan wizard already uses for height/weight. A field
 * nobody typed in is never rounded or reported, so a value more exact than the
 * one shown survives a visit.
 */
export function NumberField({ value, onChange, min, max, decimals = 0, roundDown = false, className = "text-input", placeholder, "aria-label": ariaLabel }: Props) {
  const [raw, setRaw] = useState<string>(value != null ? String(value) : "");
  // Whether the field is currently being edited. Prop→field resync is suppressed
  // while focused (see below).
  const [focused, setFocused] = useState(false);
  // Whether the person has typed since the field was last committed.
  const typedIn = useRef(false);

  // Resync from the outside only when the committed value changes to something
  // the field isn't already showing (e.g. "Use recommended" sets goals). CRUCIAL:
  // never while the field is focused. In a UNIT-CONVERTED field (imperial weight /
  // goal weight) every keystroke emits a value the parent stores as kg (rounded to
  // 0.1) and hands back as a *different* lb number — e.g. typing "1" round-trips to
  // "1.1". Resyncing to that mid-type overwrote the user's digits with the
  // converted value (the "decimals get added while I type" bug) and jumped the
  // caret. While focused, the raw typed string is authoritative; blur clamps/rounds.
  useEffect(() => {
    if (focused) return;
    const typed = raw.trim() === "" ? undefined : parseTyped(raw, max);
    if (value !== typed) setRaw(value != null ? String(value) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, focused]);

  const emit = (s: string) => {
    if (s.trim() === "") {
      onChange(undefined);
      return;
    }
    const n = parseTyped(s, max);
    if (Number.isFinite(n)) onChange(n);
  };

  const commit = () => {
    if (!typedIn.current) return;
    typedIn.current = false;
    if (raw.trim() === "") {
      onChange(undefined);
      return;
    }
    let n = parseTyped(raw, max);
    if (!Number.isFinite(n)) {
      setRaw("");
      onChange(undefined);
      return;
    }
    const p = 10 ** decimals;
    n = (roundDown ? Math.floor(n * p) : Math.round(n * p)) / p;
    if (min != null) n = Math.max(min, n);
    if (max != null) n = Math.min(max, n);
    setRaw(String(n));
    onChange(n);
  };

  return (
    <input
      className={className}
      type="text"
      inputMode={decimals > 0 ? "decimal" : "numeric"}
      value={raw}
      placeholder={placeholder}
      aria-label={ariaLabel}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const v = tidy(e.target.value);
        // Allow only a numeric shape; empty allowed.
        if (NUMERIC_SHAPE.test(v)) {
          typedIn.current = true;
          setRaw(v);
          emit(v);
        }
      }}
      onBlur={() => {
        commit();
        setFocused(false);
      }}
    />
  );
}
