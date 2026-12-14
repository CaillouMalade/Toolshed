// Under the chord line (chords v2): paste a chord sheet and play from it, fix the chord playing
// now by hand, and the optional chord model. Kept apart from PlayAlong.tsx so the panel's layout
// can change around it. What is chosen is kept in the track's folder (chord-sheet.txt,
// chord-edits.json), never written by the engine, so finding the chords again keeps it.
// Quiet interface: no captions under the controls; what needs saying sits behind an (i).

import { useEffect, useId, useRef, useState, type Dispatch, type FormEvent } from "react";
import { CHORD_MODEL_MB, saveChordEdits, saveChordSheet } from "../playalong/api";
import { type ChordLine, isEdited, NO_EDITS, PICKER_QUALITIES, withEdit, withoutEdit } from "../playalong/chordEdits";
import type { PlayAlongAction, PlayAlongState } from "../playalong/state";
import { CHORD_SUFFIX, keyUsesFlats } from "../playalong/timeline";
import type { ChordEdits, ChordQuality, ChordSegment, Job } from "../playalong/types";
import type { Playhead } from "../playhead";
import { InfoTip } from "./InfoTip";
import { Notice } from "./Panels";

const SHARPS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLATS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const mod12 = (n: number) => ((n % 12) + 12) % 12;
const MAX_SHEET_CHARS = 200_000;
/** Below this fit a newly lined-up sheet is kept but not played from: the chords heard stay. */
export const SHEET_FIT_MIN = 0.5;

export const SHEET_NOTE =
  "Chord names are read and lined up with the song; words between them are skipped and a capo line is followed. " +
  "The sheet stays in this track's folder, on this computer.";

export const CHORD_MODEL_NOTE =
  `The chord model is ChordNet from ChordMini (MIT licence), a ${CHORD_MODEL_MB} MB download the first time. ` +
  "It listens to the whole mix and is added to the usual chord finding: on our test songs it gets more chords right. " +
  "Part of the music it learned from is not licensed for commercial use, so use it for your own practice only.";

interface Props {
  runDir: string;
  state: PlayAlongState;
  line: ChordLine | null;
  playhead: Playhead;
  transpose: number;
  dispatch: Dispatch<PlayAlongAction>;
  onStart: (job: Job) => void;
  chordModel: boolean;
  onChordModel: (on: boolean) => void;
}

export function ChordTools({ runDir, state, line, playhead, transpose, dispatch, onStart, chordModel, onChordModel }: Props) {
  const [panel, setPanel] = useState<null | "paste" | "fix">(null);
  const [fixing, setFixing] = useState<ChordSegment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = state.running !== null;
  const sheet = state.chordSheet;
  const edits = state.chordEdits;

  const saving = useRef(Promise.resolve());
  const keep = (next: ChordEdits) => {
    dispatch({ type: "chord_edits", edits: next });
    setError(null);
    // A fast second correction must always be the last snapshot on disk.
    saving.current = saving.current.then(() => saveChordEdits(runDir, next)).then(
      () => setError(null),
      (e: { message?: string }) => setError(`Not saved: ${e?.message ?? "the file could not be written"}.`),
    );
  };

  // A sheet just lined up is played from when it fits the song; otherwise the chords heard stay.
  // Decided once the job ends: a failed run, or another track opened meanwhile, changes nothing.
  const choosing = useRef<{ runDir: string; before: typeof sheet } | null>(null);
  useEffect(() => {
    const asked = choosing.current;
    if (!asked || busy) return;
    choosing.current = null;
    if (asked.runDir === runDir && sheet && sheet !== asked.before) keep({ ...(edits ?? NO_EDITS), use: sheetChoice(sheet.fit) });
  }, [sheet, busy]); // only the job's end decides

  const openFix = () => {
    setFixing(line ? chordNear(line.chords, playhead.get()) : null);
    setPanel(panel === "fix" ? null : "fix");
  };

  return (
    <div className="pa-chord-tools" data-testid="chord-tools">
      <div className="pa-actions">
        <button type="button" className="btn btn-sm" aria-expanded={panel === "paste"} onClick={() => setPanel(panel === "paste" ? null : "paste")} disabled={!state.loaded}>
          Paste chords
        </button>
        {line && line.chords.length > 0 && (
          <button type="button" className="btn btn-sm" aria-expanded={panel === "fix"} onClick={openFix} data-testid="fix-chord">
            Fix this chord
          </button>
        )}
        <span className="pa-tip-pair">
          <label className="check">
            <input type="checkbox" checked={chordModel} disabled={busy} onChange={(e) => onChordModel(e.target.checked)} data-testid="chord-model" />
            Use the chord model
          </label>
          <InfoTip label="About the chord model">{CHORD_MODEL_NOTE}</InfoTip>
        </span>
      </div>

      {sheet && (
        <fieldset className="pa-source">
          <legend className="visually-hidden">Chords to play from</legend>
          <label className="check">
            <input type="radio" name="pa-chord-source" checked={line?.source !== "sheet"} onChange={() => keep({ ...(edits ?? NO_EDITS), use: "audio" })} />
            Heard in the song
          </label>
          <label className="check">
            <input type="radio" name="pa-chord-source" checked={line?.source === "sheet"} onChange={() => keep({ ...(edits ?? NO_EDITS), use: "sheet" })} data-testid="use-sheet" />
            From your chord sheet
          </label>
        </fieldset>
      )}

      {panel === "paste" && (
        <PasteSheet
          busy={busy}
          onCancel={() => setPanel(null)}
          onLineUp={async (text) => {
            try {
              await saveChordSheet(runDir, text);
            } catch (e) {
              setError(`The sheet was not kept: ${(e as { message?: string })?.message ?? "the file could not be written"}.`);
              return;
            }
            setPanel(null);
            choosing.current = { runDir, before: sheet };
            onStart("chord_sheet");
          }}
        />
      )}
      {panel === "fix" && line && (
        <FixChord
          key={`${fixing?.start}:${transpose}`}
          chord={fixing}
          edited={fixing ? isEdited(edits, fixing) : false}
          flats={keyUsesFlats(line.key, transpose)}
          transpose={transpose}
          onSave={(root, quality) => {
            if (fixing) keep(withEdit(edits, fixing, root, quality, line.key));
            setPanel(null);
          }}
          onRestore={() => {
            if (fixing) keep(withoutEdit(edits, fixing));
            setPanel(null);
          }}
          onCancel={() => setPanel(null)}
        />
      )}
      {error && (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      )}
    </div>
  );
}

/** Which line a newly lined-up sheet leaves playing: the sheet, unless it hardly fits the song. */
export function sheetChoice(fit: number): "sheet" | "audio" {
  return fit >= SHEET_FIT_MIN ? "sheet" : "audio";
}

/** The chord under the playhead, or else the nearest one (between two chords, or past the ends). */
export function chordNear(chords: readonly ChordSegment[], t: number): ChordSegment | null {
  let best: ChordSegment | null = null;
  let gap = Infinity;
  for (const c of chords) {
    if (t >= c.start && t < c.end) return c;
    const d = t < c.start ? c.start - t : t - c.end;
    if (d < gap) {
      best = c;
      gap = d;
    }
  }
  return best;
}

function PasteSheet({ busy, onCancel, onLineUp }: { busy: boolean; onCancel: () => void; onLineUp: (text: string) => void }) {
  const [text, setText] = useState("");
  const id = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) onLineUp(text);
  };
  return (
    <form className="pa-paste" onSubmit={submit} data-testid="paste-sheet">
      <div className="field">
        <span className="pa-tip-pair">
          <label className="label" htmlFor={id}>
            Your chord sheet
          </label>
          <InfoTip label="About pasting chords">{SHEET_NOTE}</InfoTip>
        </span>
        <textarea
          id={id}
          className="input pa-sheet-text"
          rows={8}
          maxLength={MAX_SHEET_CHARS}
          spellCheck={false}
          placeholder={"[Verse]\nG  D  Em  C\n\n[Chorus]\nC  G  D  (x2)"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <div className="pa-actions">
        <button type="submit" className="btn btn-sm" disabled={busy || !text.trim()}>
          Line it up
        </button>
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function FixChord({
  chord,
  edited,
  flats,
  transpose,
  onSave,
  onRestore,
  onCancel,
}: {
  chord: ChordSegment | null;
  edited: boolean;
  flats: boolean;
  transpose: number;
  onSave: (root: number | null, quality: ChordQuality | null) => void;
  onRestore: () => void;
  onCancel: () => void;
}) {
  const names = flats ? FLATS : SHARPS;
  // The picker shows the names the player shows (after a transpose); the file keeps the recording's.
  const [shown, setShown] = useState<number | "N">(chord && chord.root !== null ? mod12(chord.root + transpose) : "N");
  const [quality, setQuality] = useState<ChordQuality>(chord?.quality && chord.quality !== "5" ? chord.quality : "maj");
  if (!chord) return null;
  const save = (e: FormEvent) => {
    e.preventDefault();
    onSave(shown === "N" ? null : mod12(shown - transpose), shown === "N" ? null : quality);
  };
  return (
    <form className="pa-fix" onSubmit={save} data-testid="fix-panel">
      <div className="pa-fields">
        <label className="field">
          <span className="label">Root</span>
          <select className="select" value={String(shown)} onChange={(e) => setShown(e.target.value === "N" ? "N" : Number(e.target.value))} data-testid="fix-root">
            {names.map((n, i) => (
              <option key={n} value={i}>
                {n}
              </option>
            ))}
            <option value="N">No chord</option>
          </select>
        </label>
        <label className="field">
          <span className="label">Chord</span>
          <select className="select" value={quality} disabled={shown === "N"} onChange={(e) => setQuality(e.target.value as ChordQuality)} data-testid="fix-quality">
            {PICKER_QUALITIES.map((q) => (
              <option key={q} value={q}>
                {shown === "N" ? q : names[shown] + CHORD_SUFFIX[q]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="pa-actions">
        <button type="submit" className="btn btn-sm" data-testid="fix-save">
          Use this chord
        </button>
        {edited && (
          <button type="button" className="btn btn-sm" onClick={onRestore}>
            Back to what was found
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
