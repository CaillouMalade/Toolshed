import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { analysisSizes, HOP_SECONDS, midiToHz, type TunerReading } from "../tuner/pitch";
import { hum, mix, pluck } from "../tuner/tones";
import { tuningById } from "../tuner/tunings";
import { MIC_CONSTRAINTS, micFailure, openTuner, SIGNAL_HOLD_S, SIGNAL_LEVELS, SignalMeter, signalOf, type Signal, type TunerEnv, type TunerStatus } from "../tuner/useTuner";
import { formatCents, ReferenceNotes, SignalDot, spokenReading, tunerError, TunerView } from "./TunerControl";
import { easeStep, NEEDLE_TAU, needleAngle, SWING_DEG } from "./TunerGauge";

const reading = (over: Partial<TunerReading> = {}): TunerReading => ({ midi: 40, name: "E", octave: 2, cents: -12, inTune: false, held: false, hz: 81.83, ...over });
const view = (status: TunerStatus, r: TunerReading | null = null, mac = true, tuning = "chromatic") =>
  renderToStaticMarkup(<TunerView status={status} reading={r} mac={mac} onToggle={() => {}} tuning={tuningById(tuning)} />);
/** The text a sighted user reads (tags, the screen-reader-only text, a select's other options and
 *  the gauge's scale removed). */
const visibleText = (html: string) =>
  html
    .replace(/<svg[\s\S]*?<\/svg>/g, " ")
    .replace(/<span class="visually-hidden"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<option(?![^>]*selected)[^>]*>[^<]*<\/option>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

describe("the Tuner box and readout", () => {
  it("while off: the box, the tuning and its octave, and the reference notes; no caption under it", () => {
    const html = view("off");
    expect(html).toContain('<input type="checkbox" data-testid="tuner-toggle"/>Tuner</label>');
    expect(visibleText(html)).toBe("Tuner Chromatic Octave 4 C C♯ D D♯ E F F♯ G G♯ A A♯ B");
    expect(html).not.toContain("tuner-readout");
  });

  it("listens with a dash and a hint until it hears a note, the needle resting at the centre", () => {
    const html = view("on");
    expect(html).toContain('checked=""');
    expect(html).toContain('data-state="listening"');
    expect(html).toContain('<svg class="tuner-gauge"');
    expect(html).not.toContain("data-needle");
    expect(html).toContain('transform="rotate(0.00 150 142)"');
    expect(html).not.toContain("data-side");
    expect(visibleText(html)).toBe("Tuner Chromatic Octave 4 – Play a note C C♯ D D♯ E F F♯ G G♯ A A♯ B");
    expect(view("starting")).toContain('data-state="listening"');
  });

  it("shows the note with its octave, the needle where the cents put it, the cents and the Hz", () => {
    const html = view("on", reading({ cents: -12 }));
    expect(html).toContain('data-state="out"');
    expect(html).toContain('data-side="flat"');
    expect(html).toContain('<span class="tuner-note" aria-hidden="true">E<span class="tuner-octave">2</span></span>');
    expect(html).toContain('data-needle="-12"');
    expect(html).toContain('transform="rotate(-13.92 150 142)"');
    expect(html).toContain('<span class="tuner-cents-value">−12</span>');
    expect(html).toContain('<span class="tuner-hz" aria-hidden="true">81.8 Hz</span>');
    expect(visibleText(html)).toBe("Tuner Chromatic Octave 4 E 2 −12 cents 81.8 Hz C C♯ D D♯ E F F♯ G G♯ A A♯ B");
    expect(html).not.toContain("tuner-tick");
    const sharp = view("on", reading({ cents: 50 }));
    expect(sharp).toContain('data-needle="50"');
    expect(sharp).toContain('data-side="sharp"');
  });

  it("draws the gauge: a scale from −50 to +50 cents with a tick every 5, a centre mark, the in-tune zone, flat and sharp", () => {
    const html = view("on", reading());
    expect(html.match(/class="tg-tick /g)).toHaveLength(21);
    expect(html.match(/tg-tick tg-major/g)).toHaveLength(4);
    expect(html).toContain("tg-tick tg-centre");
    expect(html).toContain('class="tg-mark"');
    expect(html).toContain('class="tg-zone"');
    expect([...html.matchAll(/<text class="tg-label"[^>]*>([^<]*)<\/text>/g)].map((m) => m[1])).toEqual(["−50", "−25", "+25", "+50"]);
    expect(html).toContain('<text class="tg-sign tg-flat" x="30" y="128">♭</text>');
    expect(html).toContain('<text class="tg-sign tg-sharp" x="270" y="128">♯</text>');
    expect(html).toMatch(/<svg class="tuner-gauge"[^>]*aria-hidden="true"/);
  });

  it("swings the needle in proportion, pinned at ±50 cents, and eases it there", () => {
    expect([needleAngle(0), needleAngle(25), needleAngle(-50), needleAngle(-200), needleAngle(80)]).toEqual([0, SWING_DEG / 2, -SWING_DEG, -SWING_DEG, SWING_DEG]);
    // One 60 Hz frame covers part of the way, never past it; in a few frames it is nearly there.
    let a = 0;
    const path: number[] = [];
    for (let i = 0; i < 60; i++) path.push((a = easeStep(a, 30, 1 / 60, NEEDLE_TAU.reading)));
    expect(path[0]).toBeGreaterThan(0);
    expect(path[0]).toBeLessThan(10);
    expect(path.every((x, i) => x <= 30 && (i === 0 || x >= path[i - 1]))).toBe(true);
    expect(path[17]).toBeGreaterThan(28); // ~0.3 s
    expect(path.at(-1)).toBe(30); // landed within a second
    // Back to the centre is slower; a long frame (a tab in the background) counts as 0.1 s.
    expect(easeStep(30, 0, 1 / 60, NEEDLE_TAU.rest)).toBeGreaterThan(easeStep(30, 0, 1 / 60, NEEDLE_TAU.reading));
    expect(easeStep(30, 0, 5, NEEDLE_TAU.reading)).toBe(easeStep(30, 0, 0.1, NEEDLE_TAU.reading));
    expect(easeStep(10, 10.03, 0.01, NEEDLE_TAU.reading)).toBe(10.03);
  });

  it("makes in tune plain to see: a tick and the in-tune colours, neither side lit", () => {
    const html = view("on", reading({ cents: 2, inTune: true }));
    expect(html).toContain('data-state="in-tune"');
    expect(html).not.toContain("data-side");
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

  it("on Android, a refused microphone offers Android's settings for Toolshed; the box can be ticked again", () => {
    const html = renderToStaticMarkup(<TunerView status="denied" reading={null} mac={false} android onToggle={() => {}} />);
    expect(html).toContain("Tick Listen to be asked again");
    expect(html).toMatch(/<button type="button" class="btn btn-sm tuner-settings" data-testid="tuner-app-settings">.*Open Android settings<\/button>/);
    expect(html).toMatch(/<input type="checkbox" data-testid="tuner-toggle"\/>/);
    // Not on the desktop, and not before anything was refused.
    expect(view("denied", null, false)).not.toContain("tuner-app-settings");
    expect(renderToStaticMarkup(<TunerView status="off" reading={null} mac={false} android onToggle={() => {}} />)).not.toContain("tuner-app-settings");
  });

  it("words: cents with a real minus, errors, and what a screen reader hears", () => {
    expect([formatCents(3), formatCents(-12), formatCents(0)]).toEqual(["+3", "−12", "0"]);
    expect(tunerError("on", true)).toBeNull();
    expect(tunerError("off", false)).toBeNull();
    expect(tunerError("off", false, true)).toBeNull();
    expect(tunerError("denied", false, true)).toBe(
      "No microphone access. Tick Listen to be asked again, or allow the microphone in Android's settings for Toolshed (Permissions).",
    );
    expect(tunerError("no-mic", false, true)).toBe("No microphone found.");
    expect(spokenReading(null)).toBe("Listening");
    expect(spokenReading(reading({ midi: 49, name: "C♯", octave: 3, cents: 8 }))).toBe("C sharp3, sharp");
    expect(spokenReading(reading({ cents: -20 }))).toBe("E2, flat");
    expect(spokenReading(reading({ cents: 1, inTune: true }))).toBe("E2, in tune");
  });
});

/** The reference buttons' names, and the strings lit. */
const names = (html: string) => [...html.matchAll(/class="btn btn-sm tuner-string" aria-label="([^"]+)"/g)].map((m) => m[1]);
const lit = (html: string) => [...html.matchAll(/aria-label="Play ([^"]+)" aria-pressed="\w+" data-on="true"/g)].map((m) => m[1]);

describe("reference notes (utilities-v2)", () => {
  const refs = (tuning: string, octave = 4, playing: number | null = null) =>
    renderToStaticMarkup(<TunerView status="off" reading={null} mac onToggle={() => {}} tuning={tuningById(tuning)} octave={octave} refPlaying={playing} />);

  it("in chromatic, the twelve notes of the octave chosen, named for a screen reader with their octave, in a group", () => {
    const html = refs("chromatic");
    expect(html).toContain('<div class="tuner-ref" role="group" aria-label="Reference notes" data-kind="chromatic"');
    expect(names(html)).toEqual(["Play C4", "Play C sharp4", "Play D4", "Play D sharp4", "Play E4", "Play F4", "Play F sharp4", "Play G4", "Play G sharp4", "Play A4", "Play A sharp4", "Play B4"]);
    expect([...html.matchAll(/data-midi="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71]);
    expect(html).toMatch(/<select class="select select-sm" aria-label="Octave" data-testid="tuner-octave">.*<option value="4" selected="">Octave 4<\/option>/);
    expect(names(refs("chromatic", 2))[4]).toBe("Play E2");
  });

  it("in a tuning, its strings, lowest first, with their octaves", () => {
    expect(names(refs("guitar"))).toEqual(["Play E2", "Play A2", "Play D3", "Play G3", "Play B3", "Play E4"]);
    expect(names(refs("dadgad"))).toEqual(["Play D2", "Play A2", "Play D3", "Play G3", "Play A3", "Play D4"]);
    expect(names(refs("open-d"))).toEqual(["Play D2", "Play A2", "Play D3", "Play F sharp3", "Play A3", "Play D4"]);
    expect(names(refs("open-c"))).toEqual(["Play C2", "Play G2", "Play C3", "Play G3", "Play C4", "Play E4"]);
    expect(refs("guitar")).toContain('data-kind="strings"');
  });

  it("presses the one sounding, and only it; the same note in another octave is not it", () => {
    const html = refs("guitar", 4, 45);
    expect([...html.matchAll(/aria-label="([^"]+)" aria-pressed="true"/g)].map((m) => m[1])).toEqual(["Play A2"]);
    expect(refs("chromatic", 4, 57)).not.toContain('aria-pressed="true"'); // A3 sounding, octave 4 shown
    expect(refs("chromatic", 3, 57)).toMatch(/aria-label="Play A3" aria-pressed="true"/);
  });

  it("plays and changes the octave through its callbacks", () => {
    const played: number[] = [];
    const octaves: number[] = [];
    const tree = TunerView({ status: "off", reading: null, mac: true, onToggle: () => {}, tuning: tuningById("chromatic"), octave: 4, onReference: (m) => played.push(m), onOctave: (o) => octaves.push(o) });
    // Find the octave select and the reference group in the element tree.
    const flat: { type: unknown; props: Record<string, unknown> }[] = [];
    const walk = (n: unknown) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) return n.forEach(walk);
      const el = n as { type: unknown; props: Record<string, unknown> };
      flat.push(el);
      walk(el.props?.children);
    };
    walk(tree);
    const octave = flat.find((e) => e.props?.["data-testid"] === "tuner-octave")!;
    (octave.props.onChange as (e: { target: { value: string } }) => void)({ target: { value: "2" } });
    expect(octaves).toEqual([2]);
    const group = flat.find((e) => e.type === ReferenceNotes)!;
    (group.props.onPlay as (m: number) => void)(69);
    expect(played).toEqual([69]);
  });
});

describe("tunings in the readout (proto-tuner)", () => {
  it("shows the tuning beside the box, as one select with no label text, and its strings as notes to play; no octave", () => {
    expect(visibleText(view("off", null, true, "guitar"))).toBe("Tuner Guitar E 2 A 2 D 3 G 3 B 3 E 4");
    const html = view("on", null, true, "guitar");
    expect(html).toContain('aria-label="Tuning"');
    expect(html).not.toContain('aria-label="Octave"');
    expect(html).toMatch(/<option value="guitar" selected="">Guitar<\/option>/);
    expect(visibleText(html)).toBe("Tuner Guitar – Play a string E 2 A 2 D 3 G 3 B 3 E 4");
  });

  it("offers every tuning, the open ones and DADGAD among them", () => {
    const labels = [...view("off").matchAll(/<option value="([\w-]+)"[^>]*>([^<]*)<\/option>/g)].filter((m) => !/^\d$/.test(m[1])).map((m) => m[2]);
    expect(labels).toEqual(["Chromatic", "Guitar", "Drop D", "Half-step down", "DADGAD", "Open D", "Open E", "Open G", "Open C", "Bass"]);
    expect(visibleText(view("off", null, true, "open-g"))).toBe("Tuner Open G D 2 G 2 D 3 G 3 B 3 D 4");
    expect(visibleText(view("off", null, true, "open-e"))).toBe("Tuner Open E E 2 B 2 E 3 G♯ 3 B 3 E 4");
  });

  it("in chromatic: no string lit and no target string", () => {
    const html = view("on", reading({ midi: 38, name: "D", cents: 4, inTune: true }));
    expect(html).not.toContain("data-on");
    expect(html).not.toContain("tuner-target");
    expect(visibleText(html)).toContain("D 2 +4 cents");
  });

  it("lights the nearest string and gives the cents against it, the needle pinned past 50", () => {
    const html = view("on", reading({ midi: 38, name: "D", octave: 2, cents: 0, inTune: true }), true, "guitar");
    expect(html).toContain('data-state="out"');
    expect(visibleText(html)).toContain("D 2 −200 cents E2 string");
    expect(html).toContain('data-needle="-50"');
    expect(html).toContain('<span class="tuner-target" data-testid="tuner-target">E2 string</span>');
    expect(lit(html)).toEqual(["E2"]);
    expect(html).not.toContain("data-in-tune");
    expect(html).toContain("E2 string, D2, flat");
  });

  it("goes green on the string itself, in tune", () => {
    const html = view("on", reading({ midi: 38, name: "D", octave: 2, cents: -3, inTune: true }), true, "drop-d");
    expect(html).toContain('data-state="in-tune"');
    expect(visibleText(html)).toContain("D 2 −3 cents D2 string");
    expect(html).toContain("D2 string, D2, in tune");
    expect(html).toMatch(/aria-label="Play D2" aria-pressed="false" data-on="true" data-in-tune="true"/);
  });

  it("spells half-step down with flats, and lights the bass's strings", () => {
    const html = view("on", reading({ midi: 63, name: "D♯", octave: 4, cents: 1, inTune: true }), true, "half-down");
    expect(visibleText(html)).toContain("E♭ 4 +1 cents");
    expect(visibleText(html)).toContain("E♭ 2 A♭ 2 D♭ 3 G♭ 3 B♭ 3 E♭ 4");
    expect(html).toContain('aria-label="Play E flat2"');
    expect(html).toContain("E flat4 string, E flat4, in tune");
    const bass = view("on", reading({ midi: 33, name: "A", octave: 1, cents: 12, inTune: false }), true, "bass");
    expect(lit(bass)).toEqual(["A1"]);
    expect(names(bass)).toEqual(["Play E1", "Play A1", "Play D2", "Play G2"]);
    expect(spokenReading(reading({ midi: 33, cents: 12 }), tuningById("bass"), { index: 1, midi: 33, cents: 12, inTune: false })).toBe("A1 string, A1, sharp");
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

  it("puts notches on the hum in front of the analyser once it hears hum alone, then reads the note through them", () => {
    const sr = 48000;
    const x = new Float32Array(sr * 3);
    x.set(pluck(midiToHz(28 - 0.15), sr, 2, { inharmonicity: 3e-4 }), sr);
    const h = hum(50, sr, 3, 0.02);
    const mic = fakeMic(mix(x, h));
    const readings: (TunerReading | null)[] = [];
    openTuner(mic.env, () => {}, (r) => readings.push(r));
    return mic.answered().then(() => {
      for (let i = 0; i < 25; i++) mic.tick(); // under a second of hum alone
      expect(readings.every((r) => r === null)).toBe(true); // the hum is not shown
      expect(mic.edges()).toEqual([
        ["mic", "notch 50"],
        ["notch 50", "notch 100"],
        ["notch 100", "notch 150"],
        ["notch 150", "notch 200"],
        ["notch 200", "analyser"],
        ["analyser", "silent"],
        ["silent", "speakers"],
      ]);
      expect(mic.filters.every((f) => f.type === "notch" && f.Q.value === 30)).toBe(true);
    });
  });

  it("ignores what it hears while the reference tone sounds (utilities-v2): nothing shown, then reads the string afresh", async () => {
    const mic = fakeMic(pluck(midiToHz(45 + 0.1), 48000, 3, { inharmonicity: 8e-5 }));
    const readings: (TunerReading | null)[] = [];
    let muted = false;
    openTuner(mic.env, () => {}, (r) => readings.push(r), undefined, () => muted);
    await mic.answered();
    for (let i = 0; i < 15; i++) mic.tick();
    expect(readings.at(-1)?.midi).toBe(45);
    muted = true;
    const before = readings.length;
    for (let i = 0; i < 10; i++) mic.tick();
    // The same sound is there, but every block while muted is ignored.
    expect(readings.slice(before)).toEqual(Array(10).fill(null));
    expect(mic.filters).toHaveLength(0); // nor taken for hum
    muted = false;
    for (let i = 0; i < 10; i++) mic.tick();
    expect(readings.at(-1)?.midi).toBe(45); // shown again once two blocks agree
    expect(readings.at(-1)?.held).toBe(false);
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
    expect(last.hz).toBeCloseTo(midiToHz(45.1), 0);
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
describe("the signal dot (themes-polish)", () => {
  it("steps with the level: nothing under the tracker's floor, then faint, sound and loud", () => {
    expect(signalOf(0)).toBe(0);
    expect(signalOf(Number.NaN)).toBe(0);
    expect(signalOf(SIGNAL_LEVELS[0] * 0.9)).toBe(0);
    expect(signalOf(0.002)).toBe(1); // the level the tracker reads a note at is already lit
    expect(signalOf(0.02)).toBe(2);
    expect(signalOf(0.3)).toBe(3);
    expect(SIGNAL_LEVELS[0]).toBeLessThan(0.002);
  });

  it("lights at once and dims one step at a time, each held, so a ringing string does not flicker", () => {
    const m = new SignalMeter();
    expect(m.push(0.3, 0)).toBe(3);
    expect(m.push(0, 0.05)).toBe(3); // a gap between two blocks
    expect(m.push(0, SIGNAL_HOLD_S)).toBe(2);
    expect(m.push(0, SIGNAL_HOLD_S + 0.05)).toBe(2);
    expect(m.push(0, 2 * SIGNAL_HOLD_S)).toBe(1);
    expect(m.push(0.02, 2 * SIGNAL_HOLD_S + 0.01)).toBe(2); // back up at once
    expect(m.reset()).toBe(0);
    expect(m.push(0, 10)).toBe(0);
  });

  it("is lit by sound before any note shows, dark again in silence, while the reference tone sounds and on close", async () => {
    const sr = 48000;
    const silence = new Float32Array(sr);
    const tone = pluck(midiToHz(45), sr, 2, { inharmonicity: 8e-5 });
    const mic = fakeMic(Float32Array.from([...silence, ...tone, ...new Float32Array(sr)]));
    const signals: Signal[] = [];
    const readings: (TunerReading | null)[] = [];
    let muted = false;
    const s = openTuner(mic.env, () => {}, (r) => readings.push(r), undefined, () => muted, (x) => signals.push(x));
    await mic.answered();
    for (let i = 0; i < 25; i++) mic.tick(); // silence: nothing to say
    expect(signals).toEqual([]);
    let ticks = 0;
    while (signals.length === 0 && ticks++ < 40) mic.tick();
    // The first block that hears the string lights the dot, before the tracker shows a note
    // (it waits for two blocks that agree).
    expect(signals.at(-1)).toBeGreaterThanOrEqual(1);
    expect(readings.every((r) => r === null)).toBe(true);
    for (let i = 0; i < 10; i++) mic.tick();
    expect(Math.max(...signals)).toBeGreaterThanOrEqual(2);
    expect(readings.at(-1)?.midi).toBe(45);
    muted = true;
    mic.tick();
    expect(signals.at(-1)).toBe(0); // the app's own tone is not "heard"
    muted = false;
    for (let i = 0; i < 5; i++) mic.tick();
    expect(signals.at(-1)).toBeGreaterThan(0);
    s.close();
    expect(signals.at(-1)).toBe(0);
    // Only changes are sent: never the same level twice in a row.
    for (let i = 1; i < signals.length; i++) expect(signals[i]).not.toBe(signals[i - 1]);
  });

  it("goes dark in silence after the hold", async () => {
    const sr = 48000;
    const tone = pluck(midiToHz(45), sr, 0.4, { inharmonicity: 8e-5 });
    const mic = fakeMic(Float32Array.from([...tone, ...new Float32Array(sr * 2)]));
    const signals: Signal[] = [];
    openTuner(mic.env, () => {}, () => {}, undefined, undefined, (x) => signals.push(x));
    await mic.answered();
    for (let i = 0; i < 60; i++) mic.tick();
    expect(Math.max(...signals)).toBeGreaterThanOrEqual(2);
    expect(signals.at(-1)).toBe(0);
  });

  it("sits beside the box while it listens: a ring, then filled; hidden from screen readers, which hear the status line", () => {
    expect(view("off")).not.toContain("tuner-signal");
    const quiet = renderToStaticMarkup(<TunerView status="on" reading={null} signal={0} mac onToggle={() => {}} />);
    expect(quiet).toMatch(/<\/label><span class="tuner-signal" data-level="0" aria-hidden="true"/);
    expect(quiet).toContain('role="status">Listening</span>');
    const heard = renderToStaticMarkup(<TunerView status="on" reading={null} signal={3} mac onToggle={() => {}} />);
    expect(heard).toContain('data-level="3"');
    // Starting: the microphone is not open yet, so it hears nothing.
    expect(renderToStaticMarkup(<TunerView status="starting" reading={null} signal={2} mac onToggle={() => {}} />)).toContain('data-level="0"');
    expect(renderToStaticMarkup(<SignalDot signal={1} />)).toContain('title="Hearing sound"');
  });

  it("pulses only where motion is welcome: a steady light under reduced motion, in every theme", () => {
    const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
    const base = read("../styles.css");
    expect(base).toMatch(/\.tuner-signal\[data-level="2"\],\s*\.tuner-signal\[data-level="3"\] \{[^}]*animation: tuner-signal-pulse/);
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{\s*\.tuner-signal,\s*\.tuner-signal\[data-level\] \{\s*animation: none !important;\s*transition: none !important;/;
    expect(base).toMatch(reduced);
    // Not the colour alone: an empty ring until it hears something, filled once it does.
    expect(base).toMatch(/\.tuner-signal \{[^}]*background: transparent;[^}]*box-shadow: inset 0 0 0 var\(--line\) var\(--color-line\);/);
  });
});

function fakeMic(signal: Float32Array, options: { refuse?: string } = {}) {
  const sampleRate = 48000;
  const { buffer } = analysisSizes(sampleRate);
  const hop = Math.round(HOP_SECONDS * sampleRate);
  let position = buffer;
  const endedListeners: (() => void)[] = [];
  const track = { stop: vi.fn(), addEventListener: (type: string, fn: () => void) => type === "ended" && endedListeners.push(fn) };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
  let edges: [string, string][] = [];
  const node = (name: string) => ({
    connect: (to: { name: string }) => edges.push([name, to.name]),
    disconnect: (to: { name: string }) => (edges = edges.filter(([a, b]) => !(a === name && b === to.name))),
    name,
  });
  const filters: { type: string; frequency: { value: number }; Q: { value: number }; name: string }[] = [];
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
    createBiquadFilter: () => {
      const f = {
        type: "lowpass",
        frequency: { value: 350 },
        Q: { value: 1 },
        connect: (to: { name: string }) => edges.push([`notch ${f.frequency.value}`, to.name]),
        get name() {
          return `notch ${f.frequency.value}`;
        },
      };
      filters.push(f);
      return f;
    },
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
    filters,
    /** The graph, mic first, as connected now. */
    edges: () => [...edges].sort((a, b) => order(a[0]) - order(b[0])),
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

/** Where a node sits along the graph, for listing its edges in order. */
function order(name: string): number {
  if (name === "mic") return 0;
  if (name.startsWith("notch ")) return 1 + Number(name.slice(6)) / 1000;
  return { analyser: 2, silent: 3 }[name] ?? 4;
}
