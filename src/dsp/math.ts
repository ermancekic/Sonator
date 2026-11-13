// Browser-safe. Every transcendental the synth uses goes through here, so a bit-exact implementation can replace
// the platform functions later without touching the DSP code.

export const TAU = Math.PI * 2;
export const sin = Math.sin;
export const cos = Math.cos;
export const tan = Math.tan;
export const exp = Math.exp;
export const tanh = Math.tanh;
export const pow = Math.pow;
export const log = Math.log;
export const log10 = Math.log10;
export const sqrt = Math.sqrt;

export const clamp = (value: number, min: number, max: number) => value < min ? min : value > max ? max : value;
export const midiToHz = (note: number) => 440 * pow(2, (note - 69) / 12);
export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);
export const dbToGain = (db: number) => pow(10, db / 20);
/** -200 stands for silence. */
export const gainToDb = (gain: number) => gain > 1e-10 ? 20 * log10(gain) : -200;
export const powerToDb = (power: number) => power > 1e-20 ? 10 * log10(power) : -200;
export const round = (value: number, digits = 1) => { const f = 10 ** digits; return Math.round(value * f) / f; };

/** Mixes integers into one 32-bit seed. */
export function mixSeed(...parts: number[]): number {
  let h = 0x9e3779b9;
  for (const part of parts) {
    h ^= part | 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return h >>> 0;
}

/** mulberry32: small, fast, deterministic. Returns values in [0, 1). */
export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
