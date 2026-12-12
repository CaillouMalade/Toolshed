// The Tuner (v0.4.2; since v0.5 in the Utilities panel): a box that turns the microphone on, and under it a
// gauge whose needle swings from flat to sharp (TunerGauge.tsx, v0.5.0-beta.3), the nearest note,
// the cents and the frequency. A = 440 Hz, bass and guitar range
// (pitch.ts). Ticking it pauses playback; pressing play turns it off. A select beside the box
// picks chromatic or a tuning (proto-tuner, tunings.ts): then the cents and the needle are against
// the nearest string.
// Under it, reference notes (utilities-v2, 2026-12-11): the tuning's strings, or in chromatic the
// twelve notes of the octave chosen beside the tuning. A click plays the note (reference.ts), a
// second click stops it; while it listens, the nearest string's button is lit.
// Beside the box while it listens, a dot that lights while the microphone hears sound
// (themes-polish, 2026-12-12): the tuner is plainly listening before a note is clear enough to show.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { chromaticOctave, OCTAVES, readOctave, referencePlayer, useReferenceNote, writeOctave } from "../tuner/reference";
import { type TunerReading } from "../tuner/pitch";
import { nearestString, readTuning, spell, TUNINGS, tuningById, writeTuning, type StringReading, type Tuning } from "../tuner/tunings";
import { useTuner, type Signal, type TunerStatus } from "../tuner/useTuner";
import { isAndroidApp, openAndroidAppSettings } from "../mobile/android";
import { Icon } from "./Icon";
import { TunerGauge } from "./TunerGauge";
import { Notice } from "./Panels";

/** "+3", "−12", "0": the cents as shown, with a real minus sign. */
export function formatCents(cents: number): string {
  if (cents > 0) return `+${cents}`;
  if (cents < 0) return `−${-cents}`;
  return "0";
}

/** The plain error under the box, or null. On Android the box asks again when ticked, until the
 *  microphone was refused twice: then only Android's settings for Toolshed can give it. */
export function tunerError(status: TunerStatus, mac: boolean, android = false): string | null {
  if (status === "denied" && android)
    return "No microphone access. Tick Listen to be asked again, or allow the microphone in Android's settings for Toolshed (Permissions).";
  if (status === "denied")
    return mac
      ? "No microphone access. Allow Toolshed in System Settings > Privacy & Security > Microphone."
      : "No microphone access. Allow it in Windows Settings > Privacy & security > Microphone.";
  if (status === "no-mic") return "No microphone found.";
  if (status === "failed") return "The microphone could not start.";
  return null;
}

const spoken = (name: string) => name.replace("♯", " sharp").replace("♭", " flat");

/** What a screen reader hears: the note and which way it is out, not every cent; in a tuning, the string first. */
export function spokenReading(r: TunerReading | null, tuning: Tuning = TUNINGS[0], string: StringReading | null = null): string {
  if (!r) return "Listening";
  const n = spell(r.midi, tuning.flats);
  const note = `${spoken(n.name)}${n.octave}`;
  if (string) {
    const s = spell(string.midi, tuning.flats);
    const head = `${spoken(s.name)}${s.octave} string, ${note}`;
    if (string.inTune) return `${head}, in tune`;
    return `${head}, ${string.cents < 0 ? "flat" : "sharp"}`;
  }
  if (r.inTune) return `${note}, in tune`;
  return `${note}, ${r.cents < 0 ? "flat" : "sharp"}`;
}

/** Under the gauge, where nothing is heard: what to do. */
export const tunerHint = (tuning: Tuning) => (tuning.strings.length > 0 ? "Play a string" : "Play a note");

/** The gauge, then the note (big, with its octave), the cents, the frequency; in a tuning the
 *  string it is tuned to, and the row of the tuning's strings with the nearest one lit. */
export function TunerReadout({ reading, tuning = TUNINGS[0] }: { reading: TunerReading | null; tuning?: Tuning }) {
  const string = reading ? nearestString(tuning, reading) : null;
  // In a tuning: against the nearest string, the needle pinned at the end past 50 cents.
  const cents = string ? string.cents : (reading?.cents ?? 0);
  const inTune = string ? string.inTune : (reading?.inTune ?? false);
  const state = reading === null ? "listening" : inTune ? "in-tune" : "out";
  const side = reading && !inTune ? (cents < 0 ? "flat" : "sharp") : undefined;
  const note = reading ? spell(reading.midi, tuning.flats) : null;
  const target = string ? spell(string.midi, tuning.flats) : null;
  return (
    <div className="tuner-readout" data-state={state} data-side={side} data-held={reading?.held || undefined} data-testid="tuner-readout">
      <TunerGauge cents={reading ? cents : null} />
      <span className="tuner-note" aria-hidden>
        {note ? (
          <>
            {note.name}
            <span className="tuner-octave">{note.octave}</span>
          </>
        ) : (
          "–"
        )}
      </span>
      <span className="tuner-cents" aria-hidden>
        {reading ? (
          <>
            {inTune && <Icon name="tick" size={20} className="tuner-tick" />}
            <span className="tuner-cents-value">{formatCents(cents)}</span> <span className="unit">cents</span>
            {target && (
              <span className="tuner-target" data-testid="tuner-target">
                {target.name}
                {target.octave} string
              </span>
            )}
          </>
        ) : (
          <span className="tuner-hint">{tunerHint(tuning)}</span>
        )}
      </span>
      <span className="tuner-hz" aria-hidden>
        {reading ? `${reading.hz.toFixed(1)} Hz` : "\u00a0"}
      </span>
      <span className="visually-hidden" role="status">
        {spokenReading(reading, tuning, string)}
      </span>
    </div>
  );
}

/** The signal dot: hollow while nothing is heard, lit (and pulsing, unless motion is reduced)
 *  while the microphone hears sound, brighter the louder. Decorative for a screen reader, which
 *  hears the readout's own status line instead ("Listening", then the note): a dot that changes
 *  thirty times a second would only be noise. */
export function SignalDot({ signal }: { signal: Signal }) {
  return <span className="tuner-signal" data-level={signal} aria-hidden="true" title={signal > 0 ? "Hearing sound" : "Listening: no sound yet"} data-testid="tuner-signal" />;
}

/** "Play E2", "Play F sharp3": a reference button's name. */
export const playLabel = (midi: number, flats: boolean) => {
  const n = spell(midi, flats);
  return `Play ${spoken(n.name)}${n.octave}`;
};

interface ReferenceProps {
  tuning: Tuning;
  octave: number;
  /** The note sounding, or null. */
  playing: number | null;
  /** While it listens in a tuning: the nearest string, lit, and whether it is in tune. */
  lit: StringReading | null;
  onPlay: (midi: number) => void;
}

/** The reference notes: a tuning's strings (name and octave), or chromatic's twelve (names only;
 *  the octave is the select's). The one sounding is pressed. */
export function ReferenceNotes({ tuning, octave, playing, lit, onPlay }: ReferenceProps) {
  const strings = tuning.strings.length > 0;
  const notes = strings ? tuning.strings : chromaticOctave(octave);
  return (
    <div
      className="tuner-ref"
      role="group"
      aria-label="Reference notes"
      data-kind={strings ? "strings" : "chromatic"}
      data-count={notes.length}
      data-testid="tuner-strings"
      style={{ "--ref-columns": strings ? notes.length : 6 } as CSSProperties}
    >
      {notes.map((m, i) => {
        const n = spell(m, tuning.flats);
        const on = strings && lit?.index === i;
        return (
          <button
            key={i}
            type="button"
            className="btn btn-sm tuner-string"
            aria-label={playLabel(m, tuning.flats)}
            aria-pressed={playing === m}
            data-on={on || undefined}
            data-in-tune={(on && lit?.inTune) || undefined}
            data-midi={m}
            onClick={() => onPlay(m)}
          >
            {n.name}
            {strings && <span className="tuner-octave">{n.octave}</span>}
          </button>
        );
      })}
    </div>
  );
}

interface ViewProps {
  status: TunerStatus;
  reading: TunerReading | null;
  /** How much the microphone hears, for the signal dot (0 when nothing). */
  signal?: Signal;
  mac: boolean;
  onToggle: (on: boolean) => void;
  tuning?: Tuning;
  onTuning?: (tuning: Tuning) => void;
  /** The box's words: "Tuner", or "Listen" under a Tuner heading. */
  label?: string;
  /** The Android app: its own words when the microphone is refused, and a way to its settings. */
  android?: boolean;
  /** Chromatic's reference octave, and its select. */
  octave?: number;
  onOctave?: (octave: number) => void;
  /** The reference note sounding, and a click on one. */
  refPlaying?: number | null;
  onReference?: (midi: number) => void;
}

/** The box and the tuning beside it (and chromatic's octave), the readout while it listens, the
 *  reference notes, and the error if the microphone would not start. */
export function TunerView({
  status,
  reading,
  signal = 0,
  mac,
  onToggle,
  tuning = TUNINGS[0],
  onTuning = () => {},
  label = "Tuner",
  android = false,
  octave = 4,
  onOctave = () => {},
  refPlaying = null,
  onReference = () => {},
}: ViewProps) {
  const listening = status === "on" || status === "starting";
  const error = tunerError(status, mac, android);
  const lit = listening && reading ? nearestString(tuning, reading) : null;
  return (
    <div className="practice-group tuner" data-testid="tuner">
      <span className="tuner-head">
        <label className="check">
          <input type="checkbox" checked={listening} onChange={(e) => onToggle(e.target.checked)} data-testid="tuner-toggle" />
          {label}
        </label>
        {listening && <SignalDot signal={status === "on" ? signal : 0} />}
        <select className="select select-sm" aria-label="Tuning" value={tuning.id} onChange={(e) => onTuning(tuningById(e.target.value))} data-testid="tuner-tuning">
          {TUNINGS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
        {tuning.strings.length === 0 && (
          <select className="select select-sm" aria-label="Octave" value={octave} onChange={(e) => onOctave(Number(e.target.value))} data-testid="tuner-octave">
            {OCTAVES.map((o) => (
              <option key={o} value={o}>
                Octave {o}
              </option>
            ))}
          </select>
        )}
      </span>
      {listening && <TunerReadout reading={reading} tuning={tuning} />}
      <ReferenceNotes tuning={tuning} octave={octave} playing={refPlaying} lit={lit} onPlay={onReference} />
      {error && (
        <Notice tone="danger" role="alert" testId="tuner-error">
          {error}
        </Notice>
      )}
      {status === "denied" && android && (
        <button type="button" className="btn btn-sm tuner-settings" onClick={openAndroidAppSettings} data-testid="tuner-app-settings">
          <Icon name="settings" size={18} />
          Open Android settings
        </button>
      )}
    </div>
  );
}

const isMac = () => typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

export function TunerControl({ playing, onListen, label }: { playing: boolean; onListen: () => void; label?: string }) {
  const [tuning, setTuning] = useState(readTuning);
  const [octave, setOctave] = useState(readOctave);
  const player = referencePlayer();
  const refPlaying = useReferenceNote(player);
  // The microphone hears the reference tone: the tuner ignores it while it sounds.
  const tuner = useTuner(tuning.minHz, () => player.sounding());
  const statusRef = useRef(tuner.status);
  statusRef.current = tuner.status;
  const { stop } = tuner;
  // Pressing play hands the room back to the music: the tuner stops and lets the microphone go,
  // and a reference note stops.
  useEffect(() => {
    if (!playing) return;
    if (statusRef.current === "on" || statusRef.current === "starting") stop();
    player.stop();
  }, [playing, stop, player]);
  // The panel closing stops the note sounding.
  useEffect(() => () => player.stop(), [player]);
  return (
    <TunerView
      status={tuner.status}
      reading={tuner.reading}
      signal={tuner.signal}
      mac={isMac()}
      android={isAndroidApp()}
      label={label}
      tuning={tuning}
      onTuning={(t) => {
        setTuning(t);
        writeTuning(t.id);
      }}
      octave={octave}
      onOctave={(o) => {
        setOctave(o);
        writeOctave(o);
      }}
      refPlaying={refPlaying}
      onReference={(midi) => player.toggle(midi)}
      onToggle={(on) => {
        if (on) {
          onListen();
          tuner.start();
        } else tuner.stop();
      }}
    />
  );
}
