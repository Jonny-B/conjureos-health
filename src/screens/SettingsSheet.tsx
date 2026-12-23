import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { DEFAULT_PROFILE, type Goals, type Profile } from "../types";
import { getRepository } from "../data/repository";
import { reportSaveFailure } from "../data/saveFailure";
import { CloseIcon } from "../components/icons";
import { useScrollLock } from "../hooks/useScrollLock";
import { clearAllHistories, clearHistory, deleteEverything, visibleHistoryItems } from "../features/resetData";
import { withSafetyAnswers } from "../features/plan/planService";
import { HealthDataPolicy } from "../components/HealthDataPolicy";
import { useAiAgreement } from "../components/useAiAgreement";
import {
  AI_AGREEMENT_NOT_SAVED,
  AI_FEATURES,
  AI_WITHDRAW_NOT_SAVED,
  aiAgreementState,
  aiWithdrawalNotSaved,
  consentIsCurrent,
  readAiJournalConsent,
  setAiJournalNotes,
  withdrawAiJournalConsent,
} from "../features/aiConsent";
import type { AiJournalConsent } from "../types";
import { useDialog } from "../hooks/useDialog";
import { useSureTap } from "../hooks/useSureTap";

/**
 * Settings (the cog) — strictly "about your app", NOT a plan editor.
 *
 * Everything that authors a plan (goal, dates, body stats) and the manual
 * daily-targets override live on the Plan tab, so this sheet is just the units
 * preference, privacy, and the reset-health-data tools.
 */
export function SettingsSheet({
  goals,
  profile,
  onClose,
  onSave,
  onDataCleared,
  onWithdrawHealthConsent,
}: {
  goals: Goals;
  profile: Profile | null;
  onClose: () => void;
  onSave: (goals: Goals, profile: Profile) => void;
  /** Fired after any history clear so screens re-read their data. */
  onDataCleared?: () => void;
  /** Withdraw consent to collect health data: App returns to the consent screen. */
  onWithdrawHealthConsent?: () => void;
}) {
  const [units, setUnitsState] = useState<Profile["units"]>(profile?.units ?? "metric");
  const [consent, setConsent] = useState<AiJournalConsent | undefined>(undefined);
  // The person said no when ConjureOS Chat asked (ConjureOS #1230).
  const [refused, setRefused] = useState(false);
  const [policyOpen, setPolicyOpen] = useState(false);
  // A withdrawal of the AI agreement in this session could not be saved.
  const [aiNotSaved, setAiNotSaved] = useState(aiWithdrawalNotSaved);
  const [withdrawing, setWithdrawing] = useState(false);
  const [clearing, setClearing] = useState(false);
  // Giving the agreement here, not only from a feature that asks for it: the
  // food estimates ConjureOS's assistant and other apps ask for are refused
  // with a line that sends the person here (bridge/actions.ts,
  // NEEDS_AI_CONSENT), and nothing in the app asks for those.
  const ai = useAiAgreement("settings");
  useScrollLock();

  /**
   * Withdraw the AI agreement, which every feature in `AI_FEATURES` needs
   * (owner decision 2026-10-29, ConjureOS #1163). It holds at once,
   * before and whatever the save does (features/aiConsent.ts), so the sheet
   * shows it withdrawn straight away; a save that failed is said here, with a
   * retry, because the next session reads the profile. Calling it again is
   * the retry.
   */
  const withdrawAiAgreement = async () => {
    setConsent(undefined);
    setWithdrawing(true);
    try {
      await withdrawAiJournalConsent();
    } finally {
      setWithdrawing(false);
      setAiNotSaved(aiWithdrawalNotSaved());
    }
  };

  // The agreement on file for sending journal data to the AI. Re-read on open
  // rather than passed in, so it reflects an accept made on the Journal tab
  // in this same session, and again whenever it is given or withdrawn here.
  useEffect(() => {
    void readAiJournalConsent().then(setConsent);
    void aiAgreementState().then((st) => setRefused(st === "refused"));
  }, [ai.agreed]);

  // Units is a display preference — apply + persist it the instant it's tapped
  // (not only on Save, which is easy to miss), so the choice can never be lost
  // by closing the sheet. With no stored profile it is saved on one marked
  // `placeholderStats`, so nothing takes the default numbers for the person's.
  // The profile is read from the store first: App's copy can be missing while a
  // stored one exists, and a DEFAULT profile saved over it once reverted real
  // stats.
  const setUnits = async (u: Profile["units"]) => {
    if (u === units) return;
    setUnitsState(u);
    try {
      const repo = await getRepository();
      const current = profile ?? (await repo.getProfile()) ?? { ...DEFAULT_PROFILE, placeholderStats: true as const };
      const next: Profile = { ...withSafetyAnswers(current, await repo.getPlan()), units: u };
      await repo.saveProfile(next);
      onSave(goals, next);
    } catch (err) {
      setUnitsState(units);
      reportSaveFailure("your units", err);
    }
  };

  // Up until a delete or a withdrawal has said how it went.
  const { layer, dialog, close } = useDialog("Settings", onClose, clearing || withdrawing);

  return (
    <div className="sheet-backdrop" {...layer}>
      <div className="sheet" {...dialog}>
        <header className="sheet-head">
          <h2>Settings</h2>
          <button className="icon-btn" aria-label="Close" onClick={close}>
            <CloseIcon size={20} />
          </button>
        </header>

        <div className="sheet-body">
          <Field label="Units">
            <div className="chip-row">
              {(["metric", "imperial"] as const).map((u) => (
                <button
                  key={u}
                  type="button"
                  aria-pressed={units === u}
                  className={`chip${units === u ? " active" : ""}`}
                  onClick={() => void setUnits(u)}
                >
                  {u === "metric" ? "Metric (kg, cm)" : "Imperial (lb, in)"}
                </button>
              ))}
            </div>
          </Field>
          <p className="muted small">
            Your stats, goals, dates and daily targets live in{" "}
            <strong>Edit plan</strong> on the Plan tab. Changing them there recalculates your targets.
          </p>

          <div className="section-label">Privacy</div>
          <div className="privacy-block">
            <p className="muted small">
              Your journal stays on your device and in your ConjureOS account. These features
              send what they need to an AI, and only with the agreement below:
            </p>
            <ul className="consent-list consent-features">
              {AI_FEATURES.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
            {consentIsCurrent(consent) ? (
              <>
                <p className="muted small">
                  You agreed on {new Date(consent!.acceptedAt).toLocaleDateString()}. Symptom
                  notes are <strong>{consent!.includeNotes ? "included" : "not included"}</strong>.
                </p>
                <label className="consent-toggle">
                  <input
                    type="checkbox"
                    checked={consent!.includeNotes}
                    onChange={async (e) => {
                      const includeNotes = e.target.checked;
                      await setAiJournalNotes(includeNotes);
                      setConsent(await readAiJournalConsent());
                    }}
                  />
                  <span>Send the notes I type on symptoms</span>
                </label>
                <p className="muted small">
                  Withdrawing stops all of them at once and clears your Ask Health conversation.
                  To use them again, you agree again.
                </p>
                <button className="btn small ghost" onClick={() => void withdrawAiAgreement()}>
                  Withdraw agreement
                </button>
              </>
            ) : (
              <>
                {aiNotSaved && (
                  <>
                    <p className="notice notice-error" role="alert">
                      {AI_WITHDRAW_NOT_SAVED}
                    </p>
                    <button
                      className="btn small ghost"
                      disabled={withdrawing}
                      onClick={() => void withdrawAiAgreement()}
                    >
                      {withdrawing ? "Withdrawing…" : "Try again"}
                    </button>
                  </>
                )}
                {refused && <p className="muted small">You chose not to share with AI.</p>}
                <p className="muted small">
                  Nothing is sent. You can agree here, or when you first use one of them, and
                  you are shown exactly what would go before you do.
                </p>
                <button className="btn small" onClick={() => ai.withAgreement()}>
                  Review and agree
                </button>
                {ai.notSaved && <p className="notice notice-error">{AI_AGREEMENT_NOT_SAVED}</p>}
              </>
            )}
            <button className="btn small ghost" onClick={() => setPolicyOpen(true)}>
              Consumer Health Data Privacy
            </button>
            {onWithdrawHealthConsent && (
              <>
                <p className="muted small">
                  You agreed to let this app collect and store your health data. Withdrawing stops
                  all collection at once and takes you back to the agreement screen. To delete
                  what is already stored, use Reset health data below first.
                </p>
                <button
                  className="btn small ghost"
                  onClick={() => {
                    if (window.confirm("Stop this app collecting your health data? You can agree again later.")) {
                      onWithdrawHealthConsent();
                    }
                  }}
                >
                  Withdraw consent to collect health data
                </button>
              </>
            )}
          </div>

          {/* Reset shown inline (no expand-in-place): the sheet is bottom-anchored,
              so a growing dropdown pushed the whole sheet up — jarring. */}
          <div className="section-label">Reset health data</div>
          <div className="reset-list">
            <p className="muted small reset-warning">
              Clearing is permanent, here and on your other devices. Only Delete everything, at the
              end, removes your profile, units, safety check answers and saved foods.
            </p>
            {visibleHistoryItems().map((item) => (
              <ResetRow
                key={item.kind}
                label={item.label}
                desc={item.desc}
                onBusy={setClearing}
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
            <ResetRow
              label="Clear all history"
              desc="Everything above, in one go"
              onBusy={setClearing}
              danger
              onClear={async () => {
                const left = await clearAllHistories();
                onDataCleared?.();
                return left;
              }}
            />
            <ResetRow
              label="Delete everything"
              desc="Everything above, your profile and units, and the foods you saved or corrected"
              question={
                "Delete your journal, plan, profile and saved foods? This can't be undone. " +
                "The record of what you agreed to is kept, and so is any food you sent to the shared food database."
              }
              danger
              onBusy={setClearing}
              onClear={async () => {
                const left = await deleteEverything();
                setUnitsState("metric");
                onDataCleared?.();
                return left;
              }}
            />
          </div>
        </div>

        <footer className="sheet-foot">
          <button className="btn" onClick={close}>
            Done
          </button>
        </footer>
      </div>
      {policyOpen && <HealthDataPolicy onClose={() => setPolicyOpen(false)} />}
      {ai.sheet}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="field" role="group" aria-label={label}>
      <span>{label}</span>
      {children}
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
}: {
  label: string;
  desc: string;
  question?: string;
  danger?: boolean;
  onBusy: (busy: boolean) => void;
  /** Resolves with the names of what is still stored: none when it worked. */
  onClear: () => Promise<string[]>;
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
    onBusy(true);
    const failed = await onClear().catch(() => [label]);
    const waits = !failed.length && !(await reachedAccount());
    onBusy(false);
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
