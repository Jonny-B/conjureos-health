import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Goals, MealType, Plan, Profile, SafetyIntake, WeightEntry } from "./types";
import { DEFAULT_GOALS } from "./types";
import { onStoreArrived } from "./data/mockRepository";
import { getRepository } from "./data/repository";
import { tellPlanGone } from "./data/saveFailure";
import { registerActions } from "./bridge/actions";
import { onAgreementRequest } from "./bridge/agreement";
import { AiConsentSheet } from "./components/AiConsentSheet";
import {
  AI_AGREEMENT_NOT_SAVED,
  aiConsentGeneration,
  hasAiJournalConsent,
  onAiConsentAgreed,
  onAiConsentWithdrawn,
  recordAiJournalConsent,
  recordAiRefusal,
} from "./features/aiConsent";
import { HealthConsentGate } from "./components/HealthConsentGate";
import {
  healthConsentGranted,
  loadHealthConsent,
  recordHealthConsent,
  withdrawHealthConsent,
} from "./features/healthConsent";
import { readLaunchIntent } from "./bridge/intents";
import { todayISO } from "./features/diary";
import { onDataChanged } from "./features/dataEvents";
import { removeNutritionSummary, writeNutritionSummary } from "./features/sharedSummary";
import {
  archivePlan,
  commitNewPlan,
  latestPlan,
  loadPlan,
  modifyPlanInPlace,
  targetsToGoals,
  type WizardBody,
} from "./features/plan/planService";
import { DiaryScreen } from "./screens/DiaryScreen";
import { MealDetailScreen } from "./screens/MealDetailScreen";
import { WizardScreen } from "./screens/WizardScreen";
import { PlanBanner } from "./components/PlanBanner";
import { planToShow } from "./features/plan/display";
import { atWeightNow, planTracksCalories } from "./features/plan/model";
import { AddFoodScreen, type AddMode } from "./screens/AddFoodScreen";
import { PlanScreen } from "./screens/PlanScreen";
import { JournalScreen } from "./screens/JournalScreen";
import { ExerciseScreen } from "./screens/ExerciseScreen";
import { SettingsSheet } from "./screens/SettingsSheet";
import { AppHeader } from "./components/AppHeader";
import { SaveFailedNotice } from "./components/SaveFailedNotice";
import { AddIcon, AppleIcon, CalendarIcon, DiaryIcon, TrendsIcon } from "./components/icons";
import { MEAL_LABELS } from "./types";
import type { ComponentType } from "react";

type Tab = "diary" | "meal" | "add" | "plan" | "journal" | "exercise";

/** Sensible default meal when opening Add from the tab bar (no meal context) —
 *  by time of day. The user can still switch it in the Add screen. */
function mealForNow(): MealType {
  const h = new Date().getHours();
  if (h < 11) return "breakfast";
  if (h < 15) return "lunch";
  if (h < 21) return "dinner";
  return "snacks";
}

/**
 * Root component and the app's single source of navigation + shared state.
 *
 * Owns the active tab, the selected date, and the cached profile/goals/plan
 * that most screens read, passing them down rather than letting screens hit the
 * repository independently. A `nonce` counter is bumped after any write so
 * mounted children re-read; that's the app-wide invalidation signal.
 */
export function App() {
  const [tab, setTab] = useState<Tab>("diary");
  const [date, setDate] = useState<string>(todayISO());
  const [goals, setGoals] = useState<Goals>(DEFAULT_GOALS);
  const [profile, setProfile] = useState<Profile | null>(null);
  // v2: the active plan. null → show the "build your plan" banner (no longer a
  // full-screen gate; the app is usable for logging without a plan).
  const [plan, setPlan] = useState<Plan | null>(null);
  const [ready, setReady] = useState(false);
  // Consent to collect health data (features/healthConsent.ts). Until it is
  // "yes", only the consent screen renders, and every cross-app action
  // refuses with ConjureOS's needs-consent answer (bridge/actions.ts).
  const [consent, setConsent] = useState<"unknown" | "yes" | "no">("unknown");
  // A withdrawal in this session could not clear the stored agreement: the
  // consent screen says so and offers a retry.
  const [withdrawalNotSaved, setWithdrawalNotSaved] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The AI agreement is in force (features/aiConsent.ts). The summary ConjureOS
  // Chat reads is kept only while it is (features/sharedSummary.ts).
  const [aiAgreed, setAiAgreed] = useState(false);
  // ConjureOS Chat asked for the AI agreement (bridge/agreement.ts): the sheet
  // is up. `chatTry` remounts it after an agreement that could not be saved.
  const [chatAsk, setChatAsk] = useState<{ try: number; notSaved: boolean } | null>(null);
  // Plan wizard as a dismissible dialog, plus a per-session dismiss for its
  // banner (resets on reload = shows again while there's still no plan).
  const [planWizardOpen, setPlanWizardOpen] = useState(false);
  // The plan currently being edited (edit mode) vs null = create-a-new-plan.
  // Both open the same full-screen WizardScreen.
  const [planEditor, setPlanEditor] = useState<Plan | null>(null);
  /** Edit plan opens on the safety answers instead of its first step. */
  const [atAnswers, setAtAnswers] = useState(false);
  const [planBannerDismissed, setPlanBannerDismissed] = useState(false);
  // The meal the Add flow should default to when opened from a meal's "+".
  const [addMeal, setAddMeal] = useState<MealType>("breakfast");
  // Which input the Add screen opens on (Scan when launched from a meal's Scan CTA).
  const [addMode, setAddMode] = useState<AddMode>("search");
  // Where the Add screen returns on log/cancel: back to the meal it came from,
  // or the diary. Keeps "add another to lunch" flowing without a detour.
  const [addReturn, setAddReturn] = useState<Tab>("diary");
  // The meal shown by the meal-detail screen.
  const [activeMeal, setActiveMeal] = useState<MealType>("breakfast");
  // Bumped after any write so the Diary reloads from the repository.
  const [nonce, setNonce] = useState(0);
  // The newest weigh-in: a weight below the healthy range rules out a target to
  // lose more (features/safety/intakeGate.ts).
  const [weighIn, setWeighIn] = useState<WeightEntry>();
  // What a deep link asked the Add screen to start with. `key` remounts the
  // screen so a second link isn't ignored by state the first one set.
  const [addPrefill, setAddPrefill] = useState<{ query?: string; barcode?: string; key: number } | null>(
    null,
  );

  /**
   * Re-read everything a reset, or another device, can have changed. Bumping
   * `nonce` alone only makes mounted screens refetch THEIR data — the plan lives
   * in App state, so clearing it left the Plan tab rendering a plan that no
   * longer existed.
   */
  const onDataCleared = useCallback(async () => {
    const repo = await getRepository();
    const [g, p, existingPlan] = await Promise.all([repo.getGoals(), repo.getProfile(), loadPlan()]);
    setGoals(g);
    setProfile(p);
    setPlan(existingPlan);
    setNonce((n) => n + 1);
  }, []);

  // The app can stay open past midnight. If the person was on today, move to
  // the new day, or what they log next goes to yesterday. A day they picked
  // themselves stays.
  const lastToday = useRef(date);
  useEffect(() => {
    const check = () => {
      const was = lastToday.current;
      const now = todayISO();
      if (now === was) return;
      lastToday.current = now;
      setDate((d) => (d === was ? now : d));
    };
    const timer = setInterval(check, 60_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", check);
    };
  }, []);

  // What another device or tab saved, taken in while this one is open.
  useEffect(() => onStoreArrived(() => void onDataCleared()), [onDataCleared]);

  useEffect(() => {
    let alive = true;
    void loadHealthConsent().then((ok) => {
      if (alive) setConsent(ok ? "yes" : "no");
    });
    return () => {
      alive = false;
    };
  }, []);

  // Where the AI agreement stands, for the summary: read once, then followed.
  // A withdrawal takes the summary away at once (it is also removed here rather
  // than in aiConsent.ts, which the summary imports).
  useEffect(() => {
    let alive = true;
    const at = aiConsentGeneration();
    void hasAiJournalConsent().then((ok) => {
      if (!alive || at !== aiConsentGeneration()) return;
      setAiAgreed(ok);
      // A summary an earlier version wrote without this agreement must not stay readable.
      if (!ok) void removeNutritionSummary();
    });
    const offWithdrawn = onAiConsentWithdrawn(() => {
      setAiAgreed(false);
      void removeNutritionSummary();
    });
    const offAgreed = onAiConsentAgreed(() => setAiAgreed(true));
    return () => {
      alive = false;
      offWithdrawn();
      offAgreed();
    };
  }, []);

  // ConjureOS Chat needs this app's AI agreement and asks the app to show it
  // (ConjureOS #1230). The collection gate comes first when that is what is
  // missing; it is already on screen then. With the agreement already in
  // force there is nothing to show. The sheet is the person's answer, and the
  // app never agrees for them.
  const consentRef = useRef(consent);
  consentRef.current = consent;
  useEffect(
    () =>
      onAgreementRequest(async () => {
        const collecting = consentRef.current === "unknown" ? await loadHealthConsent() : consentRef.current === "yes";
        if (!collecting) return true;
        if (await hasAiJournalConsent()) return false;
        setChatAsk((cur) => cur ?? { try: 0, notSaved: false });
        return true;
      }),
    [],
  );

  // Registered at startup, consent or not (ConjureOS #1156). Each action checks
  // the agreement itself and refuses without one, so nothing is read or kept
  // before the person agrees. An app that registered nothing until then left
  // ConjureOS waiting out its timeout and saying the app "did not register the
  // action", where the refusal lets Chat say what is needed and offer to open
  // the app.
  useEffect(() => {
    registerActions().catch(() => {
      /* cross-app integration is non-fatal */
    });
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      const repo = await getRepository();
      const [g, p, existingPlan, weights] = await Promise.all([repo.getGoals(), repo.getProfile(), loadPlan(), repo.listWeights().catch(() => [])]);
      if (!alive) return;
      setGoals(g);
      setProfile(p);
      setPlan(existingPlan);
      setWeighIn(weights[0]);
      setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  // Again after any write, and on a change of tab.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void getRepository()
      .then((repo) => repo.listWeights())
      .then((weights) => alive && setWeighIn(weights[0]))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [ready, nonce, tab]);

  // A cross-app action wrote something (another app logged a food, the
  // assistant fixed a quantity): refresh whatever is on screen.
  useEffect(() => onDataChanged(() => setNonce((n) => n + 1)), []);

  // Keep the summary ConjureOS may read (see features/sharedSummary) current,
  // while the AI agreement is in force: once after startup, then after each change, settling for a moment so a
  // burst of writes rewrites it once.
  useEffect(() => {
    if (!ready || consent !== "yes" || !aiAgreed) return;
    const t = setTimeout(() => void writeNutritionSummary(), 1500);
    return () => clearTimeout(t);
  }, [ready, nonce, consent, aiAgreed]);

  // The diary's rings read from the plan's targets when it tracks food, falling
  // back to the separately-stored goals otherwise.
  const effectiveGoals = useMemo(() => targetsToGoals(plan, goals), [plan, goals]);
  // What the screens show of it, and whether there is a target at all: the
  // safety check answers and the weight by now decide both, and outlive the plan.
  const person = useMemo(() => atWeightNow(profile, plan, weighIn), [profile, plan, weighIn]);
  const shownPlan = useMemo(() => planToShow(plan, person), [plan, person]);
  const tracksCalories = planTracksCalories(plan, person);

  const openAdd = useCallback(
    (meal: MealType, mode: AddMode = "search", returnTo: Tab = "diary") => {
      setAddPrefill(null);
      setAddMeal(meal);
      setAddMode(mode);
      setAddReturn(returnTo);
      setTab("add");
    },
    [],
  );

  // A deep link (bridge/intents) only navigates: it never logs anything.
  // `get()` can stay pending while the user reads ConjureOS's prompt, which is
  // why this runs after the first paint rather than holding it up.
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void readLaunchIntent().then((intent) => {
      if (!alive || !intent) return;
      if (intent.date) setDate(intent.date);
      if (intent.kind === "addFood") {
        openAdd(intent.meal ?? mealForNow());
        // After openAdd, which clears any earlier prefill.
        setAddPrefill({ query: intent.query, barcode: intent.barcode, key: Date.now() });
      } else {
        setTab(intent.kind === "exercise" ? "exercise" : "diary");
      }
    });
    return () => {
      alive = false;
    };
  }, [ready, openAdd]);

  const openMeal = useCallback((meal: MealType) => {
    setActiveMeal(meal);
    setTab("meal");
  }, []);

  const onLogged = useCallback(() => {
    setNonce((n) => n + 1);
    setTab(addReturn);
  }, [addReturn]);

  const onSaveGoals = useCallback((g: Goals, p: Profile | null) => {
    setGoals(g);
    if (p) setProfile(p);
  }, []);

  const onWizardComplete = useCallback(
    async (created: Plan, body: WizardBody, seen: Partial<SafetyIntake> | null) => {
      // Rebuilding over an existing plan: archive the outgoing one first so
      // history/insight survives (diary/weight/exercise history is separate and
      // untouched).
      const stored = await latestPlan();
      if (stored) await archivePlan(stored);
      const res = await commitNewPlan(created, { body, currentProfile: profile, currentGoals: goals, seen });
      setPlan(res.plan);
      setProfile(res.profile);
      setGoals(res.goals);
      setPlanWizardOpen(false);
      setPlanEditor(null);
      setPlanBannerDismissed(false);
      setNonce((n) => n + 1);
      setTab("diary");
    },
    [profile, goals],
  );

  // Edit-mode, non-forking change: modify the current plan in place (keep id,
  // program, group progress) and recompute the calorie target. No archive, no
  // recordPlanStarted — this is the same plan, not a new episode.
  const onModifyPlan = useCallback(
    async (body: WizardBody, patch: Parameters<typeof modifyPlanInPlace>[2], seen: Partial<SafetyIntake> | null) => {
      if (!planEditor) return;
      const stored = await latestPlan();
      if (stored?.id === planEditor.id) {
        const res = await modifyPlanInPlace(stored, body, patch, {
          currentProfile: profile,
          currentGoals: goals,
          seen,
        });
        if (res.profile) setProfile(res.profile);
        setGoals(res.goals);
      }
      // Another device may have ended or replaced it, and a save brings that in.
      const now = await loadPlan();
      setPlan(now);
      if (now?.id !== planEditor.id) tellPlanGone(now);
      setPlanWizardOpen(false);
      setPlanEditor(null);
      setNonce((n) => n + 1);
      setTab("plan");
    },
    [planEditor, profile, goals],
  );

  /** Open the wizard to build a brand-new plan (no plan to edit). */
  const startNewPlan = useCallback(() => {
    setSettingsOpen(false);
    setPlanEditor(null);
    setPlanWizardOpen(true);
  }, []);

  /** Open the wizard in edit mode, prefilled from the active plan. */
  const editPlan = useCallback(() => {
    if (!shownPlan) return;
    setSettingsOpen(false);
    setAtAnswers(false);
    setPlanEditor(shownPlan);
    setPlanWizardOpen(true);
  }, [shownPlan]);

  /** From what the Plan tab says of them: to the plan's safety answers. */
  const openPlanAnswers = useCallback(() => {
    editPlan();
    setAtAnswers(true);
  }, [editPlan]);

  /**
   * Save a withdrawal: clear the stored agreement, and say on the agreement
   * screen when that failed. Collection stops for the session either way, but
   * the next session reads the file, so a failure kept quiet would let a
   * reload switch collection back on (ConjureOS #1156 review). Calling it
   * again is the retry.
   */
  const saveWithdrawal = useCallback(async () => {
    const saved = await withdrawHealthConsent();
    // Agreeing again meanwhile overrules the withdrawal: nothing left to say.
    if (!healthConsentGranted()) setWithdrawalNotSaved(!saved);
  }, []);

  /**
   * Withdraw consent to collect health data. The app goes to the agreement
   * screen at once, before and whatever the save does, so no screen that
   * reads or writes health data stays mounted behind Settings.
   */
  const withdrawCollection = useCallback(() => {
    setSettingsOpen(false);
    setConsent("no");
    setWithdrawalNotSaved(false);
    void saveWithdrawal();
  }, [saveWithdrawal]);

  if (consent === "unknown") return null;
  if (consent === "no") {
    return (
      <HealthConsentGate
        withdrawalNotSaved={withdrawalNotSaved}
        onRetryWithdrawal={saveWithdrawal}
        onDataCleared={onDataCleared}
        onAgree={() => {
          setWithdrawalNotSaved(false);
          void recordHealthConsent();
          setConsent("yes");
        }}
      />
    );
  }

  // The plan wizard, opened from the banner, owns the screen while active but is
  // fully dismissible (no longer a mandatory first-run gate).
  if (ready && planWizardOpen) {
    return (
      <div className="app">
        <SaveFailedNotice />
        <main className="screen">
          <WizardScreen
            onComplete={onWizardComplete}
            onModify={onModifyPlan}
            editPlan={planEditor}
            atAnswers={atAnswers}
            onClose={() => {
              setPlanWizardOpen(false);
              setPlanEditor(null);
            }}
            units={profile?.units ?? "metric"}
            profile={profile}
          />
        </main>
      </div>
    );
  }

  const planBanner =
    ready && !plan && !planBannerDismissed ? (
      <PlanBanner
        tracksCalories={tracksCalories}
        onOpen={() => setPlanWizardOpen(true)}
        onDismiss={() => setPlanBannerDismissed(true)}
      />
    ) : null;

  const diaryScreen = (
    <DiaryScreen
      date={date}
      goals={effectiveGoals}
      onMutated={() => setNonce((n) => n + 1)}
      banner={planBanner}
      nonce={nonce}
      plan={shownPlan}
      tracksCalories={tracksCalories}
      profile={profile}
      onChangeDate={setDate}
      onOpenMeal={openMeal}
      onOpenPlan={() => setTab("plan")}
      onOpenExercise={() => setTab("exercise")}
    />
  );

  // Context-aware header: title + optional back per current surface.
  const header: { title: string; onBack?: () => void } =
    tab === "meal"
      ? { title: MEAL_LABELS[activeMeal], onBack: () => setTab("diary") }
      : tab === "add"
        ? {
            title: addMode === "scan" ? "Scan Barcode" : addMode === "ai" ? "AI" : "Search",
            onBack: () => setTab(addReturn),
          }
        : tab === "plan"
          ? { title: "Plan" }
          : tab === "journal"
            ? { title: "Journal" }
          : tab === "exercise"
            ? { title: "Exercise", onBack: () => setTab("diary") }
            : { title: "Conjure Health" };

  return (
    <div className="app">
      <AppHeader title={header.title} onBack={header.onBack} onSettings={() => setSettingsOpen(true)} />
      <SaveFailedNotice />

      <main className="screen">
        {!ready ? (
          <div className="center-fill">
            <div className="spinner" />
          </div>
        ) : tab === "diary" ? (
          diaryScreen
        ) : tab === "meal" ? (
          <MealDetailScreen
            date={date}
            meal={activeMeal}
            goals={effectiveGoals}
            nonce={nonce}
            onScan={() => openAdd(activeMeal, "scan", "meal")}
            onSearch={() => openAdd(activeMeal, "search", "meal")}
            onAi={() => openAdd(activeMeal, "ai", "meal")}
            onMutated={() => setNonce((n) => n + 1)}
            units={profile?.units ?? "metric"}
          />
        ) : tab === "add" ? (
          <AddFoodScreen
            key={addPrefill?.key ?? 0}
            date={date}
            defaultMeal={addMeal}
            defaultMode={addMode}
            initialQuery={addPrefill?.query}
            initialBarcode={addPrefill?.barcode}
            onLogged={() => {
              setAddPrefill(null);
              onLogged();
            }}
            onCancel={() => {
              setAddPrefill(null);
              setTab(addReturn);
            }}
            onModeChange={setAddMode}
            units={profile?.units ?? "metric"}
          />
        ) : tab === "journal" ? (
          <JournalScreen units={profile?.units ?? "metric"} nonce={nonce} />
        ) : tab === "plan" ? (
          <PlanScreen
            nonce={nonce}
            profile={person}
            plan={shownPlan}
            tracksCalories={tracksCalories}
            goals={effectiveGoals}
            onPlanChange={setPlan}
            onEditPlan={editPlan}
            onChangeAnswers={openPlanAnswers}
            onStartPlan={startNewPlan}
            weighedIn={person !== profile}
            onWeighed={() => setNonce((n) => n + 1)}
          />
        ) : tab === "exercise" ? (
          <ExerciseScreen date={date} nonce={nonce} onMutated={() => setNonce((n) => n + 1)} />
        ) : (
          diaryScreen
        )}
      </main>

      <nav className="tabbar">
        {/* Desktop only (hidden below the rail breakpoint): with the tab bar
            turned into a left rail, the rail is where the app's identity
            belongs — otherwise the nav starts flush against the header. */}
        <div className="rail-brand" aria-hidden>
          <span className="brand-mark">
            <AppleIcon />
          </span>
          <span className="rail-brand-name">Conjure Health</span>
        </div>
        <TabButton
          label="Diary"
          Icon={DiaryIcon}
          active={tab === "diary" || tab === "meal" || tab === "exercise"}
          onClick={() => setTab("diary")}
        />
        <TabButton label="Add" Icon={AddIcon} active={tab === "add"} onClick={() => openAdd(mealForNow())} />
        <TabButton label="Plan" Icon={TrendsIcon} active={tab === "plan"} onClick={() => setTab("plan")} />
        <TabButton label="Journal" Icon={CalendarIcon} active={tab === "journal"} onClick={() => setTab("journal")} />
      </nav>

      <div className="app-version">v{__APP_VERSION__}</div>

      {settingsOpen && (
        <SettingsSheet
          goals={goals}
          profile={profile}
          onClose={() => setSettingsOpen(false)}
          onSave={onSaveGoals}
          onDataCleared={onDataCleared}
          onWithdrawHealthConsent={withdrawCollection}
        />
      )}

      {chatAsk && (
        <AiConsentSheet
          key={chatAsk.try}
          purpose="chat"
          sends={false}
          notice={chatAsk.notSaved ? AI_AGREEMENT_NOT_SAVED : undefined}
          onDismiss={() => setChatAsk(null)}
          onCancel={() => {
            void recordAiRefusal();
            setChatAsk(null);
          }}
          onAccept={async (includeNotes) => {
            // Saved before anything else: an agreement that survives only in
            // memory is not a record.
            const stored = await recordAiJournalConsent(includeNotes);
            setChatAsk(stored ? null : { try: chatAsk.try + 1, notSaved: true });
          }}
        />
      )}
    </div>
  );
}

function TabButton({
  label,
  Icon,
  active,
  onClick,
}: {
  label: string;
  Icon: ComponentType<{ size?: number }>;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button className={`tab${active ? " active" : ""}`} onClick={onClick} aria-current={active ? "page" : undefined}>
      <span className="tab-icon" aria-hidden>
        <Icon size={22} />
      </span>
      <span className="tab-label">{label}</span>
    </button>
  );
}
