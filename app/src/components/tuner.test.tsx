import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { analysisSizes, HOP_SECONDS, midiToHz, type TunerReading } from "../tuner/pitch";
import { pluck } from "../tuner/tones";
import { MIC_CONSTRAINTS, micFailure, openTuner, type TunerEnv, type TunerStatus } from "../tuner/useTuner";
import { formatCents, spokenReading, tunerError, TunerView } from "./TunerControl";

const reading = (over: Partial<TunerReading> = {}): TunerReading => ({ midi: 40, name: "E", octave: 2, cents: -12, inTune: false, held: false, ...over });
const view = (status: TunerStatus, r: TunerReading | null = null, mac = true) => renderToStaticMarkup(<TunerView status={status} reading={r} mac={mac} onToggle={() => {}} />);
/** The text a sighted user reads (tags and the screen-reader-only text removed). */
const visibleText = (html: string) =>
  html
    .replace(/<span class="visually-hidden"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("the Tuner box and readout", () => {
  it("is one box, Tuner, and nothing else while off (no caption under it)", () => {
    const html = view("off");
    expect(html).toContain('<input type="checkbox" data-testid="tuner-toggle"/>Tuner</label>');
    expect(visibleText(html)).toBe("Tuner");
  });

  it("listens with a dash until it hears a note, and no needle", () => {
    const html = view("on");
    expect(html).toContain('checked=""');
    expect(html).toContain('data-state="listening"');
    expect(html).not.toContain("tuner-needle");
    expect(visibleText(html)).toBe("Tuner – ♭ ♯");
    expect(view("starting")).toContain('data-state="listening"');
  });

  it("shows the note with its octave, the needle where the cents put it, and the cents", () => {
    const html = view("on", reading({ cents: -12 }));
    expect(html).toContain('data-state="out"');
    expect(html).toContain('<span class="tuner-note" aria-hidden="true">E<span class="tuner-octave">2</span></span>');
    expect(html).toContain('style="left:38%"');
    expect(html).toContain('<span class="tuner-cents-value">−12</span>');
    expect(visibleText(html)).toBe("Tuner E 2 −12 cents ♭ ♯");
    expect(html).not.toContain("tuner-tick");
    expect(view("on", reading({ cents: 50 }))).toContain('style="left:100%"');
  });

  it("makes in tune plain to see: a tick and the in-tune colours", () => {
    const html = view("on", reading({ cents: 2, inTune: true }));
    expect(html).toContain('data-state="in-tune"');
    expect(html).toContain("tuner-tick");
    expect(html).toContain('<span class="tuner-cents-value">+2</span>');
  });

  it("dims the last note while it is held after the string stops", () => {
    expect(view("on", reading({ held: true }))).toContain('data-held="true"');
    expect(view("on", reading())).not.toContain("data-held");
  });

  it("says why when the microphone does not start, with the box unticked", () => {
    let html = view("denied");
    expect(html).not.toContain('checked=""');
    expect(html).toContain('role="alert"');
    expect(html).toContain("No microphone access. Allow Toolshed in System Settings &gt; Privacy &amp; Security &gt; Microphone.");
    expect(html).not.toContain("tuner-readout");
    html = view("denied", null, false);
    expect(html).toContain("Windows Settings &gt; Privacy &amp; security &gt; Microphone");
    expect(view("no-mic")).toContain("No microphone found.");
    expect(view("failed")).toContain("The microphone could not start.");
  });

  it("words: cents with a real minus, errors, and what a screen reader hears", () => {
    expect([formatCents(3), formatCents(-12), formatCents(0)]).toEqual(["+3", "−12", "0"]);
    expect(tunerError("on", true)).toBeNull();
    expect(tunerError("off", false)).toBeNull();
    expect(spokenReading(null)).toBe("Listening");
    expect(spokenReading(reading({ name: "C♯", octave: 3, cents: 8 }))).toBe("C sharp3, sharp");
    expect(spokenReading(reading({ cents: -20 }))).toBe("E2, flat");
    expect(spokenReading(reading({ cents: 1, inTune: true }))).toBe("E2, in tune");
  });
});

describe("the microphone", () => {
  it("maps getUserMedia's errors to plain states", () => {
    expect(micFailure({ name: "NotAllowedError" })).toBe("denied");
    expect(micFailure(new DOMExceptionLike("SecurityError"))).toBe("denied");
    expect(micFailure({ name: "NotFoundError" })).toBe("no-mic");
    expect(micFailure({ name: "NotReadableError" })).toBe("failed");
    expect(micFailure("boom")).toBe("failed");
  });

  it("asks for the raw microphone: no echo cancelling, noise suppression or gain riding", () => {
    expect(MIC_CONSTRAINTS).toEqual({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
  });

  it("reads the microphone, then lets it go on close: tracks stopped, context closed, timer stopped", async () => {
    const mic = fakeMic(pluck(midiToHz(45 + 0.1), 48000, 2, { inharmonicity: 8e-5 }));
    const statuses: TunerStatus[] = [];
    const readings: (TunerReading | null)[] = [];
    const s = openTuner(mic.env, (x) => statuses.push(x), (r) => readings.push(r));
    expect(statuses).toEqual(["starting"]);
    await mic.answered();
    expect(statuses).toEqual(["starting", "on"]);
    expect(mic.requested).toEqual([MIC_CONSTRAINTS]);
    expect(mic.connectedToSpeakersOnlyThroughSilence()).toBe(true);
    for (let i = 0; i < 20; i++) mic.tick();
    const last = readings[readings.length - 1]!;
    expect(last).toMatchObject({ name: "A", octave: 2, cents: 10, held: false });
    s.close();
    expect(mic.track.stop).toHaveBeenCalled();
    expect(mic.ctx.close).toHaveBeenCalled();
    expect(mic.timerStopped).toBe(true);
    const n = readings.length;
    mic.tick();
    expect(readings.length).toBe(n);
  });

  it("says denied when the microphone is refused, and keeps nothing open", async () => {
    const mic = fakeMic(new Float32Array(48000), { refuse: "NotAllowedError" });
    const statuses: TunerStatus[] = [];
    openTuner(mic.env, (x) => statuses.push(x), () => {});
    await mic.answered();
    expect(statuses).toEqual(["starting", "denied"]);
    expect(mic.ctx.close).toHaveBeenCalled();
    expect(mic.timerStarted).toBe(false);
  });

  it("stops a microphone that answers after the box was unticked", async () => {
    const mic = fakeMic(new Float32Array(48000));
    const statuses: TunerStatus[] = [];
    const s = openTuner(mic.env, (x) => statuses.push(x), () => {});
    s.close();
    await mic.answered();
    expect(statuses).toEqual(["starting"]);
    expect(mic.track.stop).toHaveBeenCalled();
    expect(mic.timerStarted).toBe(false);
  });

  it("fails plainly without a microphone API, and when the microphone goes away", async () => {
    const statuses: TunerStatus[] = [];
    openTuner({ ...fakeMic(new Float32Array(1)).env, getUserMedia: null }, (x) => statuses.push(x), () => {});
    expect(statuses).toEqual(["starting", "failed"]);
    const mic = fakeMic(new Float32Array(48000));
    const later: TunerStatus[] = [];
    openTuner(mic.env, (x) => later.push(x), () => {});
    await mic.answered();
    mic.unplug();
    expect(later).toEqual(["starting", "on", "failed"]);
    expect(mic.track.stop).toHaveBeenCalled();
  });
});

class DOMExceptionLike extends Error {
  constructor(name: string) {
    super(name);
    this.name = name;
  }
}

/** A microphone playing `signal` at 48 kHz, an audio context and a timer the test drives. */
function fakeMic(signal: Float32Array, options: { refuse?: string } = {}) {
  const sampleRate = 48000;
  const { buffer } = analysisSizes(sampleRate);
  const hop = Math.round(HOP_SECONDS * sampleRate);
  let position = buffer;
  const endedListeners: (() => void)[] = [];
  const track = { stop: vi.fn(), addEventListener: (type: string, fn: () => void) => type === "ended" && endedListeners.push(fn) };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  const edges: [string, string][] = [];
  const node = (name: string) => ({ connect: (to: { name: string }) => edges.push([name, to.name]), name });
  const analyser = {
    ...node("analyser"),
    fftSize: 2048,
    getFloatTimeDomainData(out: Float32Array) {
      out.fill(0);
      const start = position - out.length;
      for (let i = 0; i < out.length; i++) {
        const j = start + i - buffer;
        out[i] = j >= 0 && j < signal.length ? signal[j] : 0;
      }
    },
  };
  const gain = { ...node("silent"), gain: { value: 1 } };
  const ctx = {
    sampleRate,
    destination: { name: "speakers" },
    createMediaStreamSource: () => node("mic"),
    createAnalyser: () => analyser,
    createGain: () => gain,
    resume: () => Promise.resolve(),
    close: vi.fn(() => Promise.resolve()),
  };
  let tickFn: (() => void) | null = null;
  const state = { timerStarted: false, timerStopped: false };
  let answer!: Promise<unknown>;
  const requested: MediaStreamConstraints[] = [];
  const env: TunerEnv = {
    getUserMedia: (c) => {
      requested.push(c);
      answer = options.refuse ? Promise.reject({ name: options.refuse }) : Promise.resolve(stream);
      return answer as Promise<MediaStream>;
    },
    createContext: () => ctx as unknown as AudioContext,
    every: (fn) => {
      tickFn = fn;
      state.timerStarted = true;
      return () => {
        state.timerStopped = true;
        tickFn = null;
      };
    },
    now: () => (position - buffer) / sampleRate,
  };
  return {
    env,
    track,
    ctx,
    requested,
    get timerStarted() {
      return state.timerStarted;
    },
    get timerStopped() {
      return state.timerStopped;
    },
    answered: async () => {
      await answer.catch(() => {});
      await Promise.resolve();
    },
    tick() {
      position += hop;
      tickFn?.();
    },
    unplug() {
      endedListeners.forEach((fn) => fn());
    },
    connectedToSpeakersOnlyThroughSilence: () =>
      gain.gain.value === 0 && JSON.stringify(edges) === JSON.stringify([["mic", "analyser"], ["analyser", "silent"], ["silent", "speakers"]]),
  };
}
