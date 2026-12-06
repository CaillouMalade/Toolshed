import { useId, useState, type CSSProperties } from "react";
import type { EngineResult } from "../contract";
import type { ModelList, StemInfo } from "../contract";
import { describeFacts, formatPercent, formatRanges, orderedStems, stemLabel, stemStyle, trackPills } from "../describe";
import { modelName, partWords } from "../fixes";

/** Sections shown when they all fit; with more, one and a "+N more" button (two were cut off). */
const RANGES_SHOWN = 2;
const RANGES_SHOWN_WITH_MORE = 1;

/**
 * Where a part plays, as times: the first sections, then a "+N more" button that lists them all
 * on a line of their own (a tooltip alone reached neither the keyboard nor a touch screen).
 */
function PartRanges({ stem }: { stem: StemInfo }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!stem.present) return <span className="part-ranges" />;
  const ranges = stem.active_ranges;
  const shown = ranges.length > RANGES_SHOWN ? RANGES_SHOWN_WITH_MORE : RANGES_SHOWN;
  const more = ranges.length - shown;
  return (
    <>
      <span className="part-ranges">
        <span className="part-ranges-text">{formatRanges(ranges.slice(0, shown), shown)}</span>
        {more > 0 && (
          <button type="button" className="link part-more" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
            {open ? "fewer" : `+${more} more`}
            <span className="visually-hidden"> sections of {partWords(stem.name)}</span>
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

/**
 * What a musician looks for first, as pills: the key, the tempo, the length, and which parts are
 * in the track. The sentence the engine wrote, the loudness, the model and where each part plays
 * are behind Details (in v0.1 they all came first, a paragraph of percentages: "unreadable").
 */
export function DescriptionPanel({ result, models = null }: { result: EngineResult; models?: ModelList | null }) {
  const duration = result.description.duration_s || result.audio.duration_s || 1;
  const stems = orderedStems(result.stems);
  return (
    <section className="sketch card description" aria-labelledby="desc-title">
      <h2 id="desc-title">About this track</h2>
      <ul className="pills" aria-label="The track">
        {trackPills(result).map((p) => (
          <li key={p.label} className={p.value === null ? "pill pill-missing" : "pill"}>
            <span className="pill-label">{p.label}</span> {p.value ?? "not found"}
            {p.note && <span className="pill-label">({p.note})</span>}
          </li>
        ))}
      </ul>
      <ul className="pills part-pills" aria-label="Parts">
        {stems.map((s) =>
          s.present ? (
            <li key={s.name} className="pill part-pill" style={stemStyle(s.name) as CSSProperties}>
              {stemLabel(s.name)} <span className="pill-label">{formatPercent(s.energy_share)}</span>
            </li>
          ) : (
            <li key={s.name} className="pill part-pill part-pill-absent">
              No {stemLabel(s.name).toLowerCase()}
            </li>
          ),
        )}
      </ul>
      <details className="description-details">
        <summary>Details</summary>
        <p className="summary">{result.description.summary}</p>
        <dl className="facts">
          {describeFacts(result, (id) => modelName(models, id)).map((f) => (
            <div className={f.minor ? "fact fact-minor" : "fact"} key={f.label}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
              {f.hint && <dd className="fact-hint">{f.hint}</dd>}
            </div>
          ))}
        </dl>
        <h3>Where each part plays</h3>
        <ul className="parts">
          {stems.map((s) => (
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
      </details>
    </section>
  );
}
