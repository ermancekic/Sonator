// Browser-safe effect processors. All state lives in typed arrays and numeric fields; process() never allocates.
import type { BodyMaterial, Master, Patch } from '../types.js';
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
  if (wet > 0.001) reverb = master.reverb.predelay + reverbSeconds(master.reverb.size) * Math.min(1, 1 + 20 * log10(wet) / 60);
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
  /** Holds the input back by the pre-delay; null without one. */
  private readonly held: Float32Array | null;
  private heldIndex = 0;

  constructor(sampleRate: number, settings: Master['reverb']) {
    const scale = sampleRate / 44100;
    const predelay = Math.round(settings.predelay * sampleRate);
    this.held = predelay > 0 ? new Float32Array(predelay) : null;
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
    const { held } = this;
    for (let i = 0; i < count; i++) {
      let x = input[i] * 0.015;
      if (held) {
        const late = held[this.heldIndex];
        held[this.heldIndex] = x;
        this.heldIndex = this.heldIndex + 1 === held.length ? 0 : this.heldIndex + 1;
        x = late;
      }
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

// ---------------------------------------------------------------------------------------------------------------------
// Oversampled curves: drive types and the master clipper
// ---------------------------------------------------------------------------------------------------------------------

const OVERSAMPLING = 4;
const FIR_TAPS = 49;
/**
 * Kaiser-windowed low-pass just below the base Nyquist, used to go up to four times the sample rate and back. Its odd
 * length makes the delay of both passes together a whole number of frames.
 */
const FIR = (() => {
  const taps = new Float64Array(FIR_TAPS);
  const bessel = (x: number) => { let sum = 1, term = 1; for (let k = 1; k < 30; k++) { term *= (x / (2 * k)) ** 2; sum += term; } return sum; };
  const middle = (FIR_TAPS - 1) / 2, beta = 6, cutoff = 0.46 / OVERSAMPLING;
  let total = 0;
  for (let i = 0; i < FIR_TAPS; i++) {
    const t = i - middle;
    const sinc = t === 0 ? 2 * cutoff : Math.sin(TAU * cutoff * t) / (Math.PI * t);
    taps[i] = sinc * bessel(beta * Math.sqrt(1 - (t / middle) ** 2)) / bessel(beta);
    total += taps[i];
  }
  for (let i = 0; i < FIR_TAPS; i++) taps[i] /= total;
  return taps;
})();
/** Frames an oversampled stage delays its signal. */
export const OVERSAMPLE_LATENCY = (FIR_TAPS - 1) / OVERSAMPLING;

const CURVE = { tube: 0, hard: 1, fold: 2, clip: 3 } as const;
const TUBE_BIAS = 0.35;
const CLIP_KNEE = 0.6;

/**
 * A memoryless curve run at four times the sample rate, so the harmonics it adds do not fold back into the audible
 * range as aliasing. Mono, in place; the output lags by OVERSAMPLE_LATENCY frames.
 */
class Oversampled {
  private readonly input = new Float64Array(16);
  private readonly high = new Float64Array(64);
  private inIndex = 0;
  private highIndex = 0;
  constructor(private readonly curve: number, private readonly pre: number, private readonly post: number) {}

  process(buffer: Float32Array, count: number) {
    const { input, high, curve, pre, post } = this;
    let { inIndex, highIndex } = this;
    for (let i = 0; i < count; i++) {
      input[inIndex] = buffer[i];
      for (let phase = 0; phase < OVERSAMPLING; phase++) {
        let sum = 0;
        for (let tap = phase, back = 0; tap < FIR_TAPS; tap += OVERSAMPLING, back++) sum += FIR[tap] * input[(inIndex - back) & 15];
        const x = sum * OVERSAMPLING * pre;
        let y: number;
        if (curve === 0) y = tanh(x + TUBE_BIAS) - tanh(TUBE_BIAS);
        else if (curve === 1) y = x > 1 ? 1 : x < -1 ? -1 : x;
        else if (curve === 2) y = sin(x * Math.PI / 2);
        else {
          const size = x < 0 ? -x : x;
          y = size <= CLIP_KNEE ? x : (x < 0 ? -1 : 1) * (CLIP_KNEE + (1 - CLIP_KNEE) * tanh((size - CLIP_KNEE) / (1 - CLIP_KNEE)));
        }
        high[(highIndex + phase) & 63] = y * post;
      }
      let out = 0;
      for (let tap = 0; tap < FIR_TAPS; tap++) out += FIR[tap] * high[(highIndex - tap) & 63];
      buffer[i] = out;
      inIndex = (inIndex + 1) & 15; highIndex = (highIndex + OVERSAMPLING) & 63;
    }
    this.inIndex = inIndex; this.highIndex = highIndex;
  }
}

/**
 * The oversampled drive types. tube: an offset tanh, so the two half-waves saturate differently (even harmonics);
 * hard: flat clipping; fold: the wave folds back on itself. The pre-gain follows the same law as the soft drive.
 * Mono, in place; the output lags by OVERSAMPLE_LATENCY frames.
 */
export class Drive {
  private readonly stage: Oversampled;
  private readonly blockDc: number;
  private dcIn = 0;
  private dcOut = 0;
  constructor(sampleRate: number, type: 'tube' | 'hard' | 'fold', amount: number) {
    const pre = 1 + amount * 11;
    // The tube keeps a full-scale peak at full scale on its larger half-wave.
    this.stage = new Oversampled(CURVE[type], pre, type === 'tube' ? 1 / (tanh(pre - TUBE_BIAS) + tanh(TUBE_BIAS)) : 1);
    // The tube's uneven halves shift the signal off centre while it sounds; a 10 Hz high-pass takes that out.
    this.blockDc = type === 'tube' ? 1 - TAU * 10 / sampleRate : 0;
  }
  process(buffer: Float32Array, count: number) {
    this.stage.process(buffer, count);
    if (this.blockDc === 0) return;
    let { dcIn, dcOut } = this;
    for (let i = 0; i < count; i++) {
      const x = buffer[i];
      dcOut = x - dcIn + this.blockDc * dcOut;
      dcIn = x;
      buffer[i] = dcOut;
    }
    this.dcIn = dcIn; this.dcOut = dcOut;
  }
}

/**
 * Master clipper: pushes the mix by driveDb into a soft knee that ends at the limiter ceiling, so peaks are shaved
 * instead of turned down and the mix gets louder without pumping. Stereo, in place; lags by `latency` frames.
 */
export class Clipper {
  readonly latency = OVERSAMPLE_LATENCY;
  private readonly left: Oversampled;
  private readonly right: Oversampled;
  constructor(driveDb: number) {
    const pre = Math.pow(10, driveDb / 20) / LIMITER_CEILING;
    this.left = new Oversampled(CURVE.clip, pre, LIMITER_CEILING);
    this.right = new Oversampled(CURVE.clip, pre, LIMITER_CEILING);
  }
  process(left: Float32Array, right: Float32Array, count: number) { this.left.process(left, count); this.right.process(right, count); }
}

/** Fourth-order Butterworth low-pass (24 dB per octave) after drive and bit reduction. Mono, in place. */
export class Tone {
  private readonly g: number;
  private readonly state = new Float64Array(4);
  constructor(sampleRate: number, cutoff: number) { this.g = Math.tan(Math.PI * Math.min(cutoff, sampleRate * 0.45) / sampleRate); }
  process(buffer: Float32Array, count: number) {
    const { g, state } = this;
    for (let section = 0; section < 2; section++) {
      const k = section === 0 ? 1.8478 : 0.7654;
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      let ic1 = state[section * 2], ic2 = state[section * 2 + 1];
      for (let i = 0; i < count; i++) {
        const v3 = buffer[i] - ic2;
        const v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
        ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
        buffer[i] = v2;
      }
      state[section * 2] = ic1; state[section * 2 + 1] = ic2;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Resonating body
// ---------------------------------------------------------------------------------------------------------------------

const BODY_MODES = 8;
/**
 * Partials of each material as multiples of the lowest one, and how much faster the upper ones die (the exponent of
 * their ratio). Wood and metal bars share their partials; the damping tells them apart.
 */
const MATERIALS: Record<BodyMaterial, { ratios: number[]; damping: number }> = {
  wood: { ratios: [1, 2.76, 5.4, 8.93, 13.34, 18.64], damping: 1.3 },
  metal: { ratios: [1, 1.58, 2.5, 2.76, 4, 5.4, 6.5, 8.93], damping: 0.2 },
  glass: { ratios: [1, 2.83, 5.43, 8.77, 12.87, 17.7], damping: 0.35 },
  skin: { ratios: [1, 1.594, 2.136, 2.296, 2.653, 2.918, 3.156, 3.501], damping: 0.8 },
  tube: { ratios: [1, 3, 5, 7, 9, 11, 13, 15], damping: 0.7 },
  string: { ratios: [1, 2, 3, 4, 5, 6, 7, 8], damping: 0.6 },
};

/**
 * A bank of tuned resonators that the voices excite, like a struck or blown object: a noise burst or click turns
 * into a knock, clang or ping. Every partial keeps the power of white noise it is fed, so the dry and the ringing
 * part compare in level. Mono, in place.
 */
export class Body {
  private readonly ratios: number[];
  private readonly damping: number;
  private readonly gain = new Float64Array(BODY_MODES);
  private readonly feed = new Float64Array(BODY_MODES);
  private readonly a1 = new Float64Array(BODY_MODES);
  private readonly a2 = new Float64Array(BODY_MODES);
  private readonly y1 = new Float64Array(BODY_MODES);
  private readonly y2 = new Float64Array(BODY_MODES);
  private tuned = NaN;
  /** Frames the body keeps ringing after its input stops. */
  readonly tail: number;

  constructor(private readonly sampleRate: number, private readonly settings: Patch['body']) {
    const material = MATERIALS[settings.material];
    this.ratios = material.ratios; this.damping = material.damping;
    this.tail = Math.ceil(settings.decay * sampleRate);
    this.tune(60);
  }

  /** Moves the partials to the note the body follows (no change without key tracking). */
  tune(pitch: number) {
    const { settings, sampleRate, ratios } = this;
    const base = settings.freq * Math.pow(2, settings.keyTrack * (pitch - 60) / 12);
    if (base === this.tuned) return;
    this.tuned = base;
    let power = 0;
    for (let mode = 0; mode < BODY_MODES; mode++) {
      const ratio = ratios[mode] ?? 0, frequency = base * ratio;
      if (ratio === 0 || frequency >= sampleRate * 0.45) { this.feed[mode] = 0; this.gain[mode] = 0; this.a1[mode] = 0; this.a2[mode] = 0; continue; }
      const ring = Math.max(0.004, settings.decay * Math.pow(ratio, -this.damping));
      const r = exp(-6.91 / (ring * sampleRate)), w = TAU * frequency / sampleRate;
      const level = Math.pow(ratio, -2 * (1 - settings.tone));
      this.gain[mode] = level; power += level * level;
      this.feed[mode] = level * sin(w) * Math.sqrt(2 * (1 - r * r));
      this.a1[mode] = 2 * r * Math.cos(w); this.a2[mode] = -r * r;
    }
    const scale = power > 0 ? 1 / Math.sqrt(power) : 0;
    for (let mode = 0; mode < BODY_MODES; mode++) this.feed[mode] *= scale;
  }

  process(buffer: Float32Array, count: number) {
    const { feed, a1, a2, y1, y2 } = this;
    const wet = this.settings.mix, dry = 1 - wet;
    for (let i = 0; i < count; i++) {
      const x = buffer[i];
      let ring = 0;
      for (let mode = 0; mode < BODY_MODES; mode++) {
        const y = feed[mode] * x + a1[mode] * y1[mode] + a2[mode] * y2[mode];
        y2[mode] = y1[mode]; y1[mode] = y;
        ring += y;
      }
      // A steady tone that sits on a partial builds up without end; beyond +12 dB the ring saturates.
      buffer[i] = x * dry + 4 * tanh(ring * 0.25) * wet;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Hall reverb
// ---------------------------------------------------------------------------------------------------------------------

/** Delay lengths and output taps of Dattorro's plate (J. Audio Eng. Soc. 45, 1997) in samples at its 29761 Hz. */
const HALL_RATE = 29761;
const HALL_DIFFUSERS = [142, 107, 379, 277];
const HALL_DIFFUSION = [0.75, 0.75, 0.625, 0.625];
/** Per side: modulated allpass, first delay, second allpass, second delay. */
const HALL_TANK = [[672, 4453, 1800, 3720], [908, 4217, 2656, 3163]];
/** Seconds one side of the tank takes at size 1; the signal is scaled by decay twice on the way. */
const HALL_SIDE_SECONDS = (672 + 4453 + 1800 + 3720 + 908 + 4217 + 2656 + 3163) / 2 / HALL_RATE;
const HALL_EXCURSION = 12;
/** Early reflections: times in milliseconds at size 1 and gains, left then right. */
const HALL_EARLY = [
  [[3.1, 0.9], [11.3, -0.7], [17.9, 0.62], [26.7, -0.5], [38.3, 0.42], [51.1, 0.34], [63.7, -0.27], [79.9, 0.2]],
  [[4.7, -0.85], [8.9, 0.72], [20.3, 0.6], [30.1, 0.48], [35.9, -0.4], [55.3, 0.33], [68.9, 0.25], [85.1, -0.19]],
];
const HALL_EARLY_LEVEL = 0.35;
/** Brings the hall to the loudness of the classic reverb at the same level and a medium size. */
const HALL_WET = 0.88;
/** How much the room's dimensions grow with size: 0.6 (a small room) to 1.4 (a large hall). */
const hallScale = (size: number) => 0.6 + 0.8 * size;

/**
 * Hall reverb: a pre-delay, early reflections from a tapped delay and a late tail from a tank of two cross-fed sides
 * with modulated allpasses, which stays dense and free of the metallic ring of plain combs. Size sets the same decay
 * time as the classic reverb. Mono in, stereo out.
 */
export class HallReverb {
  readonly level: number;
  /** Seconds until the tail has decayed by 60 dB. */
  readonly rt60: number;
  private readonly line: Float32Array;
  private readonly mask: number;
  private write = 0;
  private readonly predelay: number;
  private readonly earlyTap = new Int32Array(16);
  private readonly earlyGain = new Float64Array(16);
  private readonly diffusers: Float32Array[] = [];
  private readonly diffuserIndex = new Int32Array(4);
  /** Per side: allpass 1, delay 1, allpass 2, delay 2. */
  private readonly tank: Float32Array[] = [];
  private readonly tankIndex = new Int32Array(8);
  private readonly allpassLength = new Float64Array(2);
  private readonly taps = new Int32Array(14);
  private readonly lowpass = new Float64Array(2);
  private readonly cross = new Float64Array(2);
  private readonly decay: number;
  private readonly damp: number;
  private readonly diffusion2: number;
  private readonly excursion: number;
  private phase = 0;
  private readonly phaseInc: number;

  constructor(sampleRate: number, settings: Master['reverb']) {
    const scale = hallScale(settings.size), k = sampleRate / HALL_RATE * scale;
    this.level = settings.level;
    this.rt60 = reverbSeconds(settings.size);
    this.decay = Math.min(0.97, Math.pow(10, -1.5 * HALL_SIDE_SECONDS * scale / this.rt60));
    this.diffusion2 = Math.min(0.5, Math.max(0.25, this.decay + 0.15));
    // Damping moves the low-pass in the tank from 16 kHz down to 2 kHz.
    this.damp = exp(-TAU * Math.min(sampleRate * 0.45, 16000 * Math.pow(0.125, settings.damp)) / sampleRate);
    this.predelay = Math.round(settings.predelay * sampleRate);
    let size = 1;
    while (size < this.predelay + 0.13 * hallScale(1) * sampleRate + 2) size <<= 1;
    this.line = new Float32Array(size); this.mask = size - 1;
    HALL_EARLY.forEach((side, sideIndex) => side.forEach(([ms, gain], index) => {
      this.earlyTap[sideIndex * 8 + index] = this.predelay + Math.max(1, Math.round(ms / 1000 * scale * sampleRate));
      this.earlyGain[sideIndex * 8 + index] = gain * HALL_EARLY_LEVEL;
    }));
    for (const length of HALL_DIFFUSERS) this.diffusers.push(new Float32Array(Math.max(2, Math.round(length * sampleRate / HALL_RATE))));
    this.excursion = HALL_EXCURSION * sampleRate / HALL_RATE;
    HALL_TANK.forEach((side, sideIndex) => side.forEach((length, index) => {
      const frames = Math.max(4, Math.round(length * k));
      // The modulated allpass reads up to the excursion beyond its length.
      this.tank.push(new Float32Array(index === 0 ? frames + Math.ceil(this.excursion) + 2 : frames));
      if (index === 0) this.allpassLength[sideIndex] = frames;
    }));
    // Output taps, in the order process() reads them: seven for the left channel, seven for the right.
    const tap = (line: number, at: number) => Math.min(this.tank[line].length - 1, Math.max(1, Math.round(at * k)));
    [[5, 266], [5, 2974], [6, 1913], [7, 1996], [1, 1990], [2, 187], [3, 1066], [1, 353], [1, 3627], [2, 1228], [3, 2673], [5, 2111], [6, 335], [7, 121]]
      .forEach(([line, at], index) => { this.taps[index] = tap(line, at); });
    this.phaseInc = 0.6 / sampleRate;
  }

  /** What a tank line held taps[tap] frames ago. */
  private tap(which: number, tap: number): number {
    const buffer = this.tank[which];
    let at = this.tankIndex[which] - this.taps[tap];
    if (at < 0) at += buffer.length;
    return buffer[at];
  }

  /** Adds the wet signal for count mono input samples to left/right. */
  process(input: Float32Array, left: Float32Array, right: Float32Array, count: number) {
    const { line, mask, predelay, earlyTap, earlyGain, diffusers, diffuserIndex, tank, tankIndex, lowpass, cross, decay, damp, diffusion2, excursion } = this;
    const wet = this.level * HALL_WET;
    let { write, phase } = this;
    for (let i = 0; i < count; i++) {
      line[write] = input[i];
      let earlyL = 0, earlyR = 0;
      for (let tap = 0; tap < 8; tap++) {
        earlyL += line[(write - earlyTap[tap]) & mask] * earlyGain[tap];
        earlyR += line[(write - earlyTap[tap + 8]) & mask] * earlyGain[tap + 8];
      }
      // Four allpasses smear the input before it enters the tank.
      let x: number = line[(write - predelay) & mask];
      for (let stage = 0; stage < 4; stage++) {
        const buffer = diffusers[stage], index = diffuserIndex[stage], g = HALL_DIFFUSION[stage];
        const delayed = buffer[index];
        const feed = x - g * delayed;
        buffer[index] = feed;
        diffuserIndex[stage] = index + 1 === buffer.length ? 0 : index + 1;
        x = delayed + g * feed;
      }
      const crossL = cross[1], crossR = cross[0];
      for (let side = 0; side < 2; side++) {
        const base = side * 4;
        // Allpass 1: its length sways by a few samples, which keeps the tail from ringing on fixed frequencies.
        let buffer = tank[base], index = tankIndex[base], length = buffer.length;
        const sway = this.allpassLength[side] + excursion * (1 + sin(TAU * (phase + side * 0.25))) * 0.5;
        let position = index - sway; if (position < 0) position += length;
        const whole = Math.floor(position), frac = position - whole;
        const a = buffer[whole >= length ? whole - length : whole], b = buffer[whole + 1 >= length ? whole + 1 - length : whole + 1];
        let delayed = a + (b - a) * frac;
        let feed = x + decay * (side === 0 ? crossL : crossR) + 0.7 * delayed;
        buffer[index] = feed;
        tankIndex[base] = index + 1 === length ? 0 : index + 1;
        let y = delayed - 0.7 * feed;
        // Delay 1, then the damping low-pass and the decay.
        buffer = tank[base + 1]; index = tankIndex[base + 1];
        delayed = buffer[index]; buffer[index] = y;
        tankIndex[base + 1] = index + 1 === buffer.length ? 0 : index + 1;
        lowpass[side] = delayed * (1 - damp) + lowpass[side] * damp;
        y = lowpass[side] * decay;
        // Allpass 2.
        buffer = tank[base + 2]; index = tankIndex[base + 2];
        delayed = buffer[index];
        feed = y - diffusion2 * delayed;
        buffer[index] = feed;
        tankIndex[base + 2] = index + 1 === buffer.length ? 0 : index + 1;
        y = delayed + diffusion2 * feed;
        // Delay 2 feeds the other side.
        buffer = tank[base + 3]; index = tankIndex[base + 3];
        cross[side] = buffer[index]; buffer[index] = y;
        tankIndex[base + 3] = index + 1 === buffer.length ? 0 : index + 1;
      }
      const lateL = this.tap(5, 0) + this.tap(5, 1) - this.tap(6, 2) + this.tap(7, 3) - this.tap(1, 4) - this.tap(2, 5) - this.tap(3, 6);
      const lateR = this.tap(1, 7) + this.tap(1, 8) - this.tap(2, 9) + this.tap(3, 10) - this.tap(5, 11) - this.tap(6, 12) - this.tap(7, 13);
      left[i] += (lateL * 0.6 + earlyL) * wet;
      right[i] += (lateR * 0.6 + earlyR) * wet;
      write = (write + 1) & mask;
      phase += this.phaseInc; if (phase >= 1) phase -= 1;
    }
    this.write = write; this.phase = phase;
  }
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
