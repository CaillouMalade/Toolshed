import type { CSSProperties } from "react";
import type { EngineResult, ModelList } from "../contract";
import { orderedStems, stemLabel, stemStyle, trackPills } from "../describe";
import { modelName } from "../fixes";
import type { KeyInfo } from "../playalong/types";
import { MODEL_FACTS } from "./ModelPicker";

/**
 * What a musician looks for first, as pills: the key, the tempo, the time signature, the length
 * and the model; then, under "Instruments detected", the parts in the track, loudest first, in
 * their colours. v0.2's Details drawer (the engine's
 * sentence, loudness, where each part plays) is gone: the mixer's waveforms show where each part
 * plays, bigger, and the percentages read as a score nobody needed.
 */
export function DescriptionPanel({ result, models = null, chordsKey = null }: { result: EngineResult; models?: ModelList | null; chordsKey?: KeyInfo | null }) {
  const stems = orderedStems(result.stems).filter((s) => s.present);
  const model = result.separator.name;
  return (
    <section className="sketch card description" aria-labelledby="desc-title">
      <h2 id="desc-title">About this track</h2>
      <ul className="pills" aria-label="The track">
        {trackPills(result, chordsKey).map((p) => (
          <li key={p.label} className={p.value === null ? "pill pill-missing" : "pill"} data-testid={`pill-${p.label.toLowerCase()}`}>
            <span className="pill-label">{p.label}</span> {p.value ?? p.missing ?? "not found"}
            {p.note && <span className="pill-label">({p.note})</span>}
          </li>
        ))}
        <li className="pill" data-testid="pill-model" title={`Separated by ${modelName(models, model)}`}>
          <span className="pill-label">Model</span> {MODEL_FACTS[model]?.title ?? modelName(models, model)}
        </li>
      </ul>
      {stems.length > 0 && (
        <>
          <p className="pills-title" id="parts-title">
            Instruments detected
          </p>
          <ul className="pills part-pills" aria-labelledby="parts-title">
            {stems.map((s) => (
              <li key={s.name} className="pill part-pill" style={stemStyle(s.name) as CSSProperties}>
                {stemLabel(s.name)}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
