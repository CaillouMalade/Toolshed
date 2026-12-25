// Development only, loaded by scripts/drill-check.mjs: "Build up speed" rendered offline through
// the real mixer graph and pitch corrector, and measured. The parts are made here, in memory.

import { newDrill } from "../drills";
import { AudioEngine } from "../mixer/audioEngine";
import { completePass, heardEnd, reached, type Drill, type PassPlan } from "../mixer/drill";

const RATE = 48000;
const A = 1;

interface Rendered {
  out: Float32Array;
  plans: PassPlan[];
}

/** Play `passes` passes of the ladder and render them; the engine is looked after every 0.2 s, as its timer does. */
async function render(drill: Drill, parts: Float32Array<ArrayBuffer>[], beats: number[], keepPitch: boolean, passes: number): Promise<Rendered> {
  const beat = beats.length > 1 ? beats[1] - beats[0] : 0;
  let seconds = 1;
  let d = drill;
  for (let i = 0; i < passes + 1; i++) {
    seconds += (d.end - d.start + 4 * beat) / d.current_speed + (beat ? 0 : 0.5) + 0.12;
    if (reached(d)) break;
    d = completePass(d);
  }
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
  const engine = await AudioEngine.create({ context: ctx });
  parts.forEach((p, i) => engine.addStem(`part${i}`, { channels: [p, p], sampleRate: RATE }));
  engine.setKeepPitch(keepPitch);
  engine.setBeats(beats);
  engine.setLoop({ start: drill.start, end: drill.end });
  engine.setDrill(drill, { beatsPerBar: 4 });
  await engine.play();
  const plans = new Map<number, PassPlan>();
  const look = () => {
    const now = engine.debugSnapshot() as unknown as { drill: { passes: PassPlan[] } };
    for (const p of now.drill.passes) plans.set(p.token, structuredClone(p));
  };
  look();
  const next = (t: number) => {
    if (t >= seconds - 0.1) return;
    void ctx.suspend(t).then(() => {
      engine.pumpDrill();
      look();
      next(t + 0.2);
      void ctx.resume();
    });
  };
  next(0.2);
  const buffer = await ctx.startRendering();
  await engine.dispose();
  return { out: buffer.getChannelData(0), plans: [...plans.values()].slice(0, passes) };
}

/** Seconds of the middle of the sound's energy in a stretch. */
function centre(out: Float32Array, from: number, to: number): number {
  let sum = 0;
  let at = 0;
  for (let i = Math.max(0, Math.round(from * RATE)); i < Math.min(out.length, to * RATE); i++) {
    const e = out[i] * out[i];
    sum += e;
    at += e * i;
  }
  return sum > 0 ? at / sum / RATE : NaN;
}

function peakDb(out: Float32Array, from: number, to: number): number {
  let peak = 0;
  for (let i = Math.max(0, Math.ceil(from * RATE)); i < Math.min(out.length, Math.floor(to * RATE)); i++) peak = Math.max(peak, Math.abs(out[i]));
  return 20 * Math.log10(Math.max(peak, 1e-9));
}

/** The pitch of a steady tone, from its zero crossings. */
function pitch(out: Float32Array, from: number, to: number): number {
  const ups: number[] = [];
  for (let i = Math.round(from * RATE); i < Math.round(to * RATE) - 1; i++) if (out[i] < 0 && out[i + 1] >= 0) ups.push(i + out[i] / (out[i] - out[i + 1]));
  return ups.length < 2 ? NaN : ((ups.length - 1) * RATE) / (ups[ups.length - 1] - ups[0]);
}

/** A short bump, or a tone burst, centred at `at` seconds. */
function burst(seconds: number, at: number, width: number, hz: number | null, level = 0.4): Float32Array<ArrayBuffer> {
  const part = new Float32Array(Math.round(seconds * RATE));
  for (let i = Math.floor((at - width / 2) * RATE); i <= (at + width / 2) * RATE; i++) {
    const t = i / RATE - at;
    part[i] = level * (0.5 + 0.5 * Math.cos((2 * Math.PI * t) / width)) * (hz === null ? 1 : Math.cos(2 * Math.PI * hz * t));
  }
  return part;
}

/** 100 passes from 0.50x to 1.50x: how far the parts and the clicks are from the plan. */
export async function alignment(keepPitch: boolean) {
  const L = 0.5;
  const beats = Array.from({ length: 24 }, (_, i) => i * 0.125);
  // Without the corrector each part has a bump of its own; with it, one tone burst, which it keeps whole.
  const marks = keepPitch ? [0.25] : [0.1, 0.2, 0.3, 0.4];
  const parts = marks.map((m) => burst(3, A + m, keepPitch ? 0.12 : 0.0005, keepPitch ? 440 : null));
  const drill = { ...newDrill(A, A + L, 1), from_speed: 0.5, current_speed: 0.5, to_speed: 1.5, step: 0.01, passes_per_step: 1 };
  const { out, plans } = await render(drill, parts, beats, keepPitch, 100);
  let worstMusic = 0;
  const bySpeed: [number, number][] = [];
  let worstSpread = 0;
  let worstClick = 0;
  let clicks = 0;
  for (const p of plans) {
    const off = marks.map((m) => {
      const at = p.musicAt + p.delay + m / p.speed;
      const w = keepPitch ? 0.12 / p.speed : 0.01;
      return centre(out, at - w, at + w) - at;
    });
    for (const o of off) worstMusic = Math.max(worstMusic, Number.isFinite(o) ? Math.abs(o) : Infinity);
    bySpeed.push([p.speed, off[0] * 1000]);
    worstSpread = Math.max(worstSpread, Math.max(...off) - Math.min(...off));
    for (const at of p.clicksAt) {
      let i = Math.round((at - 0.003) * RATE);
      const end = i + 0.02 * RATE;
      while (i < end && Math.abs(out[i]) < 0.002) i++;
      worstClick = Math.max(worstClick, i < end ? Math.abs(i / RATE - at) : Infinity);
      clicks++;
    }
  }
  return { passes: plans.length, clicks, from: plans[0].speed, to: plans[plans.length - 1].speed, musicMs: worstMusic * 1000, partsSamples: worstSpread * RATE, clickMs: worstClick * 1000, bySpeed };
}

/** A steady tone over every speed: what is left when the speed changes, and the pitch up to there. */
export async function toneSweep(hz: number) {
  const tone = Float32Array.from({ length: 3 * RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / RATE));
  const drill = { ...newDrill(A, A + 1, 1), from_speed: 0.5, current_speed: 0.5, to_speed: 1.5, step: 0.05, passes_per_step: 1 };
  const { out, plans } = await render(drill, [tone], [], true, 21);
  let gapDb = -Infinity;
  let pitchOff = 0;
  let quietest = Infinity;
  plans.forEach((p, i) => {
    // The last speed has no end: the loop goes on. Its first time round is measured.
    const end = heardEnd({ ...p, endsAt: Math.min(p.endsAt, p.musicAt + 1 / p.speed) });
    const next = plans[i + 1];
    if (next) gapDb = Math.max(gapDb, peakDb(out, end, next.musicAt));
    quietest = Math.min(quietest, peakDb(out, end - 0.3, end - 0.05));
    const off = Math.abs(pitch(out, end - 0.2, end - PASS_TAIL_S) / hz - 1);
    pitchOff = Math.max(pitchOff, Number.isFinite(off) ? off : Infinity);
  });
  return { hz, changes: plans.length - 1, gapDb, musicDb: quietest, pitchOffPercent: pitchOff * 100 };
}
/** Up to the fade at the end of a pass. */
const PASS_TAIL_S = 0.012;
