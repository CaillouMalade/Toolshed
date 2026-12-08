// The separation model picker: the two 6-part models only (next-round.md, v0.3), each with a
// Speed and a Quality gauge and one line on what it is for. The engine still knows the others
// (4-part, single instrument): runs made with them open as before, and the Fix menu uses the
// single-instrument ones to pull a part out of Other. They are just not offered for a new run.

import type { EngineModel, ModelList } from "../contract";
import { isSpecialist, MODEL_TITLES, modelName } from "../fixes";

/** Offered for a new run, in this order. */
export const PICKER_MODELS = ["bs_roformer_sw", "htdemucs_6s"] as const;

export interface ModelFacts {
  /** Its short name in the picker (the engine's label adds the parts and a word on quality). */
  title: string;
  /** 1 (slowest) to 5. */
  speed: number;
  /** 1 to 5. */
  quality: number;
  subtitle: string;
  /** Where its time was measured: a 3-minute song (2:57) on the development laptop (engine.md 11.4, 11.5). */
  measured: string;
  /** On a Mac's graphics (Apple GPU), when known (next-round.md, 2026-12-07). */
  mac: string | null;
}

export const MODEL_FACTS: Record<string, ModelFacts> = {
  bs_roformer_sw: {
    title: MODEL_TITLES.bs_roformer_sw,
    speed: 1,
    quality: 5,
    subtitle: "Slower but better.",
    measured: "42 s for a 3-minute song on an RTX 4050",
    mac: "119.6 s for one song on a Mac, in one test",
  },
  htdemucs_6s: {
    title: MODEL_TITLES.htdemucs_6s,
    speed: 5,
    quality: 2,
    subtitle: "Quick backing tracks; weak on single instruments.",
    measured: "6.5 s for a 3-minute song on an RTX 4050",
    mac: null,
  },
};

/**
 * The picker's models from the engine's list: the two above, and in a development build the
 * development helpers that separate a whole track (not one instrument).
 */
export function pickerModels(list: ModelList, devBuild: boolean): EngineModel[] {
  const ours = PICKER_MODELS.map((name) => list.models.find((m) => m.name === name)).filter((m): m is EngineModel => !!m);
  const dev = devBuild ? list.models.filter((m) => m.development_only && !isSpecialist(m)) : [];
  return [...ours, ...dev];
}

/** Five pencil pips, `value` of them inked. Read out as "Speed: 1 out of 5". */
export function Gauge({ label, value }: { label: string; value: number }) {
  return (
    <span className="gauge" role="img" aria-label={`${label}: ${value} out of 5`}>
      <span className="gauge-label" aria-hidden="true">
        {label}
      </span>
      <span className="gauge-pips" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={i <= value ? "pip pip-on" : "pip"} />
        ))}
      </span>
    </span>
  );
}

/**
 * Radio cards, one per model. `timing` gives this computer's own time when it has runs of that
 * model (else the measured reference is shown); `value` null checks nothing (a saved model that
 * is no longer offered).
 */
export function ModelPicker({
  list,
  models,
  value,
  name,
  legend,
  onChange,
  timing,
  disabled = false,
  extra,
}: {
  list: ModelList | null;
  models: EngineModel[];
  value: string | null;
  name: string;
  legend: string;
  onChange: (model: string) => void;
  timing?: (model: string) => string | null;
  disabled?: boolean;
  /** More facts for a model (its download, its parts), shown under its line. */
  extra?: (m: EngineModel) => string | null;
}) {
  return (
    <fieldset className="model-choices" data-testid={`${name}-choices`}>
      <legend className="label">{legend}</legend>
      {models.map((m) => {
        const facts = MODEL_FACTS[m.name];
        const own = timing?.(m.name) ?? null;
        const time = own ?? (facts ? [facts.measured, facts.mac].filter(Boolean).join("; ") : null);
        const more = extra?.(m) ?? null;
        return (
          <label key={m.name} className="model-choice">
            <input
              type="radio"
              name={name}
              value={m.name}
              checked={value === m.name}
              aria-disabled={disabled || undefined}
              onChange={() => {
                if (!disabled) onChange(m.name);
              }}
            />
            <span className="model-choice-body">
              <span className="model-choice-head">
                <span className="model-choice-name">{facts?.title ?? modelName(list, m.name)}</span>
                {facts && (
                  <span className="model-gauges">
                    <Gauge label="Speed" value={facts.speed} />
                    <Gauge label="Quality" value={facts.quality} />
                  </span>
                )}
              </span>
              {facts && <span className="model-choice-subtitle">{facts.subtitle}</span>}
              {(time || more) && <span className="hint">{[time && time[0].toUpperCase() + time.slice(1) + ".", more].filter(Boolean).join(" ")}</span>}
              {!facts && m.description && <span className="hint">{m.description}</span>}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
