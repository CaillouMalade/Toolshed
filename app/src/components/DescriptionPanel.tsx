import { useId, useState, type CSSProperties } from "react";
import type { EngineResult } from "../contract";
import type { StemInfo } from "../contract";
import { describeFacts, formatPercent, formatRanges, orderedStems, stemLabel, stemStyle } from "../describe";

/** Sections shown before "+N more". */
const RANGES_SHOWN = 2;

/**
 * Where a part plays, as times: the first sections, then a "+N more" button that lists them all
 * on a line of their own (a tooltip alone reached neither the keyboard nor a touch screen).
 */
function PartRanges({ stem }: { stem: StemInfo }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!stem.present) return <span className="part-ranges" />;
  const ranges = stem.active_ranges;
  const more = ranges.length - RANGES_SHOWN;
  return (
    <>
      <span className="part-ranges">
        <span className="part-ranges-text">{formatRanges(ranges.slice(0, RANGES_SHOWN), RANGES_SHOWN)}</span>
        {more > 0 && (
          <button type="button" className="link part-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
            {open ? "fewer" : `+${more} more`}
            <span className="visually-hidden"> sections of the {stemLabel(stem.name).toLowerCase()}</span>
          </button>
        )}
      </span>
      {more > 0 && (
        <span id={id} className="part-all" hidden={!open}>
          {formatRanges(ranges, ranges.length)}
        </span>
      )}
    </>
  );
}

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
            <span className="timeline" role="img" aria-label={`${stemLabel(s.name)} active ${formatRanges(s.active_ranges, s.active_ranges.length)}`}>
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
            <PartRanges stem={s} />
          </li>
        ))}
      </ul>
    </section>
  );
}
