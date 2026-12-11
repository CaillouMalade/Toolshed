import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SteadyMetronomeView } from "../components/SteadyMetronome";
import { PracticeCard } from "../components/PracticeCard";
import { UtilitiesPanel } from "../components/UtilitiesPanel";
import { clickLevel, METRONOME_HZ, METRONOME_LEVEL, METRONOME_SECONDS } from "../mixer/click";
import {
  ACCENT_GAIN,
  ACCENT_HZ,
  addTap,
  beatsUntil,
  clampBeats,
  clampBpm,
  cleanSettings,
  STEADY_DEFAULTS,
  SteadyMetronome,
  tapBpm,
  TAP_RESET_MS,
  type SteadySettings,
  type SteadySnapshot,
} from "./steady";

/** A stand-in AudioContext that records every ping: its pitch, peak level, start and envelope. */
function fakeContext() {
  const pings: { hz: number; at: number; level: number; fallAt: number; attackAt: number; cancelled: boolean }[] = [];
  const ctx = {
    currentTime: 10,
    destination: {},
    resume: vi.fn(async () => {}),
    suspend: vi.fn(async () => {}),
    createGain() {
      const g = {
        level: 0,
        attackAt: 0,
        fallAt: 0,
        gain: {
          setValueAtTime: () => {},
          linearRampToValueAtTime: (v: number, t: number) => {
            g.level = v;
            g.attackAt = t;
          },
          exponentialRampToValueAtTime: (_v: number, t: number) => {
            g.fallAt = t;
          },
        },
        connect: () => {},
        disconnect: () => {},
      };
      return g;
    },
    createOscillator() {
      let gain: ReturnType<typeof ctx.createGain> | null = null;
      const osc = {
        frequency: { value: 0 },
        onended: null as null | (() => void),
        connect: (g: ReturnType<typeof ctx.createGain>) => {
          gain = g;
        },
        start: (at: number) => {
          pings.push({ hz: osc.frequency.value, at, level: gain!.level, fallAt: gain!.fallAt, attackAt: gain!.attackAt, cancelled: false });
          entry = pings[pings.length - 1];
        },
        stop: (at?: number) => {
          // The scheduled stop at the end of the ping passes a time; cancelling passes none.
          if (at === undefined && entry) entry.cancelled = true;
        },
      };
      let entry: (typeof pings)[number] | null = null;
      return osc;
    },
  };
  return { ctx, pings, heard: () => pings.filter((p) => !p.cancelled) };
}

function setup(settings: Partial<SteadySettings> = {}) {
  const { ctx, pings, heard } = fakeContext();
  let tick: (() => void) | null = null;
  const timers = { setInterval: vi.fn((fn: () => void) => ((tick = fn), 1)), clearInterval: vi.fn(() => (tick = null)) };
  const save = vi.fn();
  const m = new SteadyMetronome(() => ctx as unknown as AudioContext, { ...STEADY_DEFAULTS, ...settings }, save, timers);
  const advance = (to: number) => {
    // The timer runs every 50 ms of the clock.
    while (ctx.currentTime < to - 1e-9) {
      ctx.currentTime = Math.min(to, ctx.currentTime + 0.05);
      tick?.();
    }
  };
  return { m, ctx, pings, heard, timers, save, advance };
}

describe("the steady metronome's settings", () => {
  it("keeps the tempo in 30 to 250, the bar in 2 to 7 beats, whole numbers", () => {
    expect([clampBpm(10), clampBpm(29.6), clampBpm(120.4), clampBpm(400), clampBpm(NaN)]).toEqual([30, 30, 120, 250, 100]);
    expect([clampBeats(1), clampBeats(3), clampBeats(9), clampBeats(NaN)]).toEqual([2, 3, 7, 4]);
  });

  it("makes anything kept in storage whole and in range", () => {
    expect(cleanSettings(null)).toEqual({ bpm: 100, beats: 4, db: 0 });
    expect(cleanSettings({ bpm: "fast", beats: 12, db: -99 })).toEqual({ bpm: 100, beats: 7, db: -30 });
    expect(cleanSettings({ bpm: 72, beats: 3, db: 4 })).toEqual({ bpm: 72, beats: 3, db: 4 });
  });
});

describe("tap tempo", () => {
  it("gives the average of the latest gaps, from the second tap", () => {
    let taps: number[] = [];
    taps = addTap(taps, 1000);
    expect(tapBpm(taps)).toBeNull();
    for (const t of [1500, 2000, 2500]) taps = addTap(taps, t);
    expect(tapBpm(taps)).toBe(120);
    // Only the last four gaps count: a slower start is forgotten.
    for (const t of [3100, 3700, 4300, 4900]) taps = addTap(taps, t);
    expect(taps).toHaveLength(5);
    expect(tapBpm(taps)).toBe(100);
  });

  it("starts a new count after a pause, and stays in range", () => {
    const taps = addTap([1000, 1500], 1500 + TAP_RESET_MS + 1);
    expect(taps).toEqual([3501]);
    expect(tapBpm([0, 100])).toBe(250);
    expect(tapBpm([0, 4000])).toBe(30);
  });
});

describe("the beats it schedules", () => {
  it("puts a beat every 60/bpm seconds, counting the bar, and skips those already late", () => {
    const r = beatsUntil(1, 0, 1, 3, 60, 3);
    expect(r.clicks).toEqual([
      { at: 1, beat: 0 },
      { at: 2, beat: 1 },
    ]);
    expect([r.next, r.beat]).toEqual([3, 2]);
    const late = beatsUntil(1, 0, 2.5, 4, 60, 3);
    expect(late.clicks).toEqual([{ at: 3, beat: 2 }]);
  });
});

describe("the steady metronome", () => {
  it("clicks the track metronome's ping on every beat, the first of each bar a fifth higher and 3 dB louder", () => {
    const { m, heard, advance } = setup({ bpm: 120, beats: 3 });
    m.start();
    advance(12.6);
    const p = heard();
    expect(p.length).toBeGreaterThanOrEqual(6);
    // Every half second from a moment after start.
    p.slice(1).forEach((x, i) => expect(x.at - p[i].at).toBeCloseTo(0.5, 9));
    expect(p.map((x) => x.hz).slice(0, 6)).toEqual([ACCENT_HZ, METRONOME_HZ, METRONOME_HZ, ACCENT_HZ, METRONOME_HZ, METRONOME_HZ]);
    expect(ACCENT_HZ).toBe(1320);
    expect(p[0].level).toBeCloseTo(METRONOME_LEVEL * ACCENT_GAIN, 9);
    expect(20 * Math.log10(ACCENT_GAIN)).toBeCloseTo(3, 1);
    expect(p[1].level).toBeCloseTo(METRONOME_LEVEL, 9);
    // The same envelope as the track's click: 2 ms up, down over METRONOME_SECONDS.
    expect(p[1].attackAt - p[1].at).toBeCloseTo(0.002, 9);
    expect(p[1].fallAt - p[1].at).toBeCloseTo(METRONOME_SECONDS, 9);
  });

  it("puts clicks only a short way ahead of the clock", () => {
    const { m, pings, ctx } = setup({ bpm: 250 });
    m.start();
    expect(pings.every((p) => p.at <= ctx.currentTime + 0.2)).toBe(true);
    expect(pings.length).toBe(1);
  });

  it("changes tempo from the next beat, the bar counting on", () => {
    const { m, heard, ctx, advance } = setup({ bpm: 60, beats: 4 });
    m.start();
    advance(11.6); // beats at 10.05 (1) and 11.05 (2) heard
    m.set({ bpm: 120 });
    advance(13.2);
    const p = heard();
    // The next beat on the new grid from the last one heard (11.55 had already gone by).
    expect(p.map((x) => +x.at.toFixed(2))).toEqual([10.05, 11.05, 12.05, 12.55, 13.05]);
    // Beats 1 2 | 3 4 | 1: the accent comes back after four, whatever the tempo.
    expect(p.map((x) => x.hz === ACCENT_HZ)).toEqual([true, false, false, false, true]);
    expect(ctx.currentTime).toBeCloseTo(13.2, 9);
  });

  it("follows a shorter bar from the next beat", () => {
    const { m, heard, advance } = setup({ bpm: 60, beats: 4 });
    m.start();
    advance(11.6);
    m.set({ beats: 2 });
    advance(14.2);
    expect(heard().map((x) => x.hz === ACCENT_HZ)).toEqual([true, false, true, false, true]);
  });

  it("is silent at the volume's bottom but keeps time, and louder above 0 dB", () => {
    const { m, heard, advance } = setup({ bpm: 60, db: -30 });
    m.start();
    advance(11.5);
    expect(heard()).toHaveLength(0);
    m.set({ db: 6 });
    advance(13.5);
    const p = heard();
    expect(p.length).toBe(2);
    expect(p[1].level).toBeCloseTo(clickLevel(6), 9);
    expect(m.getSnapshot().running).toBe(true);
  });

  it("stops at once: the clicks put ahead are silenced and the timer ends", () => {
    const { m, pings, timers, advance } = setup({ bpm: 250 });
    const seen: SteadySnapshot[] = [];
    m.subscribe(() => seen.push(m.getSnapshot()));
    m.start();
    advance(10.3);
    m.stop();
    expect(pings.filter((p) => p.at > 10.3).every((p) => p.cancelled)).toBe(true);
    expect(timers.clearInterval).toHaveBeenCalled();
    expect(seen.map((s) => s.running)).toEqual([true, false]);
    const n = pings.length;
    advance(11);
    expect(pings.length).toBe(n);
  });

  it("out of sight (Android's background, the screen off): stops, no click left to come, the output let go until the next start", () => {
    const { m, ctx, pings, heard, timers, advance } = setup({ bpm: 120 });
    m.start();
    advance(11);
    const before = heard().length;
    m.sleep();
    expect(m.getSnapshot().running).toBe(false);
    expect(timers.clearInterval).toHaveBeenCalled();
    expect(ctx.suspend).toHaveBeenCalledTimes(1);
    // What was put on the clock ahead is taken back: nothing sounds after.
    expect(pings.filter((p) => !p.cancelled && p.at > ctx.currentTime)).toEqual([]);
    advance(12);
    expect(heard().length).toBeLessThanOrEqual(before);
    ctx.resume.mockClear();
    m.start();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(m.getSnapshot().running).toBe(true);
  });

  it("saves each change, and ignores a change to the same value", () => {
    const { m, save } = setup();
    m.set({ bpm: 90 });
    m.set({ bpm: 90 });
    m.set({ beats: 9 });
    expect(save.mock.calls.map((c) => c[0])).toEqual([
      { bpm: 90, beats: 4, db: 0 },
      { bpm: 90, beats: 7, db: 0 },
    ]);
  });

  it("stops when its last control leaves the screen, not when one card replaces another", () => {
    vi.useFakeTimers();
    try {
      const { m } = setup();
      const startCard = m.attach();
      m.start();
      // The start screen's card goes as the mixer's comes, in one render.
      startCard();
      const mixerCard = m.attach();
      vi.runAllTimers();
      expect(m.getSnapshot().running).toBe(true);
      // A run starts: no card on screen.
      mixerCard();
      mixerCard();
      vi.runAllTimers();
      expect(m.getSnapshot().running).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does nothing on a computer with no audio output", () => {
    const m = new SteadyMetronome(
      () => {
        throw new Error("no output");
      },
      STEADY_DEFAULTS,
      () => {},
    );
    m.start();
    expect(m.getSnapshot().running).toBe(false);
  });
});

/** The text a sighted user reads (tags, the screen-reader-only text and a select's other options removed). */
const visibleText = (html: string) =>
  html
    .replace(/<span class="visually-hidden"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<option(?![^>]*selected)[^>]*>[^<]*<\/option>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const view = (over: Partial<SteadySnapshot> = {}) =>
  renderToStaticMarkup(<SteadyMetronomeView state={{ ...STEADY_DEFAULTS, running: false, ...over }} onToggle={() => {}} onSet={() => {}} onTap={() => {}} />);

describe("the steady metronome in the Utilities panel", () => {
  it("shows Start, the tempo, Tap, the beats in a bar and the volume, with no caption", () => {
    const html = view({ bpm: 96, beats: 3 });
    expect(visibleText(html)).toBe("Steady metronome Start BPM Tap Beats per bar 3 Volume 0.0 dB");
    expect(html).toMatch(/type="number"[^>]*min="30" max="250"[^>]*value="96"/);
    const tempo = html.match(/<input type="range" class="slider steady-tempo"[^>]*>/)?.[0] ?? "";
    for (const a of ['min="30"', 'max="250"', 'value="96"', 'aria-valuetext="96 beats per minute"']) expect(tempo).toContain(a);
    expect([...html.matchAll(/<option value="(\d)"/g)].map((m) => Number(m[1]))).toEqual([2, 3, 4, 5, 6, 7]);
    expect(html).toMatch(/min="-30" max="12"/);
    expect(html).toContain('role="group" aria-labelledby="steady-label"');
  });

  it("says Stop while it clicks, and Off at the volume's bottom", () => {
    expect(visibleText(view({ running: true, db: -30 }))).toBe("Steady metronome Stop BPM Tap Beats per bar 4 Volume Off");
  });

  it("is named by a heading over it when it has one", () => {
    const html = renderToStaticMarkup(<SteadyMetronomeView labelledBy="metronome-title" state={{ ...STEADY_DEFAULTS, running: false }} onToggle={() => {}} onSet={() => {}} onTap={() => {}} />);
    expect(html).toContain('role="group" aria-labelledby="metronome-title"');
    expect(visibleText(html)).not.toContain("Steady metronome");
  });

  const panel = () => renderToStaticMarkup(<UtilitiesPanel playing={false} onListen={() => {}} onClose={() => {}} />);

  it("is a side panel with a close button, the metronome, then the tuner, and no song's tools", () => {
    const html = panel();
    expect(html).toMatch(/^<aside id="utilities-panel" class="utilities-panel" aria-labelledby="utilities-title" data-testid="utilities-panel"/);
    expect(html).toContain('<h2 id="utilities-title" tabindex="-1">Utilities</h2>');
    expect(html).toMatch(/<button type="button" class="btn btn-icon btn-sm btn-ghost" aria-label="Close Utilities"[^>]*data-testid="utilities-close">/);
    const at = (s: string) => html.indexOf(s);
    expect(at('<h3 id="metronome-title">Metronome</h3>')).toBeGreaterThan(-1);
    expect(at('<h3 id="metronome-title">Metronome</h3>')).toBeLessThan(at('data-testid="steady-metronome"'));
    expect(at('data-testid="steady-metronome"')).toBeLessThan(at('<h3 id="tuner-title">Tuner</h3>'));
    expect(at('<h3 id="tuner-title">Tuner</h3>')).toBeLessThan(at('data-testid="tuner"'));
    // Under the Tuner heading the box says what it does.
    expect(html).toContain('data-testid="tuner-toggle"/>Listen</label>');
    for (const songOnly of ["Keep pitch", "Transpose", "Count-in", "badge-beta"]) expect(html).not.toContain(songOnly);
  });

  it("is gone from the song's Practice card, which keeps the song's own Metronome box", () => {
    const mixer = { keepPitch: true, transpose: 0, metronome: false, metronomeDb: 0 };
    const html = renderToStaticMarkup(<PracticeCard mixer={mixer} dispatch={() => {}} pitchCorrectionAvailable hasBeats countIn={{ on: false, set: () => {} }} />);
    expect(html).toContain('<h2 id="practice-title">Practice</h2>');
    expect(html).toContain('Metronome<span class="badge-beta"');
    expect(html).toContain("Count-in");
    expect(html).not.toContain("steady-metronome");
    expect(html).not.toContain('data-testid="tuner"');
  });
});
