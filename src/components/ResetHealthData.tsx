import { useEffect, useState, type MouseEvent } from "react";
import { getRepository } from "../data/repository";
import { clearAllHistories, clearHistory, deleteEverything, visibleHistoryItems } from "../features/resetData";
import { useSureTap } from "../hooks/useSureTap";

/** Reset health data: in Settings, and on the agreement screen, with only its
 *  last row, for someone who says no and cannot reach Settings. */
export function ResetHealthData({
  everythingOnly = false,
  onBusy,
  onDataCleared,
  onEverythingDeleted,
}: {
  everythingOnly?: boolean;
  onBusy?: (busy: boolean) => void;
  /** Fired after any clear, so that screens re-read their data. */
  onDataCleared?: () => void;
  /** Nothing is left here, nor in the account when `reached`. */
  onEverythingDeleted?: (reached: boolean) => void;
}) {
  return (
    <div className="reset-list">
      <p className="muted small reset-warning">
        {everythingOnly
          ? "Deleting is permanent, here and on your other devices."
          : "Clearing is permanent, here and on your other devices. Only Delete everything, at the end, removes your profile, units, safety check answers and saved foods."}
      </p>
      {!everythingOnly &&
        visibleHistoryItems().map((item) => (
          <ResetRow
            key={item.kind}
            label={item.label}
            desc={item.desc}
            onBusy={onBusy}
            onClear={async () => {
              try {
                await clearHistory(item.kind);
                return [];
              } catch {
                return [item.label];
              } finally {
                onDataCleared?.();
              }
            }}
          />
        ))}
      {!everythingOnly && (
        <ResetRow
          label="Clear all history"
          desc="Everything above, in one go"
          onBusy={onBusy}
          danger
          onClear={async () => {
            const left = await clearAllHistories();
            onDataCleared?.();
            return left;
          }}
        />
      )}
      <ResetRow
        label="Delete everything"
        desc={
          everythingOnly
            ? "Your journal, plan, profile and units, and the foods you saved or corrected"
            : "Everything above, your profile and units, and the foods you saved or corrected"
        }
        question={
          "Delete your journal, plan, profile and saved foods? This can't be undone. " +
          "The record of what you agreed to is kept, and so is any food you sent to the shared food database."
        }
        danger
        onBusy={onBusy}
        onClear={async () => {
          const left = await deleteEverything();
          onDataCleared?.();
          return left;
        }}
        onCleared={onEverythingDeleted}
      />
    </div>
  );
}

/** Whether what was just deleted here is gone from the account as well. */
const reachedAccount = async (): Promise<boolean> =>
  (await getRepository()).deletionsReachedAccount().catch(() => false);

/**
 * One history row in "Reset health data". Destructive, so the button arms on
 * the first tap ("Tap to confirm") and disarms itself after a few seconds —
 * no accidental single-tap wipes, no browser confirm() dialogs (unreliable in
 * the app WebView). A row with a `question` asks it instead, and waits.
 */
function ResetRow({
  label,
  desc,
  question,
  danger = false,
  onBusy,
  onClear,
  onCleared,
}: {
  label: string;
  desc: string;
  question?: string;
  danger?: boolean;
  onBusy?: (busy: boolean) => void;
  /** Resolves with the names of what is still stored: none when it worked. */
  onClear: () => Promise<string[]>;
  /** It is gone here, and from the account too when `reached`. */
  onCleared?: (reached: boolean) => void;
}) {
  const [left, setLeft] = useState<string[]>([]);
  // Deleted here, and not in the account yet.
  const [pending, setPending] = useState(false);
  const [state, setState] = useState<"idle" | "armed" | "busy" | "done">("idle");

  // Both transient states fall back to idle on their own: "armed" disarms if the
  // user walks away without confirming, "done" clears the confirmation tick.
  // Driving them from one effect means the timer is always cleaned up on
  // unmount, and re-clicking mid-countdown restarts it rather than stacking.
  useEffect(() => {
    if (state !== "done" && (state !== "armed" || question)) return;
    const t = window.setTimeout(() => setState("idle"), state === "armed" ? 3500 : 2000);
    return () => window.clearTimeout(t);
  }, [state, question]);

  const tap = useSureTap();
  const click = async (e: MouseEvent) => {
    if (state === "idle") {
      tap.asked();
      setState("armed");
      return;
    }
    if (state !== "armed" || !tap.sure(e)) return;
    setState("busy");
    onBusy?.(true);
    const failed = await onClear().catch(() => [label]);
    const waits = !failed.length && !(await reachedAccount());
    if (!failed.length) onCleared?.(!waits);
    onBusy?.(false);
    setLeft(failed);
    setPending(waits);
    setState(failed.length || waits ? "idle" : "done"); // the effect above returns "done" to idle
  };

  const verb = question ? "Delete" : "Clear";

  return (
    <div className="reset-row">
      <div className="reset-row-text">
        <div className={`reset-row-label${danger ? " danger-text" : ""}`}>{label}</div>
        <div className="muted small">{state === "armed" && question ? question : desc}</div>
        {left.length > 0 && state !== "busy" && (
          <div className="notice notice-error" role="alert">
            Could not delete: {left.join(", ")}. Try again.
          </div>
        )}
        {pending && state !== "busy" && (
          <div className="notice" role="status">
            {question ? "Deleted" : "Cleared"} on this device. It leaves your account the next time Conjure Health is
            open and online.
          </div>
        )}
        {state === "armed" && question && (
          <button className="link-btn" onClick={() => setState("idle")}>
            Keep it
          </button>
        )}
      </div>
      <button
        className={`btn reset-btn${state === "armed" || danger ? " danger" : ""}`}
        disabled={state === "busy"}
        onClick={(e) => void click(e)}
      >
        {state === "idle"
          ? verb
          : state === "armed"
            ? question
              ? "Delete it all"
              : "Tap to confirm"
            : state === "busy"
              ? question
                ? "Deleting…"
                : "Clearing…"
              : question
                ? "Deleted ✓"
                : "Cleared ✓"}
      </button>
    </div>
  );
}
