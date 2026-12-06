// The noise of SVG's <feTurbulence type="fractalNoise">, computed in JavaScript: a port of the
// reference code in the Filter Effects specification (section "feTurbulence"), with the same
// random generator, lattice and gradients, so a seed gives the same noise as the browser's
// filter. The pencil wobble used to be that filter, run live on every outline at every repaint
// (v0.1 index.html, #ph-wobble); now each outline is displaced once, here, and drawn as a plain path
// (wobble.ts).

const B_SIZE = 0x100;
const BM = 0xff;
const PERLIN_N = 0x1000;
const RAND_M = 2147483647; // 2**31 - 1
const RAND_A = 16807; // 7**5, a primitive root of m
const RAND_Q = 127773; // m / a
const RAND_R = 2836; // m % a

function setupSeed(seed: number): number {
  let s = seed;
  if (s <= 0) s = -(s % (RAND_M - 1)) + 1;
  if (s > RAND_M - 1) s = RAND_M - 1;
  return s;
}

function random(seed: number): number {
  let result = RAND_A * (seed % RAND_Q) - RAND_R * Math.floor(seed / RAND_Q);
  if (result <= 0) result += RAND_M;
  return result;
}

export interface Lattice {
  selector: Int32Array;
  /** [channel][index] -> gradient x, y (flattened: index * 2). */
  gradient: Float64Array[];
}

/** The lattice and gradients for a seed, as the specification's init(). */
export function lattice(seedValue: number): Lattice {
  const selector = new Int32Array(B_SIZE + B_SIZE + 2);
  const gradient = Array.from({ length: 4 }, () => new Float64Array((B_SIZE + B_SIZE + 2) * 2));
  let seed = setupSeed(Math.round(seedValue));
  let i = 0;
  for (let k = 0; k < 4; k++) {
    for (i = 0; i < B_SIZE; i++) {
      selector[i] = i;
      for (let j = 0; j < 2; j++) {
        seed = random(seed);
        gradient[k][i * 2 + j] = ((seed % (B_SIZE + B_SIZE)) - B_SIZE) / B_SIZE;
      }
      const gx = gradient[k][i * 2];
      const gy = gradient[k][i * 2 + 1];
      const s = Math.sqrt(gx * gx + gy * gy);
      gradient[k][i * 2] = gx / s;
      gradient[k][i * 2 + 1] = gy / s;
    }
  }
  while (--i) {
    const k = selector[i];
    seed = random(seed);
    const j = seed % B_SIZE;
    selector[i] = selector[j];
    selector[j] = k;
  }
  for (i = 0; i < B_SIZE + 2; i++) {
    selector[B_SIZE + i] = selector[i];
    for (let k = 0; k < 4; k++) {
      for (let j = 0; j < 2; j++) gradient[k][(B_SIZE + i) * 2 + j] = gradient[k][i * 2 + j];
    }
  }
  return { selector, gradient };
}

const sCurve = (t: number) => t * t * (3 - 2 * t);
const lerp = (t: number, a: number, b: number) => a + t * (b - a);

function noise2(l: Lattice, channel: number, x: number, y: number): number {
  let t = x + PERLIN_N;
  const bx0 = Math.trunc(t) & BM;
  const bx1 = (bx0 + 1) & BM;
  const rx0 = t - Math.trunc(t);
  const rx1 = rx0 - 1;
  t = y + PERLIN_N;
  const by0 = Math.trunc(t) & BM;
  const by1 = (by0 + 1) & BM;
  const ry0 = t - Math.trunc(t);
  const ry1 = ry0 - 1;
  const i = l.selector[bx0];
  const j = l.selector[bx1];
  const b00 = l.selector[i + by0];
  const b10 = l.selector[j + by0];
  const b01 = l.selector[i + by1];
  const b11 = l.selector[j + by1];
  const sx = sCurve(rx0);
  const sy = sCurve(ry0);
  const g = l.gradient[channel];
  let u = rx0 * g[b00 * 2] + ry0 * g[b00 * 2 + 1];
  let v = rx1 * g[b10 * 2] + ry0 * g[b10 * 2 + 1];
  const a = lerp(sx, u, v);
  u = rx0 * g[b01 * 2] + ry1 * g[b01 * 2 + 1];
  v = rx1 * g[b11 * 2] + ry1 * g[b11 * 2 + 1];
  const b = lerp(sx, u, v);
  return lerp(sy, a, b);
}

export interface NoiseSpec {
  baseFrequency: number;
  numOctaves: number;
  seed: number;
}

/**
 * fractalNoise for one colour channel (0 = R, 1 = G, 2 = B, 3 = A) at a point in user space,
 * as a colour value from 0 to 1 (what feDisplacementMap reads).
 */
export function fractalNoise(spec: NoiseSpec): (channel: number, x: number, y: number) => number {
  const l = lattice(spec.seed);
  return (channel, x, y) => {
    let sum = 0;
    let vx = x * spec.baseFrequency;
    let vy = y * spec.baseFrequency;
    let ratio = 1;
    for (let o = 0; o < spec.numOctaves; o++) {
      sum += noise2(l, channel, vx, vy) / ratio;
      vx *= 2;
      vy *= 2;
      ratio *= 2;
    }
    return Math.min(1, Math.max(0, (sum + 1) / 2));
  };
}
