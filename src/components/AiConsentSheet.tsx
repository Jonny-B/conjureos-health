/**
 * The one-time gate in front of every feature that sends anything to the AI.
 * One agreement covers them all (features/aiConsent.ts, `AI_FEATURES`), so
 * the sheet names them all and its list says what each sends. Only the agree
 * button follows the caller (`purpose`), so a person who asked a question
 * agrees to "Send and ask", not to a plan they never asked for.
 *
 * The introduction, the feature names, the withdraw line and the button are
 * not part of the versioned DISCLOSURE_* wording; the lists are. Version 3
 * (2026-10-29, ConjureOS #1163) widened both: building a plan, adding food
 * from a description or a photo, and the food estimates ConjureOS's assistant
 * and other apps ask for are behind the agreement, where they used to send
 * without it. The estimates send when the assistant or another app asks, not
 * only when the person uses a feature here, and the introduction says so.
 *
 * Sending health data to a third party, so the user gets told exactly what
 * travels before any of it does, including a real sample line, because a
 * description of a disclosure is easier to nod past than the thing itself.
 *
 * Two decisions, deliberately separate: the accept, and whether free-text
 * symptom notes ride along. The second defaults to off and stays off unless
 * they tick it. Bundling it into the main accept would be exactly the kind
 * of all-or-nothing consent the health-privacy statutes exist to stop.
 */

import { useState } from "react";
import {
  AI_FEATURES,
  DISCLOSURE_SAMPLE,
  DISCLOSURE_SENDS,
  DISCLOSURE_WITHHOLDS,
} from "../features/aiConsent";
import { useDialog } from "../hooks/useDialog";

/**
 * Which feature opened the sheet: it names the agree button. Those that send
 * the moment the person agrees say so; Add food's AI mode only turns on, and
 * Settings only records the agreement. `chat` is ConjureOS Chat asking for
 * it (ConjureOS #1230): the person answers yes or no, and a no is recorded.
 */
export type AiConsentPurpose = "patterns" | "ask" | "plan" | "package" | "food" | "settings" | "chat";

const AGREE_LABEL: Record<AiConsentPurpose, string> = {
  patterns: "Send and find patterns",
  ask: "Send and ask",
  plan: "Send and build my plan",
  package: "Send and read",
  food: "Agree",
  settings: "Agree",
  chat: "Agree",
};

/** The button when agreeing sends nothing at once. */
const AGREE_ONLY = "Agree";

export function AiConsentSheet({
  purpose,
  sends = true,
  onAccept,
  onCancel,
  onDismiss,
  notice,
}: {
  purpose: AiConsentPurpose;
  /**
   * Whether agreeing sends at once. False when the feature only turns on, as
   * package photos do before any photo is taken: the button then says Agree.
   */
  sends?: boolean;
  /** Called with the notes opt-in. Owner persists it, then sends. */
  onAccept: (includeNotes: boolean) => void;
  /** The "Not now" button (for Chat, "Don't allow": the person's answer). */
  onCancel: () => void;
  /** Tapping outside the sheet. Defaults to `onCancel`; Chat's does not answer. */
  onDismiss?: () => void;
  /** A line under the body, said as an alert (the agreement could not be saved, or who to call). */
  notice?: string;
}) {
  const [includeNotes, setIncludeNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  // Escape is Chat's to take as no answer, like a tap outside.
  const { layer, dialog } = useDialog("Before anything goes to the AI", onDismiss ?? onCancel, busy);

  return (
    <div className="sheet-backdrop" {...layer}>
      <div className="sheet" {...dialog}>
        <header className="sheet-head">
          <h2>Before anything goes to the AI</h2>
        </header>

        <div className="sheet-body">
          {purpose === "chat" && <p>ConjureOS Chat asked to use your health data to answer you.</p>}
          <p className="muted small">
            These features send what they need to an AI service outside this app. They send only
            when you use one of them, or when ConjureOS's assistant or another app asks Conjure
            Health for a food estimate. Nothing is sent on a schedule. One agreement covers all
            of them.
          </p>
          <ul className="consent-list consent-features">
            {AI_FEATURES.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>

          <div className="section-label">What gets sent</div>
          <ul className="consent-list">
            {DISCLOSURE_SENDS.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>

          <div className="section-label">What does not</div>
          <ul className="consent-list withheld">
            {DISCLOSURE_WITHHOLDS.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>

          <div className="section-label">A day from your journal, as Find patterns sends it</div>
          <pre className="consent-sample">{DISCLOSURE_SAMPLE}</pre>

          <label className="consent-toggle">
            <input
              type="checkbox"
              checked={includeNotes}
              onChange={(e) => setIncludeNotes(e.target.checked)}
            />
            <span>
              Also send the notes I type on symptoms.
              <span className="muted small"> Off by default. You can change this in Settings.</span>
            </span>
          </label>

          <p className="muted small">
            You can withdraw this at any time in Settings, under Privacy. Withdrawing stops all
            of them sending anything more, and to use them again you agree again. It cannot
            pull back what was already sent.
          </p>
        </div>

        {notice && (
          <p className="notice notice-error" role="alert">
            {notice}
          </p>
        )}
        <footer className="sheet-foot consent-foot">
          <button className="btn ghost" onClick={onCancel} disabled={busy}>
            {purpose === "chat" ? "Don't allow" : "Not now"}
          </button>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              onAccept(includeNotes);
            }}
          >
            {sends ? AGREE_LABEL[purpose] : AGREE_ONLY}
          </button>
        </footer>
      </div>
    </div>
  );
}
