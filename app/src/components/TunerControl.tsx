// The Tuner (v0.4.2; since v0.5 in the Utilities panel): a box that turns the microphone on, and under it a
// gauge whose needle swings from flat to sharp (TunerGauge.tsx, v0.5.0-beta.3), the nearest note,
// the cents and the frequency. A = 440 Hz, bass and guitar range
// (pitch.ts). Ticking it pauses playback; pressing play turns it off. While it listens, a select
// beside the box picks chromatic or a tuning (proto-tuner, tunings.ts): then a row of the
// tuning's strings lights the nearest one, and the cents and the needle are against that string.

import { useEffect, useRef, useState } from "react";
import { type TunerReading } from "../tuner/pitch";
import { nearestString, readTuning, spell, TUNINGS, tuningById, writeTuning, type StringReading, type Tuning } from "../tuner/tunings";
import { useTuner, type TunerStatus } from "../tuner/useTuner";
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
      {tuning.strings.length > 0 && (
        <span className="tuner-strings" aria-hidden data-testid="tuner-strings">
          {tuning.strings.map((m, i) => (
            <span key={i} className="tuner-string" data-on={string?.index === i || undefined}>
              {spell(m, tuning.flats).name}
            </span>
          ))}
        </span>
      )}
      <span className="visually-hidden" role="status">
        {spokenReading(reading, tuning, string)}
      </span>
    </div>
  );
}

interface ViewProps {
  status: TunerStatus;
  reading: TunerReading | null;
  mac: boolean;
  onToggle: (on: boolean) => void;
  tuning?: Tuning;
  onTuning?: (tuning: Tuning) => void;
  /** The box's words: "Tuner", or "Listen" under a Tuner heading. */
  label?: string;
  /** The Android app: its own words when the microphone is refused, and a way to its settings. */
  android?: boolean;
}

/** The box (and, while it listens, the tuning beside it), the readout, and the error if the microphone would not start. */
export function TunerView({ status, reading, mac, onToggle, tuning = TUNINGS[0], onTuning = () => {}, label = "Tuner", android = false }: ViewProps) {
  const listening = status === "on" || status === "starting";
  const error = tunerError(status, mac, android);
  return (
    <div className="practice-group tuner" data-testid="tuner">
      <span className="tuner-head">
        <label className="check">
          <input type="checkbox" checked={listening} onChange={(e) => onToggle(e.target.checked)} data-testid="tuner-toggle" />
          {label}
        </label>
        {listening && (
          <select className="select select-sm" aria-label="Tuning" value={tuning.id} onChange={(e) => onTuning(tuningById(e.target.value))} data-testid="tuner-tuning">
            {TUNINGS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        )}
      </span>
      {listening && <TunerReadout reading={reading} tuning={tuning} />}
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
  const tuner = useTuner(tuning.minHz);
  const statusRef = useRef(tuner.status);
  statusRef.current = tuner.status;
  const { stop } = tuner;
  // Pressing play hands the room back to the music: the tuner stops and lets the microphone go.
  useEffect(() => {
    if (playing && (statusRef.current === "on" || statusRef.current === "starting")) stop();
  }, [playing, stop]);
  return (
    <TunerView
      status={tuner.status}
      reading={tuner.reading}
      mac={isMac()}
      android={isAndroidApp()}
      label={label}
      tuning={tuning}
      onTuning={(t) => {
        setTuning(t);
        writeTuning(t.id);
      }}
      onToggle={(on) => {
        if (on) {
          onListen();
          tuner.start();
        } else tuner.stop();
      }}
    />
  );
}
