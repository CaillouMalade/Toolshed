// The Tuner in the Utilities card (v0.4.2): a box that turns the microphone on, and under it the
// nearest note, a needle from flat to sharp, and the cents. Chromatic, A = 440 Hz, bass and
// guitar range (pitch.ts). Ticking it pauses playback; pressing play turns it off.

import { useEffect, useRef } from "react";
import { type TunerReading } from "../tuner/pitch";
import { useTuner, type TunerStatus } from "../tuner/useTuner";
import { Icon } from "./Icon";
import { Notice } from "./Panels";

/** "+3", "−12", "0": the cents as shown, with a real minus sign. */
export function formatCents(cents: number): string {
  if (cents > 0) return `+${cents}`;
  if (cents < 0) return `−${-cents}`;
  return "0";
}

/** The plain error under the box, or null. */
export function tunerError(status: TunerStatus, mac: boolean): string | null {
  if (status === "denied")
    return mac
      ? "No microphone access. Allow Toolshed in System Settings > Privacy & Security > Microphone."
      : "No microphone access. Allow it in Windows Settings > Privacy & security > Microphone.";
  if (status === "no-mic") return "No microphone found.";
  if (status === "failed") return "The microphone could not start.";
  return null;
}

/** What a screen reader hears: the note and which way it is out, not every cent. */
export function spokenReading(r: TunerReading | null): string {
  if (!r) return "Listening";
  const note = `${r.name.replace("♯", " sharp")}${r.octave}`;
  if (r.inTune) return `${note}, in tune`;
  return `${note}, ${r.cents < 0 ? "flat" : "sharp"}`;
}

export function TunerReadout({ reading }: { reading: TunerReading | null }) {
  const state = reading === null ? "listening" : reading.inTune ? "in-tune" : "out";
  return (
    <div className="tuner-readout" data-state={state} data-held={reading?.held || undefined} data-testid="tuner-readout">
      <span className="tuner-note" aria-hidden>
        {reading ? (
          <>
            {reading.name}
            <span className="tuner-octave">{reading.octave}</span>
          </>
        ) : (
          "–"
        )}
      </span>
      <span className="tuner-cents" aria-hidden>
        {reading && (
          <>
            {reading.inTune && <Icon name="tick" size={20} className="tuner-tick" />}
            <span className="tuner-cents-value">{formatCents(reading.cents)}</span> <span className="soft unit">cents</span>
          </>
        )}
      </span>
      <span className="tuner-meter" aria-hidden>
        <span className="tuner-sign">{"♭"}</span>
        <span className="tuner-scale">
          <span className="tuner-band" />
          {reading && <span className="tuner-needle" style={{ left: `${50 + reading.cents}%` }} />}
        </span>
        <span className="tuner-sign">{"♯"}</span>
      </span>
      <span className="visually-hidden" role="status">
        {spokenReading(reading)}
      </span>
    </div>
  );
}

/** The box, the readout while it listens, and the error if the microphone would not start. */
export function TunerView({ status, reading, mac, onToggle }: { status: TunerStatus; reading: TunerReading | null; mac: boolean; onToggle: (on: boolean) => void }) {
  const listening = status === "on" || status === "starting";
  const error = tunerError(status, mac);
  return (
    <div className="practice-group tuner" data-testid="tuner">
      <label className="check">
        <input type="checkbox" checked={listening} onChange={(e) => onToggle(e.target.checked)} data-testid="tuner-toggle" />
        Tuner
      </label>
      {listening && <TunerReadout reading={reading} />}
      {error && (
        <Notice tone="danger" role="alert" testId="tuner-error">
          {error}
        </Notice>
      )}
    </div>
  );
}

const isMac = () => typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

export function TunerControl({ playing, onListen }: { playing: boolean; onListen: () => void }) {
  const tuner = useTuner();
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
      onToggle={(on) => {
        if (on) {
          onListen();
          tuner.start();
        } else tuner.stop();
      }}
    />
  );
}
