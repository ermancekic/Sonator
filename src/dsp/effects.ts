// Browser-safe effect processors. All state lives in typed arrays and numeric fields; process() never allocates.
import type { Master } from '../types.js';
import { TAU, exp, sin, tanh, log10 } from './math.js';

/** Mono in, stereo out: two modulated delay taps a quarter LFO cycle apart. */
export class Chorus {
  private readonly buffer: Float32Array;
  private readonly mask: number;
  private write = 0;
  private phase = 0;
  private readonly phaseInc: number;
  private readonly base: number;
  private readonly depth: number;
  /** Frames the effect keeps sounding after its input stops. */
  readonly tail: number;

  constructor(sampleRate: number, private readonly amount: number) {
    let size = 1;
    while (size < sampleRate * 0.04) size <<= 1;
    this.buffer = new Float32Array(size);
    this.mask = size - 1;
    this.phaseInc = 0.7 / sampleRate;
    this.base = 0.012 * sampleRate;
    this.depth = 0.004 * sampleRate;
    this.tail = Math.ceil(0.02 * sampleRate);
  }

  /** Reads count mono samples from input and writes the stereo result to left/right. */
  process(input: Float32Array, left: Float32Array, right: Float32Array, count: number) {
    const { buffer, mask, base, depth, amount } = this;
    const dry = 1 - 0.3 * amount, wet = 0.7 * amount;
    let { write, phase } = this;
    for (let i = 0; i < count; i++) {
      const x = input[i];
      buffer[write] = x;
      const delayL = base + depth * sin(TAU * phase);
      const delayR = base + depth * sin(TAU * (phase + 0.25));
      let pos = write - delayL; let index = Math.floor(pos); let frac = pos - index;
      const tapL = buffer[index & mask] * (1 - frac) + buffer[(index + 1) & mask] * frac;
      pos = write - delayR; index = Math.floor(pos); frac = pos - index;
      const tapR = buffer[index & mask] * (1 - frac) + buffer[(index + 1) & mask] * frac;
      left[i] = x * dry + tapL * wet;
      right[i] = x * dry + tapR * wet;
      write = (write + 1) & mask;
      phase += this.phaseInc; if (phase >= 1) phase -= 1;
    }
    this.write = write; this.phase = phase;
  }
}

const COMB_TUNING = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_TUNING = [556, 441, 341, 225];
const STEREO_SPREAD = 23;

/** Seconds until a reverb tail of this size has decayed by 60 dB. */
export const reverbSeconds = (size: number) => Math.min(8, -3 * (COMB_TUNING[7] / 44100) / log10(0.7 + 0.28 * size));
/** Seconds until the echoes of a delay have decayed by 60 dB. */
export const delaySeconds = (time: number, feedback: number) => Math.min(12, time * ((feedback > 0.001 ? Math.log(0.001) / Math.log(feedback) : 1) + 1));
/**
 * How long the master effects stay audible (above -60 dB of the dry signal) after their input stops.
 * reverbSend and delaySend are the largest send levels feeding them; a quiet send fades into silence sooner.
 */
export function tailSeconds(master: Master, reverbSend: number, delaySend: number): number {
  let reverb = 0, delay = 0;
  const wet = reverbSend * master.reverb.level * 0.5;
  if (wet > 0.001) reverb = reverbSeconds(master.reverb.size) * Math.min(1, 1 + 20 * log10(wet) / 60);
  const echo = delaySend * master.delay.level;
  if (echo > 0.001) {
    const repeats = master.delay.feedback > 0.001 ? Math.max(0, Math.log(0.001 / echo) / Math.log(master.delay.feedback)) : 0;
    delay = Math.min(12, master.delay.time * (repeats + 1));
  }
  return Math.max(reverb, delay);
}

/** Freeverb: eight damped comb filters into four allpasses per side. Mono in, stereo out. */
export class Reverb {
  private readonly combs: Float32Array[] = [];
  private readonly combIndex: Int32Array;
  private readonly combStore: Float64Array;
  private readonly allpasses: Float32Array[] = [];
  private readonly allpassIndex: Int32Array;
  private readonly feedback: number;
  private readonly damp: number;
  readonly level: number;
  /** Seconds until the tail has decayed by 60 dB. */
  readonly rt60: number;

  constructor(sampleRate: number, settings: Master['reverb']) {
    const scale = sampleRate / 44100;
    for (let side = 0; side < 2; side++) {
      for (const length of COMB_TUNING) this.combs.push(new Float32Array(Math.round((length + side * STEREO_SPREAD) * scale)));
      for (const length of ALLPASS_TUNING) this.allpasses.push(new Float32Array(Math.round((length + side * STEREO_SPREAD) * scale)));
    }
    this.combIndex = new Int32Array(this.combs.length);
    this.combStore = new Float64Array(this.combs.length);
    this.allpassIndex = new Int32Array(this.allpasses.length);
    this.feedback = 0.7 + 0.28 * settings.size;
    this.damp = 0.4 * settings.damp;
    this.level = settings.level;
    this.rt60 = Math.min(8, -3 * (COMB_TUNING[7] / 44100) / log10(this.feedback));
  }

  /** Adds the wet signal for count mono input samples to left/right. */
  process(input: Float32Array, left: Float32Array, right: Float32Array, count: number) {
    const { combs, combIndex, combStore, allpasses, allpassIndex, feedback, damp } = this;
    const damp2 = 1 - damp;
    const wet = this.level * 3;
    for (let i = 0; i < count; i++) {
      const x = input[i] * 0.015;
      for (let side = 0; side < 2; side++) {
        let out = 0;
        for (let c = side * 8; c < side * 8 + 8; c++) {
          const buffer = combs[c]; const index = combIndex[c];
          const y = buffer[index];
          const store = y * damp2 + combStore[c] * damp;
          combStore[c] = store;
          buffer[index] = x + store * feedback;
          combIndex[c] = index + 1 === buffer.length ? 0 : index + 1;
          out += y;
        }
        for (let a = side * 4; a < side * 4 + 4; a++) {
          const buffer = allpasses[a]; const index = allpassIndex[a];
          const buffered = buffer[index];
          buffer[index] = out + buffered * 0.5;
          allpassIndex[a] = index + 1 === buffer.length ? 0 : index + 1;
          out = buffered - out;
        }
        if (side === 0) left[i] += out * wet; else right[i] += out * wet;
      }
    }
  }
}

/** Ping-pong delay: mono in, echoes alternate between left and right. */
export class Delay {
  private readonly left: Float32Array;
  private readonly right: Float32Array;
  private index = 0;
  private readonly feedback: number;
  readonly level: number;
  /** Seconds until the echoes have decayed by 60 dB. */
  readonly tail: number;

  constructor(sampleRate: number, settings: Master['delay']) {
    const length = Math.max(1, Math.round(settings.time * sampleRate));
    this.left = new Float32Array(length);
    this.right = new Float32Array(length);
    this.feedback = settings.feedback;
    this.level = settings.level;
    const repeats = settings.feedback > 0.001 ? Math.log(0.001) / Math.log(settings.feedback) : 1;
    this.tail = Math.min(12, settings.time * (repeats + 1));
  }

  process(input: Float32Array, outLeft: Float32Array, outRight: Float32Array, count: number) {
    const { left, right, feedback, level } = this;
    let { index } = this;
    const length = left.length;
    for (let i = 0; i < count; i++) {
      const l = left[index], r = right[index];
      left[index] = input[i] + r * feedback;
      right[index] = l * feedback;
      outLeft[i] += l * level;
      outRight[i] += r * level;
      index = index + 1 === length ? 0 : index + 1;
    }
    this.index = index;
  }
}

export const LIMITER_CEILING = 0.891; // -1 dBFS

/** Look-ahead peak limiter. Output is delayed by `latency` frames. */
export class Limiter {
  readonly latency: number;
  private readonly delayL: Float32Array;
  private readonly delayR: Float32Array;
  private index = 0;
  private held = 1;
  private hold = 0;
  private smooth = 1;
  private readonly attack: number;
  private readonly release: number;
  /** Smallest gain applied so far (1 = never limited). */
  minGain = 1;

  constructor(sampleRate: number) {
    this.latency = Math.round(0.005 * sampleRate);
    this.delayL = new Float32Array(this.latency);
    this.delayR = new Float32Array(this.latency);
    this.attack = 1 - exp(-1 / (this.latency / 5));
    this.release = 1 - exp(-1 / (0.12 * sampleRate));
  }

  /** In place. */
  process(left: Float32Array, right: Float32Array, count: number) {
    const { delayL, delayR, latency, attack, release } = this;
    let { index, held, hold, smooth, minGain } = this;
    for (let i = 0; i < count; i++) {
      const l = left[i], r = right[i];
      const peak = Math.max(Math.abs(l), Math.abs(r));
      const wanted = peak > LIMITER_CEILING ? LIMITER_CEILING / peak : 1;
      if (wanted <= held) { held = wanted; hold = latency; }
      else if (hold > 0) hold--;
      else { held += (1 - held) * release; if (held > wanted) held = wanted; }
      smooth += (held - smooth) * attack;
      if (smooth < minGain) minGain = smooth;
      let outL = delayL[index] * smooth, outR = delayR[index] * smooth;
      delayL[index] = l; delayR[index] = r;
      index = index + 1 === latency ? 0 : index + 1;
      // The smoothed gain can lag the held gain by a hair; clip what is left.
      if (outL > LIMITER_CEILING) outL = LIMITER_CEILING; else if (outL < -LIMITER_CEILING) outL = -LIMITER_CEILING;
      if (outR > LIMITER_CEILING) outR = LIMITER_CEILING; else if (outR < -LIMITER_CEILING) outR = -LIMITER_CEILING;
      left[i] = outL; right[i] = outR;
    }
    this.index = index; this.held = held; this.hold = hold; this.smooth = smooth; this.minGain = minGain;
  }
}

/** Saturation that keeps a full-scale peak at full scale. In place on a mono buffer. */
export function drive(buffer: Float32Array, count: number, amount: number) {
  const pre = 1 + amount * 11;
  const post = 1 / tanh(pre);
  for (let i = 0; i < count; i++) buffer[i] = tanh(buffer[i] * pre) * post;
}

/**
 * Four first-order allpass stages swept by a sine LFO between 200 Hz and 3 kHz, mixed with the dry signal: the
 * moving notches of a classic phaser. Mono, in place; the sweep moves once per call (at most one control quantum).
 */
export class Phaser {
  private readonly state = new Float64Array(8);
  private phase = 0;
  private feedback = 0;
  constructor(private readonly sampleRate: number, private readonly depth: number, private readonly rate: number) {}

  process(buffer: Float32Array, count: number) {
    const { state, depth } = this;
    const sweep = 0.5 - 0.5 * Math.cos(TAU * this.phase);
    const frequency = 200 * Math.pow(15, sweep);
    const t = Math.tan(Math.PI * Math.min(frequency, this.sampleRate * 0.45) / this.sampleRate);
    const a = (t - 1) / (t + 1);
    const dry = 1 - 0.5 * depth, wet = 0.5 * depth;
    let feedback = this.feedback;
    for (let i = 0; i < count; i++) {
      let x = buffer[i] + feedback * 0.4;
      for (let stage = 0; stage < 4; stage++) {
        const previousIn = state[stage * 2], previousOut = state[stage * 2 + 1];
        const y = a * x + previousIn - a * previousOut;
        state[stage * 2] = x; state[stage * 2 + 1] = y;
        x = y;
      }
      feedback = x;
      buffer[i] = buffer[i] * dry + x * wet;
    }
    this.feedback = feedback;
    this.phase += this.rate * count / this.sampleRate;
    if (this.phase >= 1) this.phase -= Math.floor(this.phase);
  }
}

/** One RBJ biquad section with independent left and right state. */
class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private readonly z = new Float64Array(4);
  constructor(kind: 'lowshelf' | 'peak' | 'highshelf', sampleRate: number, frequency: number, gainDb: number, q = 0.707) {
    const A = Math.pow(10, gainDb / 40);
    const w0 = TAU * Math.min(frequency, sampleRate * 0.45) / sampleRate;
    const cosw = Math.cos(w0), sinw = Math.sin(w0);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (kind === 'peak') {
      const alpha = sinw / (2 * q);
      b0 = 1 + alpha * A; b1 = -2 * cosw; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cosw; a2 = 1 - alpha / A;
    } else {
      const alpha = sinw / 2 * Math.SQRT2;
      const root = 2 * Math.sqrt(A) * alpha;
      if (kind === 'lowshelf') {
        b0 = A * ((A + 1) - (A - 1) * cosw + root); b1 = 2 * A * ((A - 1) - (A + 1) * cosw); b2 = A * ((A + 1) - (A - 1) * cosw - root);
        a0 = (A + 1) + (A - 1) * cosw + root; a1 = -2 * ((A - 1) + (A + 1) * cosw); a2 = (A + 1) + (A - 1) * cosw - root;
      } else {
        b0 = A * ((A + 1) + (A - 1) * cosw + root); b1 = -2 * A * ((A - 1) + (A + 1) * cosw); b2 = A * ((A + 1) + (A - 1) * cosw - root);
        a0 = (A + 1) - (A - 1) * cosw + root; a1 = 2 * ((A - 1) - (A + 1) * cosw); a2 = (A + 1) - (A - 1) * cosw - root;
      }
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  process(left: Float32Array, right: Float32Array, count: number) {
    const { b0, b1, b2, a1, a2, z } = this;
    let l1 = z[0], l2 = z[1], r1 = z[2], r2 = z[3];
    for (let i = 0; i < count; i++) {
      const x = left[i];
      const y = b0 * x + l1;
      l1 = b1 * x - a1 * y + l2; l2 = b2 * x - a2 * y;
      left[i] = y;
      const xr = right[i];
      const yr = b0 * xr + r1;
      r1 = b1 * xr - a1 * yr + r2; r2 = b2 * xr - a2 * yr;
      right[i] = yr;
    }
    z[0] = l1; z[1] = l2; z[2] = r1; z[3] = r2;
  }
}

/** Three-band EQ for a stereo bus: low shelf, peak, high shelf. Bands at 0 dB are skipped. In place. */
export class Eq {
  private readonly bands: Biquad[] = [];
  constructor(sampleRate: number, settings: { lowGain: number; lowFreq: number; midGain: number; midFreq: number; midQ: number; highGain: number; highFreq: number }) {
    if (settings.lowGain !== 0) this.bands.push(new Biquad('lowshelf', sampleRate, settings.lowFreq, settings.lowGain));
    if (settings.midGain !== 0) this.bands.push(new Biquad('peak', sampleRate, settings.midFreq, settings.midGain, settings.midQ));
    if (settings.highGain !== 0) this.bands.push(new Biquad('highshelf', sampleRate, settings.highFreq, settings.highGain));
  }
  process(left: Float32Array, right: Float32Array, count: number) { for (const band of this.bands) band.process(left, right, count); }
}

/** Feed-forward stereo-linked compressor with a 6 dB soft knee and makeup gain. In place. */
export class Compressor {
  private envelope = 0;
  private readonly attack: number;
  private readonly release: number;
  private readonly makeup: number;
  /** Largest gain reduction so far in dB. */
  maxReductionDb = 0;
  constructor(sampleRate: number, private readonly settings: { threshold: number; ratio: number; attack: number; release: number; makeup: number }) {
    this.attack = exp(-1 / (Math.max(0.0005, settings.attack) * sampleRate));
    this.release = exp(-1 / (Math.max(0.01, settings.release) * sampleRate));
    this.makeup = Math.pow(10, settings.makeup / 20);
  }
  process(left: Float32Array, right: Float32Array, count: number) {
    const { threshold, ratio } = this.settings;
    const knee = 6, slope = 1 - 1 / ratio;
    let envelope = this.envelope, maxReduction = this.maxReductionDb;
    for (let i = 0; i < count; i++) {
      const peak = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      envelope = peak > envelope ? this.attack * envelope + (1 - this.attack) * peak : this.release * envelope + (1 - this.release) * peak;
      const level = envelope > 1e-6 ? 20 * Math.log10(envelope) : -120;
      const over = level - threshold;
      const reduction = over <= -knee / 2 ? 0 : over >= knee / 2 ? over * slope : slope * (over + knee / 2) ** 2 / (2 * knee);
      if (reduction > maxReduction) maxReduction = reduction;
      const gain = Math.pow(10, -reduction / 20) * this.makeup;
      left[i] *= gain; right[i] *= gain;
    }
    this.envelope = envelope; this.maxReductionDb = maxReduction;
  }
}
