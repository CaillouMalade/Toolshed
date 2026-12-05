import type { CSSProperties } from "react";
import type { EngineResult } from "../contract";
import { describeFacts, formatPercent, formatRanges, orderedStems, stemLabel, stemStyle } from "../describe";

/** Summary sentence, key numbers, and which parts are present and where. */
export function DescriptionPanel({ result }: { result: EngineResult }) {
  const duration = result.description.duration_s || result.audio.duration_s || 1;
  return (
    <section className="sketch card description" aria-labelledby="desc-title">
      <h2 id="desc-title">About this track</h2>
      <p className="summary">{result.description.summary}</p>
      <dl className="facts">
        {describeFacts(result).map((f) => (
          <div className={f.minor ? "fact fact-minor" : "fact"} key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
            {f.hint && <dd className="fact-hint">{f.hint}</dd>}
          </div>
        ))}
      </dl>
      <h3>Parts</h3>
      <ul className="parts">
        {orderedStems(result.stems).map((s) => (
          <li key={s.name} className={s.present ? "part" : "part part-absent"} style={stemStyle(s.name) as CSSProperties}>
            <span className="swatch" aria-hidden />
            <span className="part-name">{stemLabel(s.name)}</span>
            <span className="part-share" title="Share of the total energy">
              {s.present ? formatPercent(s.energy_share) : "not detected"}
            </span>
            <span className="timeline" role="img" aria-label={`${stemLabel(s.name)} active ${formatRanges(s.active_ranges, 10)}`}>
              {s.active_ranges.map(([a, b], i) => (
                <span
                  key={i}
                  className="timeline-range"
                  style={{
                    left: `${(a / duration) * 100}%`,
                    width: `${Math.max(0.6, ((b - a) / duration) * 100)}%`,
                  }}
                />
              ))}
            </span>
            <span className="part-ranges" title={s.present ? formatRanges(s.active_ranges, 20) : undefined}>
              {s.present ? formatRanges(s.active_ranges, 2) : ""}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
