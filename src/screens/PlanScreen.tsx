import { useEffect, useRef, useState } from "react";
import type { Goals, Plan, Profile, WeightEntry } from "../types";
import { DEFAULT_GOALS } from "../types";
import { getRepository } from "../data/repository";
import { bmi } from "../features/goals";
import { givenStats, kcalFloor, modeTracksFood, noTargetBecause } from "../features/plan/model";
import { saveTypedTargets, targetsToGoals } from "../features/plan/planService";
import { belowHealthyWeight, LOW_WEIGHT_LINE } from "../features/safety/intakeGate";
import { fmtWeight, weightToDisplay, weightUnit } from "../features/units";
import { Sparkline } from "../components/Sparkline";
import { NumberField } from "../components/NumberField";
import { pickWeightKg } from "../components/WeightCard";
import { WeighIn } from "../components/WeighIn";
import { toIntInRange } from "../features/num";
import { weekExerciseProgress, type WeekExerciseProgress } from "../features/exercise";

/**
 * Plan hub — the home for the user's plan and how it's tracking. Sections:
 *   1. Your plan: the headline and the "Edit plan" entry point (or a call to
 *      build one).
 *   2. Daily targets, for plans that track food.
 *   3. Movement: days this week with any exercise, when the plan sets a goal.
 *   4. Trends: the weight graph + weigh-in + history, with a graceful empty
 *      state that keeps the graph's footprint fixed (no layout jump).
 */
export function PlanScreen({
  profile,
  plan,
  tracksCalories,
  goals,
  onPlanChange,
  onEditPlan,
  onChangeAnswers,
  onStartPlan,
  weighedIn = false,
  onWeighed,
  nonce = 0,
}: {
  /** At their weight by now (features/plan/model.ts, `atWeightNow`). */
  profile: Profile | null;
  /** As it may be shown (features/plan/display.ts, `planToShow`). */
  plan: Plan | null;
  /** False for someone with no calorie target (features/plan/model.ts). */
  tracksCalories: boolean;
  goals: Goals;
  onPlanChange: (plan: Plan | null) => void;
  /** Edit the whole plan — re-opens the wizard questions (goals, dates, stats). */
  onEditPlan: () => void;
  /** The same, opened at the safety answers. */
  onChangeAnswers: () => void;
  /** Open the plan wizard — the Plan tab's own entry point when no plan exists. */
  onStartPlan: () => void;
  /** `profile`'s weight is from a weigh-in, not one typed for the plan. */
  weighedIn?: boolean;
  /** After a weigh-in here: it can take the target away, or give it back. */
  onWeighed?: () => void;
  /** Bumped by the app after any write, so derived views re-read. */
  nonce?: number;
}) {
  // The target was worked out from an age an older version filled in.
  const ageUnasked =
    plan && modeTracksFood(plan.mode) && profile && !profile.placeholderStats && givenStats(plan, profile).age == null;
  const screen = useRef<HTMLDivElement>(null);
  const because = noTargetBecause(plan, profile);
  return (
    <div className="plan-screen" ref={screen}>
      {!plan && (
        <PlanCtaCard tracksCalories={tracksCalories} lowWeight={because === "weight" ? profile : null} onStartPlan={onStartPlan} />
      )}
      {plan && (
        <PlanHeaderSection
          plan={plan}
          because={because}
          profile={profile}
          onEditPlan={onEditPlan}
          onChangeAnswers={onChangeAnswers}
          onWeighInAgain={
            weighedIn ? () => screen.current?.querySelector<HTMLInputElement>(".weigh-in input")?.focus() : undefined
          }
        />
      )}
      {ageUnasked && (
        <p className="muted small">
          This plan takes your age as {profile.age}, which the app may have filled in for you. Check it in Edit plan.
        </p>
      )}
      {plan && modeTracksFood(plan.mode) && (
        <PlanTargetsSection plan={plan} goals={goals} profile={profile} onPlanChange={onPlanChange} />
      )}
      {plan && (plan.weeklyExerciseDays ?? 0) > 0 && (
        <ExerciseGoalSection target={plan.weeklyExerciseDays!} nonce={nonce} />
      )}
      <TrendsPanel profile={profile} nonce={nonce} onWeighed={onWeighed} />
    </div>
  );
}

const goalTooLow = (p: Profile): boolean => belowHealthyWeight(p.goalWeightKg, p.heightCm);

/** Which weight is below the healthy range, and that it is. */
const lowWeightReason = (p: Profile): string =>
  `${goalTooLow(p) ? `Goal weight ${fmtWeight(p.goalWeightKg!, p.units)}.` : `Weight now ${fmtWeight(p.weightKg, p.units)}.`} ${LOW_WEIGHT_LINE}`;

/** The plan's headline + the "Edit plan" entry point. */
function PlanHeaderSection({
  plan,
  because,
  profile,
  onEditPlan,
  onChangeAnswers,
  onWeighInAgain,
}: {
  plan: Plan;
  /** Why there is no calorie target, when something rules it out. */
  because: ReturnType<typeof noTargetBecause>;
  profile: Profile | null;
  onEditPlan: () => void;
  onChangeAnswers: () => void;
  /** To the weigh-in box, when the weight now is a weigh-in: a slip is mended
   *  there, with the plan left as it is. */
  onWeighInAgain?: () => void;
}) {
  const target =
    plan.targets?.dailyCalories != null
      ? `${plan.targets.dailyCalories.toLocaleString()} cal a day`
      : modeTracksFood(plan.mode)
        ? "Daily targets below"
        : plan.mode === "logging_only"
          ? "No calorie target"
          : null;
  return (
    <section className="plan-section">
      <div className="section-label">
        Your plan
        <span className="section-actions">
          <button className="link-btn section-action" onClick={onEditPlan}>
            Edit plan
          </button>
        </span>
      </div>
      {plan.goalText && <p className="plan-goal-text">{plan.goalText}</p>}
      <p className="muted small">
        {[target, plan.endDate ? `until ${plan.endDate}` : null].filter(Boolean).join(" · ")}
      </p>
      {because === "answers" && (
        <p className="muted small">
          That is because of your safety answers.{" "}
          <button type="button" className="link-btn" onClick={onChangeAnswers}>
            Change my answers
          </button>
        </p>
      )}
      {because === "weight" && profile && (
        <p className="muted small">
          {lowWeightReason(profile)}{" "}
          {onWeighInAgain && !goalTooLow(profile) && (
            <>
              <button type="button" className="link-btn" onClick={onWeighInAgain}>
                Weigh in again
              </button>
              {" · "}
            </>
          )}
          <button type="button" className="link-btn" onClick={onChangeAnswers}>
            Check my weights
          </button>
        </p>
      )}
    </section>
  );
}

// ── Daily targets (advanced manual override) ───────────────────────────

type GoalsDraft = { calories?: number; protein?: number; carbs?: number; fat?: number };
/** A draft field the user may have blanked out: fall back to `dflt`. */
function clampNum(v: number | undefined, min: number, max: number, dflt: number): number {
  return toIntInRange(v, min, max) ?? dflt;
}
function draftToGoals(d: GoalsDraft): Goals {
  return {
    calories: clampNum(d.calories, 0, 10000, DEFAULT_GOALS.calories),
    protein: clampNum(d.protein, 0, 600, DEFAULT_GOALS.protein),
    carbs: clampNum(d.carbs, 0, 900, DEFAULT_GOALS.carbs),
    fat: clampNum(d.fat, 0, 400, DEFAULT_GOALS.fat),
  };
}

/**
 * Manual override of the plan's daily calorie/macro targets. Lives on the Plan
 * tab (targets are a plan property); collapsed by default. Editing here writes
 * straight to `plan.targets` so the diary ring updates — until the next plan
 * edit recomputes them from your stats.
 */
function PlanTargetsSection({
  plan,
  goals,
  profile,
  onPlanChange,
}: {
  plan: Plan;
  goals: Goals;
  profile: Profile | null;
  onPlanChange: (plan: Plan | null) => void;
}) {
  const current = targetsToGoals(plan, goals);
  const [open, setOpen] = useState(false);
  const [g, setG] = useState<GoalsDraft>(current);
  const [busy, setBusy] = useState(false);
  // How many times in a row it was too low: each is said again.
  const [tooLow, setTooLow] = useState(0);
  const sex = profile?.placeholderStats ? undefined : profile?.sex;

  const save = async () => {
    setBusy(true);
    try {
      const next = await saveTypedTargets(plan, draftToGoals(g), sex);
      setTooLow((n) => (next ? 0 : n + 1));
      if (!next) return;
      onPlanChange(next);
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="plan-section">
      <div className="section-label">
        Daily targets
        <button
          className="link-btn section-action"
          onClick={() => {
            setG(current);
            setTooLow(0);
            setOpen((o) => !o);
          }}
        >
          {open ? "Cancel" : "Adjust"}
        </button>
      </div>

      {!open ? (
        <div className="summary-card targets-summary">
          <span className="targets-cal">
            <strong>{current.calories}</strong> cal
          </span>
          <span className="muted small">
            P {current.protein} · C {current.carbs} · F {current.fat} g
          </span>
        </div>
      ) : (
        <div className="summary-card column">
          <p className="muted small">
            Set your own targets. This overrides what your plan computed, until your next plan edit
            recalculates it.
          </p>
          <div className="form-grid">
            <label className="field">
              <span>Calories</span>
              <NumberField
                value={g.calories}
                min={0}
                max={10000}
                onChange={(n) => {
                  setG({ ...g, calories: n });
                  setTooLow(0);
                }}
                aria-label="Calories"
              />
            </label>
            <label className="field">
              <span>Protein (g)</span>
              <NumberField value={g.protein} min={0} max={600} onChange={(n) => setG({ ...g, protein: n })} aria-label="Protein grams" />
            </label>
            <label className="field">
              <span>Carbs (g)</span>
              <NumberField value={g.carbs} min={0} max={900} onChange={(n) => setG({ ...g, carbs: n })} aria-label="Carbs grams" />
            </label>
            <label className="field">
              <span>Fat (g)</span>
              <NumberField value={g.fat} min={0} max={400} onChange={(n) => setG({ ...g, fat: n })} aria-label="Fat grams" />
            </label>
          </div>
          {tooLow > 0 && (
            <p key={tooLow} className="notice notice-error" role="alert">
              The lowest this app sets is {kcalFloor(sex).toLocaleString()} calories a day. For less, talk to a doctor or dietitian first.
            </p>
          )}
          <button className="btn primary block" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save targets"}
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Empty-state entry point shown on the Plan tab when the user has no plan yet —
 * so the tab is a second, obvious way to start one (not a blank screen). Any
 * body stats / weigh-ins already entered are carried into the wizard, so
 * starting here never loses that data.
 */
function PlanCtaCard({
  tracksCalories,
  lowWeight,
  onStartPlan,
}: {
  tracksCalories: boolean;
  /** The person, when a weight below the healthy range is why there is no target. */
  lowWeight: Profile | null;
  onStartPlan: () => void;
}) {
  return (
    <section className="plan-section">
      <div className="section-label">Your plan</div>
      <div className="summary-card column plan-cta-card">
        <div className="plan-cta-title">Build your plan</div>
        <p className="muted small plan-cta-blurb">
          {tracksCalories
            ? "A plan sets your daily calorie and macro targets from your goal, and tracks your weight against it. It takes a minute, and your stats and weigh-ins carry straight in."
            : "A plan for food and habit tracking, with no calorie target. It takes a minute."}
        </p>
        {lowWeight && <p className="muted small">{lowWeightReason(lowWeight)}</p>}
        <button className="btn primary block" onClick={onStartPlan}>
          Build your plan
        </button>
      </div>
    </section>
  );
}

/**
 * Weekly movement goal: how many days this week the user recorded any exercise,
 * against their plan's target. Read-only — nothing is prescribed; it just
 * reflects what already reached the calorie ring, so the two can never disagree.
 */
function ExerciseGoalSection({ target, nonce = 0 }: { target: number; nonce?: number }) {
  const [prog, setProg] = useState<WeekExerciseProgress | null>(null);

  useEffect(() => {
    let alive = true;
    weekExerciseProgress(target)
      .then((r) => alive && setProg(r))
      .catch(() => alive && setProg(null));
    return () => {
      alive = false;
    };
  }, [target, nonce]);

  const done = prog?.days ?? 0;
  const hit = done >= target;
  return (
    <section className="plan-section">
      <div className="section-label">Movement</div>
      <div className="summary-card column">
        <div className="exercise-goal-head">
          <strong>
            {done} of {target}
          </strong>{" "}
          <span className="muted">days this week</span>
          {hit && <span className="exercise-goal-hit">✓ goal met</span>}
        </div>
        <div className="exercise-goal-dots" aria-hidden>
          {(prog?.weekDates ?? []).map((d) => (
            <span
              key={d}
              className={`exercise-dot${prog?.activeDates.includes(d) ? " on" : ""}`}
              title={d}
            />
          ))}
        </div>
        <p className="muted small">
          Counts any day with exercise — logged here or synced from Apple Health.
        </p>
      </div>
    </section>
  );
}

// ── Trends ─────────────────────────────────────────────────────────────

function TrendsPanel({ profile, nonce, onWeighed }: { profile: Profile | null; nonce: number; onWeighed?: () => void }) {
  const [weights, setWeights] = useState<WeightEntry[]>([]);

  const reload = async () => {
    const repo = await getRepository();
    setWeights(await repo.listWeights());
  };
  // Again on every change: weigh-ins can be deleted in Settings above this
  // screen, or arrive from another device.
  useEffect(() => {
    void reload();
  }, [nonce]);

  const units = profile?.units ?? "metric";

  // Graceful "last known weight": newest weigh-in, else the plan/profile weight;
  // only truly empty when neither exists (then a prompt, never a bare dash).
  const latestKg = pickWeightKg(weights);
  const oldest = weights[weights.length - 1];
  const latest = weights[0];
  const changeKg = latest && oldest && weights.length > 1 ? latest.weightKg - oldest.weightKg : 0;
  const changeDisplay =
    units === "imperial" ? Math.round(changeKg * 2.2046226218 * 10) / 10 : Math.round(changeKg * 10) / 10;

  return (
    <section className="plan-section">
      <div className="section-label">Trends</div>
      {/* Fixed min-height so the card's footprint stays constant whether it's
          empty, a single weigh-in, or a full trend. */}
      <section className="summary-card column trends-card">
        {latestKg != null ? (
          <>
            <div className="big-stat">
              <span className="big-number">{weightToDisplay(latestKg, units)}</span>
              <span className="big-unit">{weightUnit(units)}</span>
            </div>
            <div className="stat-row">
              {weights.length > 1 && (
                <span className={changeKg <= 0 ? "good" : "bad"}>
                  {changeKg > 0 ? "+" : ""}
                  {changeDisplay} {weightUnit(units)} overall
                </span>
              )}
              {profile && !profile.placeholderStats && (
                <span className="muted">
                  BMI {bmi({ ...profile, weightKg: latest?.weightKg ?? profile.weightKg })}
                </span>
              )}
            </div>
            <Sparkline points={[...weights].reverse().map((w) => w.weightKg)} />
          </>
        ) : (
          <div className="trends-empty muted">Log your first weigh-in to start tracking your trend.</div>
        )}
      </section>

      <WeighIn
        units={units}
        onLogged={() => {
          void reload();
          onWeighed?.();
        }}
      />

      {weights.length > 0 && (
        <ul className="weight-list">
          {weights.map((w) => (
            <li key={w.date} className="weight-row">
              <span>{w.date}</span>
              <span>{fmtWeight(w.weightKg, units)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
