/**
 * Today's weigh-in: the box and its Log button, on the home card and under
 * Trends on the Plan tab. A weight nobody has is refused in words, never saved
 * and never quietly changed into another one.
 */

import { useState } from "react";
import type { Profile } from "../types";
import { getRepository } from "../data/repository";
import { reportSaveFailure } from "../data/saveFailure";
import { todayISO } from "../features/diary";
import { weightToDisplay, weightToKg, weightUnit } from "../features/units";
import { MAX_WEIGHT_KG, MIN_WEIGHT_KG } from "./PlanFields";
import { NumberField } from "./NumberField";

export function WeighIn({ units, onLogged }: { units: Profile["units"]; onLogged: () => void }) {
  const [weight, setWeight] = useState<number | undefined>();
  const [refused, setRefused] = useState(false);
  const least = Math.ceil(weightToDisplay(MIN_WEIGHT_KG, units));
  const most = Math.floor(weightToDisplay(MAX_WEIGHT_KG, units));
  const label = `Today's weight (${weightUnit(units)})`;

  const log = async () => {
    if (weight == null) return;
    const believable = weight >= least && weight <= most;
    setRefused(!believable);
    if (!believable) return;
    try {
      const repo = await getRepository();
      // Kept to 2 decimals so a 1-decimal lb entry (0.1 lb is about 0.045 kg) round-trips.
      await repo.upsertWeight({ date: todayISO(), weightKg: Math.round(weightToKg(weight, units) * 100) / 100 });
      setWeight(undefined);
      onLogged();
    } catch (err) {
      reportSaveFailure("that weight", err);
    }
  };

  return (
    <>
      <div className="row gap weigh-in">
        <NumberField
          value={weight}
          decimals={1}
          placeholder={label}
          aria-label={label}
          onChange={(n) => {
            setWeight(n);
            setRefused(false);
          }}
        />
        <button className="btn primary" disabled={weight == null} onClick={() => void log()}>
          Log
        </button>
      </div>
      {refused && (
        <p className="notice notice-error" role="alert">
          Enter a weight between {least} and {most} {weightUnit(units)}.
        </p>
      )}
    </>
  );
}
