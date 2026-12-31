import { useEffect, useRef, useState } from "react";
import type { ActivityLevel, AgeBand, GoalDirection, Plan, PlanMode, Profile, SafetyIntake, Sex } from "../types";
import { requiresLoggingOnly, resolveSafeMode, rulesOutWeightLoss } from "../features/safety/intakeGate";
import { deriveDirection, recommendGoals } from "../features/goals";
import { shiftDate, todayISO } from "../features/diary";
import { DisclaimerCard, DISCLAIMER_SHORT } from "../components/DisclaimerCard";
import {
  AgeField,
  BodyStatsFields,
  GoalWeightField,
  LowWeightNotice,
  PlanDatesField,
  SexField,
  weeksBetween,
} from "../components/PlanFields";
import { AlertTriangle, CheckIcon, CloseIcon } from "../components/icons";
import { createPlan, type CreatePlanResult, type PlanStage } from "../features/plan/generate";
import { getRepository } from "../data/repository";
import type { PlanInput } from "../features/plan/model";
import { givenStats, modeTracksFood, newerThanTyped, safetyAnswers } from "../features/plan/model";
import type { WizardBody } from "../features/plan/planService";
import { decidePlanEdit } from "../features/plan/planService";
import { useAiAgreement } from "../components/useAiAgreement";
import { reportSaveFailure } from "../data/saveFailure";
import { AI_AGREEMENT_NOT_SAVED } from "../features/aiConsent";
import { isAiNotAgreed } from "../features/aiGate";
import { withHelp } from "../features/safety/dangerLine";
import { MIN_WEIGHT_KG } from "../features/units";

type Step = "disclaimer" | "mode" | "safety" | "inputs" | "review";

const APP_VERSION = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev";

interface Props {
  /** `body`: only what was changed here. `seen`: the safety answers this opened
   *  with, null for none. */
  onComplete: (plan: Plan, body: WizardBody, seen: Partial<SafetyIntake> | null) => void;
  onClose?: () => void;
  units?: Profile["units"];
  /**
   * The user's existing profile, if they've already entered body stats via the
   * cog (or a prior plan). The wizard PREFILLS from it so those metrics aren't
   * re-typed. Its safety answers open the safety check as last answered.
   */
  profile?: Profile | null;
  /**
   * EDIT MODE. When set, the wizard is the single "edit my plan" surface: it
   * prefills every answer from this plan and, on commit, decides via
   * `decidePlanEdit` whether the change forks a brand-new plan (`onComplete`,
   * archive + regenerate) or modifies this one in place (`onModify`, keep id +
   * goals, recompute calories). Absent → create mode as before.
   */
  editPlan?: Plan | null;
  /** Edit mode opens on the safety answers, not on its first step. */
  atAnswers?: boolean;
  /** Commit an in-place modification (edit mode, non-forking change). */
  onModify?: (
    body: WizardBody,
    patch: { endDate?: string; durationWeeks?: number; weeklyExerciseDays?: number; safety?: SafetyIntake },
    seen: Partial<SafetyIntake> | null,
  ) => void;
}

const STAGE_LABELS: Record<PlanStage, string> = {
  calories: "Calculating your calories…",
  goals: "Building your plan…",
  checking: "Checking it's safe for you…",
};

function ageToBand(age: number): AgeBand {
  if (age < 18) return "under_18";
  if (age <= 39) return "18_39";
  if (age <= 59) return "40_59";
  return "60_plus";
}

const EXERCISE_DAY_OPTIONS = [0, 2, 3, 4, 5, 6] as const;
const EATER_ACTIVITY_OPTIONS: { value: ActivityLevel; label: string }[] = [
  { value: "sedentary", label: "Mostly sitting" },
  { value: "light", label: "Lightly active" },
  { value: "moderate", label: "Moderately active" },
  { value: "active", label: "Very active" },
];

/**
 * The plan questionnaire — used both to CREATE a plan and to EDIT one.
 *
 * Passing `editPlan` switches to edit mode: answers are prefilled, the
 * disclaimer is skipped (already acked), and the start date becomes editable.
 * On commit, `decidePlanEdit` decides whether the change forks a brand-new
 * plan or patches the existing one — which is why edit mode needs `onModify`
 * alongside `onComplete`.
 */
export function WizardScreen({ onComplete, onClose, units = "metric", profile, editPlan, atAnswers, onModify }: Props) {
  const editMode = !!editPlan;
  // In edit mode the liability was already acked on the original plan, so skip
  // the disclaimer gate and open on the first real question.
  const [step, setStep] = useState<Step>(editMode ? (atAnswers ? "safety" : "mode") : "disclaimer");

  // Step 1 — free-text goal prefill from the plan being edited.
  const [weeklyExerciseDays, setWeeklyExerciseDays] = useState<number>(editPlan?.weeklyExerciseDays ?? 0);
  // Every plan is food-only now. A legacy "both" or "get_fit" plan lands on
  // "eat_better", which decidePlanEdit reads as a mode change, so editing it
  // forks a fresh plan instead of carrying its workout goals forward. Whether
  // it is logging-only is up to the safety answers below, on an edit too.
  const mode: PlanMode = "eat_better";
  // Step 2 (safety intake) — age is a number now; the band is derived.
  // Prefill every body-stat field from the existing profile so nothing entered
  // in the cog is lost or re-typed. A profile whose stats are placeholders is
  // not one to prefill from.
  const stats = profile?.placeholderStats ? undefined : profile;
  // Age and sex have no default: they decide whether the app may set a calorie
  // target, and which. What an older version filled in is not an answer.
  const given = givenStats(editPlan, profile);
  const [age, setAge] = useState<number | undefined>(given.age);
  // The boxes open as last ticked, plan or not, so that unticking one is a
  // choice. The age in its box is an answer that was shown too.
  const [answered] = useState((): Partial<SafetyIntake> | null => {
    const last = safetyAnswers(editPlan, profile);
    return last || given.age != null ? { ...last, ageBand: given.age == null ? undefined : ageToBand(given.age) } : null;
  });
  const [pregnant, setPregnant] = useState(answered?.pregnant === true);
  const [cardiacFlag, setCardiacFlag] = useState(answered?.cardiacFlag === true);
  // Step 3 (inputs)
  const [goalText, setGoalText] = useState(editPlan?.goalText ?? "");
  const [startDate, setStartDate] = useState(editPlan?.startDate ?? todayISO());
  const [endDate, setEndDate] = useState(editPlan?.endDate ?? shiftDate(todayISO(), 13)); // ~2 weeks
  const [unitPref, setUnitPref] = useState<Profile["units"]>(profile?.units ?? units);
  const [heightCm, setHeightCm] = useState<number | undefined>(stats?.heightCm);
  const [weightKg, setWeightKg] = useState<number | undefined>(stats?.weightKg);
  const [goalWeightKg, setGoalWeightKg] = useState<number | undefined>(stats?.goalWeightKg);
  const [sex, setSex] = useState<Sex | undefined>(given.sex);
  const [activityLevel, setActivityLevel] = useState<ActivityLevel>(profile?.activityLevel ?? "moderate");
  // No lose/maintain/gain selector — the goal weight vs current weight already
  // says it. Below = lose, above = gain, blank/equal = maintain.
  const direction: GoalDirection = deriveDirection(weightKg, goalWeightKg);
  // The user's current weight is best represented by their latest weigh-in (a
  // real measurement) over the profile's stored number, so seed from it when
  // present and newer than one they typed in an earlier edit — but never stomp a
  // value the user has already typed in the wizard.
  const weightTouched = useRef(false);
  const [weighedKg, setWeighedKg] = useState<number>();
  useEffect(() => {
    let alive = true;
    (async () => {
      const repo = await getRepository();
      const ws = await repo.listWeights();
      if (!alive || !ws.length || !newerThanTyped(ws[0]!, stats)) return;
      setWeighedKg(ws[0]!.weightKg);
      if (!weightTouched.current) setWeightKg(ws[0]!.weightKg);
    })();
    return () => {
      alive = false;
    };
  }, []);
  // What the boxes opened with. What still reads so was not given here, and
  // another device may have changed it since.
  const [opened] = useState({ age, sex, heightCm, weightKg, goalWeightKg, activityLevel, units: unitPref });
  const changed = <T,>(is: T, was: T): T | undefined => (is === was ? undefined : is);
  // Step 4 (review)
  const [preview, setPreview] = useState<CreatePlanResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [stage, setStage] = useState<PlanStage | null>(null);
  const [tweakOpen, setTweakOpen] = useState(false);
  const [tweakText, setTweakText] = useState("");
  // Building a plan sends the answers to the AI, so it needs the AI agreement,
  // asked for in place on "Build my plan" (owner decision 2026-10-29,
  // ConjureOS #1163). A plan that lands after a withdrawal is not kept.
  const ai = useAiAgreement("plan", goalText);
  const [notBuilt, setNotBuilt] = useState(false);

  // No plan is built while the age is blank (`inputsValid`).
  const ageBand = ageToBand(age ?? 18);
  const intake: SafetyIntake = {
    ageBand,
    pregnant,
    cardiacFlag,
    activityLevel,
    ...(age !== opened.age ? { ageGiven: true } : {}),
    ...(sex !== opened.sex ? { sexGiven: true } : {}),
  };
  const gatedByAnswers = requiresLoggingOnly(intake);
  // Losing weight below the healthy range is gated too, and keeps its fields, or
  // there would be nowhere to change the goal weight. One too small to be a
  // weight is still being typed ("5" on the way to "55").
  const aim = { direction, heightCm, weightKg, goalWeightKg: (goalWeightKg ?? 0) < MIN_WEIGHT_KG ? undefined : goalWeightKg };
  const lowWeight = !gatedByAnswers && rulesOutWeightLoss(aim);
  // Who to call, for someone whose goal said they may be in danger: read before the plan.
  const inDanger = /^If you are in danger\b[^.]*\./.exec(preview?.failureReason ?? "")?.[0];
  const whyNoPlan = preview?.failureReason?.slice(inDanger?.length ?? 0).trim();
  const gated = gatedByAnswers || lowWeight;
  const effectiveMode = resolveSafeMode(mode, intake, aim);
  const tracksFood = modeTracksFood(effectiveMode);

  /** Calorie target computed from the profile (Mifflin) — the app owns this, so
   *  a plan is never rejected just because the AI omitted the number. */
  const localCalorieTarget = (): number | null => {
    if (!tracksFood || age == null || sex == null || heightCm == null || weightKg == null) return null;
    const p: Profile = {
      sex,
      age,
      heightCm,
      weightKg,
      activityLevel,
      direction,
      units: unitPref,
    };
    return recommendGoals(p).calories;
  };

  const buildInput = (extraGoal = ""): PlanInput => ({
    mode: effectiveMode,
    goalText: [goalText, extraGoal].filter(Boolean).join(". Also: "),
    durationWeeks: weeksBetween(startDate, endDate),
    startDate,
    endDate,
    heightCm: tracksFood ? heightCm : undefined,
    weightKg: tracksFood ? weightKg : undefined,
    goalWeightKg: tracksFood && direction !== "maintain" ? goalWeightKg : undefined,
    age: tracksFood ? age : undefined,
    sex: tracksFood ? sex : undefined,
    calorieTarget: localCalorieTarget(),
    units: unitPref,
    safety: intake,
  });

  const PLACEHOLDER_ACK = { acknowledged: false, acceptedAt: "" };

  // One plan at a time: each is paid for (live finding L4).
  const building = useRef(false);
  const runPreview = async (extraGoal = "") => {
    if (building.current) return;
    building.current = true;
    setPreviewLoading(true);
    setPreview(null);
    setNotBuilt(false);
    setStage("calories");
    try {
      const result = await createPlan(buildInput(extraGoal), PLACEHOLDER_ACK, { onStage: setStage });
      setPreview(result);
    } catch (err) {
      // No agreement after all, or withdrawn while the plan was being built:
      // nothing was built and nothing is kept (features/aiGate.ts).
      if (!isAiNotAgreed(err)) throw err;
      ai.lost();
      setNotBuilt(true);
      setStep("inputs");
    } finally {
      building.current = false;
      setPreviewLoading(false);
      setStage(null);
    }
  };

  // In edit mode, whether the current answers fork a brand-new plan or modify
  // the existing one in place. Drives whether we regenerate (createPlan) or just
  // recompute targets — see decidePlanEdit for the locked trigger.
  const editDecision = editMode && editPlan
    ? decidePlanEdit(editPlan, { mode: effectiveMode, goalText, startDate })
    : "new";
  const isModify = editMode && editDecision === "modify";

  const goReview = () => {
    // A modify keeps the existing goals, so there's nothing to generate — we
    // only recompute the calorie target locally, and nothing goes to the AI.
    if (isModify) {
      setStep("review");
      return;
    }
    // Nor does the logging plan the safety check picks (features/plan/generate.ts).
    if (gated) {
      setStep("review");
      void runPreview();
      return;
    }
    ai.withAgreement(() => {
      setStep("review");
      void runPreview();
    });
  };

  const inputsValid = age != null && (gatedByAnswers || (sex != null && heightCm != null && weightKg != null));

  const bodyOf = (pick: typeof changed): WizardBody => ({
    age: pick(age, opened.age),
    sex: pick(sex, opened.sex),
    activityLevel: pick(activityLevel, opened.activityLevel),
    units: pick(unitPref, opened.units),
    ...(!gatedByAnswers && {
      heightCm: pick(heightCm, opened.heightCm),
      weightKg: pick(weightKg, opened.weightKg),
      // Null, not absent: an emptied box takes the stored goal weight away.
      goalWeightKg: pick(goalWeightKg ?? null, opened.goalWeightKg ?? null),
    }),
  });
  /** The body stats changed here, to reconcile into the profile on commit (shared
   *  by the new-plan and modify-in-place paths). */
  const buildBody = (): WizardBody => ({
    ...bodyOf(changed),
    ...(!gatedByAnswers && (weightTouched.current ? { weightKg } : { weightKg: undefined, weighedKg })),
  });

  /** Save once, however often the button is pressed. */
  const saving = useRef(false);
  const saveOnce = async (save: () => unknown) => {
    if (saving.current) return;
    saving.current = true;
    try {
      await save();
    } catch (err) {
      reportSaveFailure("your plan", err);
    } finally {
      saving.current = false;
    }
  };

  const start = () => {
    if (!preview) return;
    const plan: Plan = {
      ...preview.plan,
      liability: { acknowledged: true, acceptedAt: new Date().toISOString(), appVersion: APP_VERSION },
      // 0 means "not tracking" — store it as absent rather than a zero target.
      ...(weeklyExerciseDays > 0 ? { weeklyExerciseDays } : {}),
    };
    void saveOnce(() => onComplete(plan, { ...buildBody(), shown: bodyOf((is) => is) }, answered));
  };

  /** Commit an in-place plan modification (edit mode, non-forking change). */
  const commitModify = () => {
    void saveOnce(() =>
      onModify?.(buildBody(), {
        endDate,
        durationWeeks: weeksBetween(startDate, endDate),
        weeklyExerciseDays,
        safety: intake,
      }, answered),
    );
  };

  return (
    <div className="wizard">
      {onClose && (
        <div className="wizard-top">
          <button className="icon-btn" aria-label="Close" onClick={onClose}>
            <CloseIcon size={20} />
          </button>
        </div>
      )}
      {step === "disclaimer" && <DisclaimerCard onAccept={() => setStep("mode")} />}

      {step === "mode" && (
        <div className="mode-body wizard-step">
          <WizardHead n={1} title="What's your goal?" />

          <label className="field goal-describe">
            <span className="field-label">Describe it in your own words (optional)</span>
            <textarea
              className="text-area"
              rows={2}
              placeholder="e.g. lose a couple of pounds"
              value={goalText}
              onChange={(e) => setGoalText(e.target.value)}
            />
            <span className="muted small field-hint">The more specific you are, the better your plan fits.</span>
          </label>

          <div className="wizard-nav">
            <button className="btn primary block" onClick={() => setStep("safety")}>
              Continue
            </button>
          </div>
        </div>
      )}

      {step === "safety" && (
        <div className="mode-body wizard-step">
          <WizardHead n={2} title="About you" />
          {/* What this step sends is what buildInput puts in the plan request:
              the body answers only for a plan that counts calories, and the
              safety answers never. Ask Health and Find patterns do tell the AI
              that one of the safety answers applies (NO_TARGET_NOTE in
              features/ask/ask.ts), and both lines here must stay true of it. */}
          <p className="muted small">
            {tracksFood
              ? "Everything about your body in one place. Building your plan sends your age, sex, height, weight and goal weight to an AI, and only with your agreement."
              : "Everything about your body in one place. This kind of plan is made in this app, so making it sends nothing to an AI."}
          </p>

          <div className="form-grid">
            <AgeField age={age} onChange={setAge} />
            <SexField sex={sex} onChange={setSex} />
          </div>

          {!gatedByAnswers && (
            <>
              <BodyStatsFields
                units={unitPref}
                heightCm={heightCm}
                weightKg={weightKg}
                onUnits={setUnitPref}
                onHeightCm={setHeightCm}
                onWeightKg={(kg) => {
                  weightTouched.current = true;
                  setWeightKg(kg);
                }}
              />
              <GoalWeightField
                units={unitPref}
                goalWeightKg={goalWeightKg}
                onChange={setGoalWeightKg}
                optional
              />
              {lowWeight && <LowWeightNotice />}
            </>
          )}

          <div className="section-label">Safety check</div>
          <p className="muted small">
            These answers decide the kind of plan. They are kept with your profile in your
            ConjureOS account, and making a plan never sends them to an AI. If one of them applies,
            Ask Health and Find patterns tell the AI that one does, but not which.
          </p>
          <label className="check-row">
            <input type="checkbox" checked={pregnant} onChange={(e) => setPregnant(e.target.checked)} />
            <span>Pregnant or recently postpartum</span>
          </label>
          <label className="check-row">
            <input type="checkbox" checked={cardiacFlag} onChange={(e) => setCardiacFlag(e.target.checked)} />
            <span>A heart condition, or a doctor has told me to be careful with exercise</span>
          </label>

          {gatedByAnswers && (
            <div className="notice notice-soft">
              <AlertTriangle />
              <span>
                Based on your answers we'll keep this to food & habit tracking. Talk to your doctor before
                adding exercise.
              </span>
            </div>
          )}

          {age == null ? (
            <p className="muted small">Enter your age to continue.</p>
          ) : (
            !gatedByAnswers && sex == null && <p className="muted small">Choose your sex to continue. It changes the calorie estimate.</p>
          )}
          <div className="wizard-nav">
            <button className="btn" onClick={() => setStep("mode")}>Back</button>
            <button className="btn primary" disabled={!inputsValid} onClick={() => setStep("inputs")}>
              Continue
            </button>
          </div>
        </div>
      )}

      {step === "inputs" && (
        <div className="mode-body wizard-step">
          <WizardHead n={3} title="Your plan" />

          {/* Start date is only editable when editing a plan — moving it forks a
              new plan. On first creation it's simply "today". */}
          <PlanDatesField
            startDate={startDate}
            endDate={endDate}
            onStart={setStartDate}
            onEnd={setEndDate}
            hideStart={!editMode}
          />

          <div className="field" role="group" aria-label="How active is a typical day?">
            <span className="field-label">How active is a typical day?</span>
            <div className="chip-row">
              {EATER_ACTIVITY_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={activityLevel === o.value}
                  className={`chip${activityLevel === o.value ? " active" : ""}`}
                  onClick={() => setActivityLevel(o.value)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <span className="muted small field-hint">Used only to estimate your daily calories.</span>
          </div>

          <div className="field" role="group" aria-label="Want to move most days?">
            <span className="field-label">Want to move most days?</span>
            <div className="chip-row">
              {EXERCISE_DAY_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={weeklyExerciseDays === d}
                  className={`chip${weeklyExerciseDays === d ? " active" : ""}`}
                  onClick={() => setWeeklyExerciseDays(d)}
                >
                  {d === 0 ? "Not tracking" : `${d}× a week`}
                </button>
              ))}
            </div>
            <span className="muted small field-hint">
              We just count the days you record any exercise — nothing is prescribed.
            </span>
          </div>

          {notBuilt && (
            <p className="notice notice-error">
              {withHelp(
                "Your plan was not built. Your AI agreement was withdrawn, and nothing of the plan was kept.",
                goalText,
              )}
            </p>
          )}
          {ai.notSaved && <p className="notice notice-error">{AI_AGREEMENT_NOT_SAVED}</p>}

          <div className="wizard-nav">
            <button className="btn" onClick={() => setStep("safety")}>Back</button>
            <button className="btn primary" disabled={!inputsValid} onClick={goReview}>
              {isModify ? "Review changes" : editMode ? "Rebuild my plan" : "Build my plan"}
            </button>
          </div>
          {!isModify && !gated && ai.agreed === false && (
            <p className="muted small">
              Building your plan uses the AI. You are asked to agree before anything is sent.
            </p>
          )}
        </div>
      )}

      {step === "review" && isModify && (
        <div className="mode-body wizard-step">
          <WizardHead n={4} title="Review your changes" />

          <p className="plan-summary">
            {gated
              ? "We'll update this plan in place."
              : "We'll update this plan in place and keep its goals as they are."}
          </p>

          {tracksFood && localCalorieTarget() != null ? (
            <div className="calorie-callout">
              <div className="calorie-callout-num">
                <span className="big-number">{Math.round(localCalorieTarget()!)}</span>
                <span className="big-unit">kcal / day</span>
              </div>
              <span className="muted small">
                Your new daily calorie target, recomputed from your stats and goal weight. This is
                what the ring on your home screen tracks.
              </span>
            </div>
          ) : (
            <p className="muted small">This plan has no calorie target.</p>
          )}
          {lowWeight && <LowWeightNotice />}

          <div className="wizard-nav">
            <button className="btn" onClick={() => setStep("inputs")}>Back</button>
            <button className="btn primary" onClick={commitModify}>
              <CheckIcon size={16} /> Save changes
            </button>
          </div>
        </div>
      )}

      {step === "review" && !isModify && (
        <div className="mode-body wizard-step">
          <WizardHead n={4} title="Here's your plan" />

          {previewLoading || !preview ? (
            <div className="center-fill">
              <div className="spinner" />
              <p className="muted small">{stage ? STAGE_LABELS[stage] : "Putting your plan together…"}</p>
            </div>
          ) : (
            <>
              {inDanger && (
                <div className="notice notice-error" role="alert">
                  <div>{inDanger}</div>
                </div>
              )}
              {preview.usedFallback && (
                <div className="notice notice-soft">
                  <div>
                    We used a safe starter plan for now — tweak it or regenerate any time.
                    {whyNoPlan && (
                      <div className="muted small">Why the AI didn't generate one: {whyNoPlan}</div>
                    )}
                  </div>
                </div>
              )}
              <p className="plan-summary">{preview.gen.summary}</p>
              {lowWeight && <LowWeightNotice />}

              {tracksFood && preview.plan.targets?.dailyCalories != null && (
                <div className="calorie-callout">
                  <div className="calorie-callout-num">
                    <span className="big-number">{Math.round(preview.plan.targets.dailyCalories)}</span>
                    <span className="big-unit">kcal / day</span>
                  </div>
                  <span className="muted small">
                    Your daily calorie target, computed from your stats and goal weight. This is
                    what the ring on your home screen tracks.
                  </span>
                </div>
              )}

              {tweakOpen && (
                <label className="field">
                  <span className="field-label">What should change?</span>
                  <input
                    className="text-input"
                    placeholder="e.g. more protein, easier breakfasts"
                    aria-label="What should change?"
                    value={tweakText}
                    onChange={(e) => setTweakText(e.target.value)}
                  />
                  <button
                    className="btn block"
                    onClick={() => {
                      const extra = tweakText.trim();
                      ai.withAgreement(() => {
                        setTweakOpen(false);
                        void runPreview(extra);
                        setTweakText("");
                      });
                    }}
                  >
                    Regenerate
                  </button>
                </label>
              )}

              <div className="notice notice-soft disclaimer-inline">
                <AlertTriangle />
                <span>{DISCLAIMER_SHORT}</span>
              </div>

              <div className="wizard-nav">
                {!tweakOpen && !gated && (
                  <button className="btn" onClick={() => setTweakOpen(true)}>Tweak it</button>
                )}
                <button className="btn primary" onClick={start}>
                  <CheckIcon size={16} /> Start plan
                </button>
              </div>

            </>
          )}
        </div>
      )}
      {ai.sheet}
    </div>
  );
}

function WizardHead({ n, title }: { n: number; title: string }) {
  return (
    <div className="wizard-head">
      <span className="wizard-step-num">Step {n} of 4</span>
      <h1>{title}</h1>
    </div>
  );
}
