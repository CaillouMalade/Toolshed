// Under the chord line (chords v2): paste a chord sheet and play from it, fix the chord playing
// now by hand, and the optional chord model. Kept apart from PlayAlong.tsx so the panel's layout
// can change around it. What is chosen is kept in the track's folder (chord-sheet.txt,
// chord-edits.json), never written by the engine, so finding the chords again keeps it.

import { useState, type Dispatch, type FormEvent } from "react";
import { CHORD_MODEL_MB, saveChordEdits, saveChordSheet } from "../playalong/api";
import { type ChordLine, isEdited, NO_EDITS, PICKER_QUALITIES, withEdit, withoutEdit } from "../playalong/chordEdits";
import type { PlayAlongAction, PlayAlongState } from "../playalong/state";
import { activeAt, CHORD_SUFFIX, clock, keyUsesFlats } from "../playalong/timeline";
import type { ChordEdits, ChordQuality, ChordSegment, Job } from "../playalong/types";
import type { Playhead } from "../playhead";
import { Notice } from "./Panels";

const SHARPS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLATS = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];
const mod12 = (n: number) => ((n % 12) + 12) % 12;
const MAX_SHEET_CHARS = 200_000;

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

  const keep = (next: ChordEdits) => {
    dispatch({ type: "chord_edits", edits: next });
    setError(null);
    saveChordEdits(runDir, next).catch((e: { message?: string }) => setError(`Not saved: ${e?.message ?? "the file could not be written"}.`));
  };

  const openFix = () => {
    const now = line ? activeAt(line.chords, playhead.get()) : null;
    setFixing(now);
    setPanel(panel === "fix" ? null : "fix");
  };

  return (
    <div className="pa-chord-tools" data-testid="chord-tools">
      <div className="pa-actions">
        <button type="button" className="btn btn-sm" aria-expanded={panel === "paste"} onClick={() => setPanel(panel === "paste" ? null : "paste")} disabled={!state.loaded}>
          Paste chords
        </button>
        {line && (
          <button type="button" className="btn btn-sm" aria-expanded={panel === "fix"} onClick={openFix} data-testid="fix-chord">
            Fix this chord
          </button>
        )}
        <label className="check" title={CHORD_MODEL_NOTE}>
          <input type="checkbox" checked={chordModel} disabled={busy} onChange={(e) => onChordModel(e.target.checked)} data-testid="chord-model" />
          Use the chord model
        </label>
      </div>
      {chordModel && <p className="hint">{CHORD_MODEL_NOTE}</p>}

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
          <span className="hint" data-testid="sheet-fit">{sheetWords(sheet.fit, sheet.shift, sheet.capo)}</span>
        </fieldset>
      )}
      {line && line.edited > 0 && <p className="hint">{line.edited === 1 ? "1 chord fixed by hand." : `${line.edited} chords fixed by hand.`}</p>}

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
            keep({ ...(edits ?? NO_EDITS), use: "sheet" });
            onStart("chord_sheet");
          }}
        />
      )}
      {panel === "fix" && line && (
        <FixChord
          key={fixing ? fixing.start : -1}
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

/** "Your sheet fits the song well (82%)", with the capo or the key change it needed. */
export function sheetWords(fit: number, shift: number, capo: number): string {
  const pct = Math.round(fit * 100);
  const how = fit >= 0.65 ? `Your sheet fits the song well (${pct}%)` : fit >= 0.5 ? `Your sheet fits the song in part (${pct}%)` : `Your sheet hardly fits this song (${pct}%): is it the same song?`;
  const moved = shift === 0 ? "" : `, moved ${shift > 6 ? 12 - shift : shift} ${Math.min(shift, 12 - shift) === 1 ? "semitone" : "semitones"} ${shift > 6 ? "down" : "up"} to match the recording`;
  const withCapo = capo > 0 ? ` (it asks for a capo on fret ${capo})` : "";
  return `${how}${moved}${withCapo}.`;
}

function PasteSheet({ busy, onCancel, onLineUp }: { busy: boolean; onCancel: () => void; onLineUp: (text: string) => void }) {
  const [text, setText] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) onLineUp(text);
  };
  return (
    <form className="pa-paste" onSubmit={submit} data-testid="paste-sheet">
      <label className="field">
        <span className="label">Your chord sheet</span>
        <textarea
          className="input pa-sheet-text"
          rows={8}
          maxLength={MAX_SHEET_CHARS}
          spellCheck={false}
          placeholder={"[Verse]\nG  D  Em  C\n\n[Chorus]\nC  G  D  (x2)"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <p className="hint">
        Chord names are read and lined up with the song; words between them are skipped, a capo line is followed. The sheet stays in this
        track's folder, on this computer.
      </p>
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
  if (!chord) {
    return (
      <div className="pa-fix" data-testid="fix-panel">
        <p className="hint">No chord is playing here. Play or move to the chord to fix, then press Fix this chord.</p>
        <div className="pa-actions">
          <button type="button" className="btn btn-sm" onClick={onCancel}>
            Close
          </button>
        </div>
      </div>
    );
  }
  const save = (e: FormEvent) => {
    e.preventDefault();
    onSave(shown === "N" ? null : mod12(shown - transpose), shown === "N" ? null : quality);
  };
  return (
    <form className="pa-fix" onSubmit={save} data-testid="fix-panel">
      <p className="hint">
        The chord from {clock(chord.start)} to {clock(chord.end)}. Your choice is kept when the chords are found again.
      </p>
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
