import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import * as schema from '../src/contracts.js';
import { analyzeAudio, integratedLoudness } from '../src/dsp/analyze.js';
import { HallReverb, LIMITER_CEILING, Reverb, reverbSeconds } from '../src/dsp/effects.js';
import { createRng } from '../src/dsp/math.js';
import { createSfxRenderer, createSongRenderer, renderAll, sfxSeconds } from '../src/dsp/render.js';
import { applyOperations, createDocument, migrateDocument, validateDocument } from '../src/engine.js';
import { IDIOMS } from '../src/idioms.js';
import { MIX_PRESET_NAMES, MIX_PRESETS, mixPresetBalance, mixPresetOperations } from '../src/mix-presets.js';
import { PATCH_PARAMS, defaultPatch, makePatch, mutatePatch, paramSpec, patchProblems } from '../src/patch.js';
import { DEFAULT_MASTER, DRUM_KITS, generateSfx, INSTRUMENTS, PROFILE_PRESETS } from '../src/presets.js';
import type { Master, MusicDocument, Operation, SfxDocument, TrackRole } from '../src/types.js';
import { MASTER_LABELS, MASTER_SLIDERS, masterOperation, type MasterPath } from '../web/mix-helpers.js';
import { formatParam } from '../web/patch-helpers.js';
import { render, testLayer, testSound } from './helpers.js';
import { legacySong, legacySound } from './legacy-fixtures.js';

const RATE = 44100;
type PatchOverrides = NonNullable<Parameters<typeof makePatch>[0]>;
const at = (seconds: number) => Math.round(seconds * RATE);
const rms = (signal: Float32Array, from = 0, to = signal.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += signal[i] * signal[i];
  return Math.sqrt(sum / Math.max(1, to - from));
};
const peak = (signal: Float32Array, from = 0, to = signal.length) => {
  let top = 0;
  for (let i = from; i < to; i++) top = Math.max(top, Math.abs(signal[i]));
  return top;
};
const db = (ratio: number) => 20 * Math.log10(Math.max(ratio, 1e-12));
/** Amplitude of one frequency in a stretch of a signal (Hann-windowed correlation). */
function partial(signal: Float32Array, hz: number, from = at(0.1), to = at(0.3)): number {
  let re = 0, im = 0, weight = 0;
  for (let i = from; i < to; i++) {
    const window = 0.5 - 0.5 * Math.cos(2 * Math.PI * (i - from) / (to - from));
    re += signal[i] * window * Math.cos(2 * Math.PI * hz * i / RATE); im += signal[i] * window * Math.sin(2 * Math.PI * hz * i / RATE); weight += window;
  }
  return 2 * Math.hypot(re, im) / weight;
}
const equal = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((value, index) => value === b[index]);
const pitchOf = (hz: number) => 69 + 12 * Math.log2(hz / 440);
const note = (patch: PatchOverrides, layer: Parameters<typeof testLayer>[1] = {}, master: Partial<Master> = {}, seed = 1) => {
  const doc = { ...testSound([testLayer(patch, layer)], master), seed };
  return render(doc).left;
};
const measured = (signal: Float32Array) => analyzeAudio(signal, signal, RATE, { kind: 'sfx' });
/** A few milliseconds of noise: what sets a body ringing. */
const strike = (body: NonNullable<PatchOverrides['body']>, extra: PatchOverrides = {}): PatchOverrides =>
  ({ osc1: { wave: 'noise', level: 1 }, amp: { attack: 0, decay: 0.005, sustain: 0, release: 0.005 }, body: { mix: 1, freq: 400, decay: 0.4, tone: 0.6, ...body }, ...extra });
const hash = (audio: { left: Float32Array; right: Float32Array }) => createHash('sha1')
  .update(Buffer.from(audio.left.buffer, audio.left.byteOffset, audio.left.byteLength)).update(Buffer.from(audio.right.buffer, audio.right.byteOffset, audio.right.byteLength)).digest('hex');

describe('drive types and tone filter', () => {
  // A 3 kHz sine at full drive: its harmonics above 22 kHz fold back to 17.1, 11.1 and 5.1 kHz unless the stage is oversampled.
  const driven = (driveType: 'soft' | 'tube' | 'hard' | 'fold') => note({ fx: { drive: 1, driveType } }, { pitch: pitchOf(3000), length: 0.4 });
  const aliasing = (signal: Float32Array) => Math.max(partial(signal, 17100), partial(signal, 11100), partial(signal, 5100));

  it('keeps the oversampled types clear of the aliasing a plain curve folds back', () => {
    const plain = aliasing(driven('soft'));
    expect(db(plain)).toBeGreaterThan(-30);
    expect(db(aliasing(driven('hard')) / plain)).toBeLessThan(-40);
    expect(db(aliasing(driven('tube')) / plain)).toBeLessThan(-40);
    expect(db(aliasing(driven('fold')) / plain)).toBeLessThan(-30);
  });
  it('gives each type its character', () => {
    const soft = driven('soft'), tube = driven('tube'), hard = driven('hard'), fold = driven('fold');
    // The tube's two half-waves differ, which adds the octave; the signal stays centred all the same.
    expect(partial(soft, 6000)).toBeLessThan(1e-6);
    expect(db(partial(tube, 6000))).toBeGreaterThan(-40);
    let sum = 0;
    for (let i = at(0.1); i < at(0.3); i++) sum += tube[i];
    expect(Math.abs(sum / at(0.2))).toBeLessThan(0.005);
    // Hard clipping holds a full-scale wave at full scale and flattens it towards a square.
    expect(peak(hard, at(0.1), at(0.3))).toBeGreaterThan(0.95);
    expect(peak(hard, at(0.1), at(0.3))).toBeLessThan(1.2);
    expect(rms(hard, at(0.1), at(0.3))).toBeGreaterThan(0.9);
    // Folding turns the wave over several times: most of what it adds lies above the audible range and is filtered out.
    expect(rms(fold, at(0.1), at(0.3))).toBeLessThan(rms(hard, at(0.1), at(0.3)) * 0.5);
    expect(peak(fold)).toBeLessThan(1.5);
  });
  it('raises a quiet note with every type, as the soft drive does', () => {
    const quiet = rms(note({}, { pitch: 45, velocity: 40, length: 0.3 }), at(0.05), at(0.25));
    for (const driveType of ['soft', 'tube', 'hard', 'fold'] as const) {
      expect(rms(note({ fx: { drive: 0.6, driveType } }, { pitch: 45, velocity: 40, length: 0.3 }), at(0.05), at(0.25)), driveType).toBeGreaterThan(quiet * 2);
    }
  });
  it('cuts what lies above the tone frequency after the drive', () => {
    const open = measured(note({ osc1: { wave: 'noise', level: 1 } }));
    const closed = measured(note({ osc1: { wave: 'noise', level: 1 }, fx: { tone: 1000 } }));
    const rumble = measured(note({ osc1: { wave: 'noise', level: 1 }, fx: { tone: 150 } }));
    // Bands: sub, bass, low-mid, mid, high-mid, high.
    expect(closed.spectrum.bandsDb[5]).toBeLessThan(open.spectrum.bandsDb[5] - 60);
    expect(closed.spectrum.bandsDb[2]).toBeGreaterThan(open.spectrum.bandsDb[2] - 1);
    expect(rumble.spectrum.centroidHz).toBeLessThan(200);
    expect(rumble.spectrum.bandsDb[3]).toBeLessThan(open.spectrum.bandsDb[3] - 40);
    // 20000 is off: the filter is not in the path at all.
    expect(equal(note({ fx: { tone: 20000 } }), note({}))).toBe(true);
  });
});

describe('resonating body', () => {
  it('rings every material on its own partials', () => {
    const ring = (material: 'wood' | 'metal' | 'glass' | 'skin' | 'tube' | 'string') => note(strike({ material }), { length: 0.01 });
    const level = (signal: Float32Array, hz: number) => partial(signal, hz, at(0.01), at(0.1));
    for (const material of ['wood', 'metal', 'glass', 'skin', 'tube', 'string'] as const) {
      const signal = ring(material);
      expect(db(level(signal, 400)), material).toBeGreaterThan(-45);
      // The lowest partial stands clear of the gap below it.
      expect(level(signal, 400), material).toBeGreaterThan(level(signal, 250) * 10);
    }
    // A string has every harmonic, a closed tube only the odd ones.
    expect(level(ring('string'), 800)).toBeGreaterThan(level(ring('tube'), 800) * 10);
    expect(level(ring('tube'), 1200)).toBeGreaterThan(level(ring('tube'), 800) * 10);
    // Bars and glasses ring on partials that are no harmonics: 2.76 and 2.83 times the lowest.
    expect(level(ring('wood'), 1104)).toBeGreaterThan(level(ring('wood'), 800) * 5);
    expect(level(ring('glass'), 1132)).toBeGreaterThan(level(ring('glass'), 800) * 10);
    // Wood damps its upper partials much harder than metal.
    expect(db(level(ring('wood'), 2160) / level(ring('wood'), 400))).toBeLessThan(db(level(ring('metal'), 2160) / level(ring('metal'), 400)) - 15);
  });
  it('rings for its decay time and the render waits for it', () => {
    const short = testSound([testLayer(strike({ material: 'metal', decay: 0.1 }), { length: 0.01 })]);
    const long = testSound([testLayer(strike({ material: 'metal', decay: 0.8 }), { length: 0.01 })]);
    expect(sfxSeconds(long)).toBeGreaterThan(sfxSeconds(short) + 0.5);
    const a = render(short).left, b = render(long).left;
    expect(Math.abs(a.length / RATE - sfxSeconds(short))).toBeLessThan(0.001);
    expect(rms(b, at(0.3), at(0.4))).toBeGreaterThan(1e-3);
    // By its decay time the lowest partial has dropped by 60 dB; at half of it by about 30 dB.
    expect(db(rms(b, at(0.4), at(0.45)) / rms(b, at(0.01), at(0.06)))).toBeLessThan(-20);
    expect(db(rms(b, at(0.4), at(0.45)) / rms(b, at(0.01), at(0.06)))).toBeGreaterThan(-45);
    expect(Math.abs(b[b.length - 1])).toBeLessThan(1e-3);
  });
  it('follows the note with key tracking and stays put without it', () => {
    const body = { material: 'string' as const, freq: 261.63, decay: 0.8, tone: 0.7 };
    const tracked = note(strike({ ...body, keyTrack: 1 }), { pitch: 72, length: 0.01 });
    const fixed = note(strike(body), { pitch: 72, length: 0.01 });
    const level = (signal: Float32Array, hz: number) => partial(signal, hz, at(0.02), at(0.3));
    expect(level(tracked, 523.25)).toBeGreaterThan(level(tracked, 261.63) * 10);
    expect(level(fixed, 261.63)).toBeGreaterThan(level(fixed, 392) * 10);
  });
  it('keeps the power of noise, stays bounded on a steady tone and is absent at mix 0', () => {
    const dry = note({ osc1: { wave: 'noise', level: 1 } });
    const wet = note({ osc1: { wave: 'noise', level: 1 }, body: { material: 'metal', mix: 1, freq: 300, decay: 0.3, tone: 1 } });
    expect(Math.abs(db(rms(wet, at(0.1), at(0.4)) / rms(dry, at(0.1), at(0.4))))).toBeLessThan(2);
    // A sine exactly on a partial with a long ring would build up without end.
    const steady = note({ body: { material: 'string', mix: 1, freq: 440, decay: 3, tone: 1 } }, { length: 1.5 });
    expect(peak(steady)).toBeGreaterThan(2);
    expect(peak(steady)).toBeLessThanOrEqual(4);
    expect(equal(note({ body: { material: 'glass', mix: 0, freq: 2000, decay: 2, tone: 1, keyTrack: 1 } }), note({}))).toBe(true);
  });
});

describe('unison', () => {
  const saw = (unison: PatchOverrides['unison'], seed = 1) => note({ osc1: { wave: 'saw', level: 1 }, ...(unison ? { unison } : {}) }, { pitch: 57, length: 1 }, {}, seed);
  it('leaves a single voice exactly as it was', () => {
    expect(equal(saw({ voices: 1, detune: 80 }), saw(undefined))).toBe(true);
  });
  it('stacks detuned copies that beat, at the loudness of one', () => {
    const one = saw(undefined), seven = saw({ voices: 7, detune: 30 });
    expect(Math.abs(db(rms(seven, at(0.1), at(0.9)) / rms(one, at(0.1), at(0.9))))).toBeLessThan(3);
    const windows = Array.from({ length: 8 }, (_, i) => db(rms(seven, at(0.1 + i * 0.1), at(0.2 + i * 0.1))));
    expect(Math.max(...windows) - Math.min(...windows)).toBeGreaterThan(1.5);
    const steady = Array.from({ length: 8 }, (_, i) => db(rms(one, at(0.1 + i * 0.1), at(0.2 + i * 0.1))));
    expect(Math.max(...steady) - Math.min(...steady)).toBeLessThan(0.2);
    // The copies sit around the note: the pitch reads as the note itself.
    expect(Math.abs(measured(seven).sfx!.pitch.startHz! / 220 - 1)).toBeLessThan(0.02);
  });
  it('seeds the phases of the copies per note', () => {
    expect(equal(saw({ voices: 5, detune: 25 }, 3), saw({ voices: 5, detune: 25 }, 3))).toBe(true);
    expect(equal(saw({ voices: 5, detune: 25 }, 3), saw({ voices: 5, detune: 25 }, 4))).toBe(false);
  });
  it('stacks osc2 as well, but keeps it one clean wave as an FM modulator', () => {
    const both = note({ osc1: { wave: 'sine', level: 0 }, osc2: { wave: 'saw', level: 1 }, unison: { voices: 5, detune: 30 } }, { pitch: 57, length: 1 });
    const windows = Array.from({ length: 8 }, (_, i) => db(rms(both, at(0.1 + i * 0.1), at(0.2 + i * 0.1))));
    expect(Math.max(...windows) - Math.min(...windows)).toBeGreaterThan(1.5);
    const fm = note({ osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 12 }, fm: 2, unison: { voices: 5, detune: 30 } }, { pitch: 57, length: 0.5 });
    expect(peak(fm)).toBeGreaterThan(0.5);
    expect(peak(fm)).toBeLessThan(3);
  });
});

describe('variation between notes', () => {
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
  it('renders every note alike without it', () => {
    expect(equal(note({ osc1: { wave: 'saw', level: 1 } }, {}, {}, 1), note({ osc1: { wave: 'saw', level: 1 } }, {}, {}, 2))).toBe(true);
  });
  it('varies level, pitch, tone, length and start phase within their ranges', () => {
    const base = peak(note({}));
    const levels = seeds.map(seed => db(peak(note({ vary: { level: 6 } }, {}, {}, seed)) / base));
    expect(Math.max(...levels)).toBeLessThanOrEqual(0.01);
    expect(Math.min(...levels)).toBeGreaterThanOrEqual(-6.01);
    expect(Math.max(...levels) - Math.min(...levels)).toBeGreaterThan(2);

    const cents = seeds.map(seed => 1200 * Math.log2(measured(note({ vary: { pitch: 40 } }, {}, {}, seed)).sfx!.pitch.startHz! / 440));
    expect(Math.max(...cents.map(Math.abs))).toBeLessThanOrEqual(41);
    expect(Math.max(...cents) - Math.min(...cents)).toBeGreaterThan(15);

    const tones = seeds.map(seed => measured(note({ osc1: { wave: 'saw', level: 1 }, filter: { type: 'lp', cutoff: 1500 }, vary: { tone: 18 } }, { pitch: 57 }, {}, seed)).spectrum.centroidHz);
    expect(Math.max(...tones) / Math.min(...tones)).toBeGreaterThan(1.3);

    const percussive = { amp: { attack: 0, decay: 0.2, sustain: 0, release: 0.2 } };
    const tails = seeds.map(seed => rms(note({ ...percussive, vary: { time: 0.5 } }, { length: 0.5 }, {}, seed), at(0.15), at(0.2)));
    expect(Math.max(...tails) / Math.min(...tails)).toBeGreaterThan(1.5);

    const starts = seeds.map(seed => note({ vary: { phase: 1 } }, {}, {}, seed)[0]);
    expect(new Set(starts.map(value => value.toFixed(3))).size).toBeGreaterThan(4);
    expect(note({})[0]).toBe(0);
  });
  it('waits for the longest a varied note can ring and still ends in silence', () => {
    const percussive = { amp: { attack: 0, decay: 0.3, sustain: 0, release: 0.3 } };
    const plain = testSound([testLayer(percussive, { length: 1 })]), varied = testSound([testLayer({ ...percussive, vary: { time: 0.5 } }, { length: 1 })]);
    expect(sfxSeconds(varied)).toBeGreaterThan(sfxSeconds(plain) * 1.3);
    for (const seed of seeds) { const audio = render({ ...varied, seed }).left; expect(Math.abs(audio[audio.length - 1]), `seed ${seed}`).toBeLessThan(1e-3); }
  });
  it('makes soft notes darker with velocity tone', () => {
    const centroid = (velocity: number, track: number) => measured(note({ osc1: { wave: 'saw', level: 1 }, filter: { type: 'lp', cutoff: 800, velocity: track } }, { pitch: 57, velocity })).spectrum.centroidHz;
    expect(centroid(30, 24)).toBeLessThan(centroid(127, 24) * 0.85);
    expect(Math.abs(centroid(30, 0) / centroid(127, 0) - 1)).toBeLessThan(0.02);
    // A full-velocity note is the sound as designed.
    expect(equal(note({ filter: { type: 'lp', cutoff: 800, velocity: 24 } }, { velocity: 127 }), note({ filter: { type: 'lp', cutoff: 800 } }, { velocity: 127 }))).toBe(true);
  });
});

describe('reverbs', () => {
  /** Feeds 20 ms of noise through a reverb and measures what comes back. */
  function tail(make: () => Reverb | HallReverb, seconds: number) {
    const reverb = make(), frames = at(seconds);
    const input = new Float32Array(frames), left = new Float32Array(frames), right = new Float32Array(frames);
    const random = createRng(7);
    for (let i = 0; i < at(0.02); i++) input[i] = random() * 2 - 1;
    for (let start = 0; start < frames; start += 32) {
      const count = Math.min(32, frames - start);
      reverb.process(input.subarray(start, start + count), left.subarray(start, start + count), right.subarray(start, start + count), count);
    }
    let energy = 0, cross = 0, l = 0, r = 0;
    for (let i = 0; i < frames; i++) { energy += left[i] ** 2 + right[i] ** 2; cross += left[i] * right[i]; l += left[i] ** 2; r += right[i] ** 2; }
    // Decay time from the energy that is still to come: twice the time from -5 to -35 dB.
    const remaining = new Float64Array(frames);
    let sum = 0;
    for (let i = frames - 1; i >= 0; i--) { sum += left[i] ** 2 + right[i] ** 2; remaining[i] = sum; }
    const reached = (level: number) => { let i = 0; while (i < frames && remaining[i] > remaining[0] * 10 ** (level / 10)) i++; return i / RATE; };
    return { left, right, energyDb: 10 * Math.log10(energy), correlation: cross / Math.sqrt(l * r), rt60: 2 * (reached(-35) - reached(-5)) };
  }
  const settings = (size: number, type: 'classic' | 'hall', predelay = 0) => ({ size, damp: 0.5, level: 0.35, type, predelay });

  it('decays in the time the size asks for, at a comparable level in both types', () => {
    for (const size of [0.3, 0.5, 0.8]) {
      const target = reverbSeconds(size);
      const classic = tail(() => new Reverb(RATE, settings(size, 'classic')), target * 2 + 1);
      const hall = tail(() => new HallReverb(RATE, settings(size, 'hall')), target * 2 + 1);
      expect(hall.rt60, `hall, size ${size}`).toBeGreaterThan(target * 0.6);
      expect(hall.rt60, `hall, size ${size}`).toBeLessThan(target * 1.3);
      expect(classic.rt60, `classic, size ${size}`).toBeLessThan(target * 1.3);
      expect(Math.abs(hall.energyDb - classic.energyDb), `size ${size}`).toBeLessThan(3);
    }
  });
  it('spreads the hall over both channels without tying them together', () => {
    const hall = tail(() => new HallReverb(RATE, settings(0.5, 'hall')), 4);
    expect(Math.abs(hall.correlation)).toBeLessThan(0.2);
    expect(Math.abs(db(rms(hall.left) / rms(hall.right)))).toBeLessThan(3);
    // Early reflections answer within a few milliseconds, well before the tail has built up.
    expect(rms(hall.left, 0, at(0.03))).toBeGreaterThan(0);
  });
  it('holds the answer back by the pre-delay in both types', () => {
    for (const type of ['classic', 'hall'] as const) {
      const make = () => type === 'hall' ? new HallReverb(RATE, settings(0.5, type, 0.05)) : new Reverb(RATE, settings(0.5, type, 0.05));
      const late = tail(make, 1);
      expect(peak(late.left, 0, at(0.05) - 1), type).toBe(0);
      expect(peak(late.left, at(0.05), at(0.15)), type).toBeGreaterThan(0);
    }
  });
  it('is chosen by the master and rings on for its tail', () => {
    const wet = (reverb: Master['reverb']) => render(testSound([testLayer({ amp: { attack: 0, decay: 0.05, sustain: 0, release: 0.05 } }, { sends: { reverb: 1, delay: 0 } })], { reverb }));
    const hall = wet({ size: 0.8, damp: 0.3, level: 1, type: 'hall', predelay: 0 }), classic = wet({ size: 0.8, damp: 0.3, level: 1, type: 'classic', predelay: 0 });
    expect(hall.left.length).toBe(classic.left.length);
    expect(equal(hall.left, classic.left)).toBe(false);
    expect(rms(hall.left, at(0.6), at(0.8))).toBeGreaterThan(1e-3);
    expect(wet({ size: 0.8, damp: 0.3, level: 1, type: 'hall', predelay: 0.1 }).left.length).toBe(hall.left.length + at(0.1));
  });
});

describe('master clipper', () => {
  const chord = (master: Partial<Master>) => {
    const doc = testSound([testLayer({ osc1: { wave: 'saw', level: 1 }, osc2: { wave: 'saw', level: 1, semi: 7 } }, { pitch: 45 })], { limiter: true, ...master });
    const renderer = createSfxRenderer(doc, RATE);
    return { left: renderAll(renderer).left, reduction: renderer.limiterReductionDb };
  };
  it('makes the mix louder under the same ceiling', () => {
    const plain = chord({ clip: 0 }), clipped = chord({ clip: 6 }), hard = chord({ clip: 12 });
    expect(db(rms(clipped.left, at(0.1), at(0.4)) / rms(plain.left, at(0.1), at(0.4)))).toBeGreaterThan(3);
    expect(rms(hard.left, at(0.1), at(0.4))).toBeGreaterThan(rms(clipped.left, at(0.1), at(0.4)));
    for (const audio of [plain, clipped, hard]) expect(peak(audio.left)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
  });
  it('only raises what stays below its knee, in time with the unclipped mix', () => {
    // A quiet sine never reaches the knee: the clipper is a plain gain there, and its delay is taken out again.
    const quiet = (clip: number) => note({ gain: -30 }, { length: 0.2 }, { clip, limiter: true });
    const plain = quiet(0), raised = quiet(9), gain = 10 ** (9 / 20);
    let worst = 0;
    for (let i = 0; i < plain.length; i++) worst = Math.max(worst, Math.abs(plain[i] * gain - raised[i]));
    expect(worst).toBeLessThan(peak(plain) * gain * 0.01);
    expect(raised.length).toBe(plain.length);
  });
});

describe('determinism of the new stages', () => {
  const everything = (): SfxDocument => ({
    ...testSound([
      testLayer({ osc1: { wave: 'saw', level: 0.8 }, unison: { voices: 5, detune: 30 }, filter: { type: 'lp', cutoff: 2000, velocity: 12 }, fx: { drive: 0.7, driveType: 'hard', tone: 4000, chorus: 0.4 }, vary: { pitch: 10, level: 3, tone: 6, time: 0.3, phase: 1 } },
        { length: 0.2, sends: { reverb: 0.6, delay: 0.3 } }),
      testLayer(strike({ material: 'metal', decay: 0.3 }, { fx: { drive: 0.5, driveType: 'tube' } }), { id: 'b', start: 0.05, length: 0.01, sends: { reverb: 0.4, delay: 0 } }),
      testLayer({ fx: { drive: 0.6, driveType: 'fold' } }, { id: 'c', start: 0.1, length: 0.1, pitch: 81 }),
    ], { reverb: { size: 0.6, damp: 0.4, level: 0.5, type: 'hall', predelay: 0.02 }, clip: 6, limiter: true }),
    seed: 12,
  });
  it('renders the same samples every time and however the caller slices its requests', () => {
    const whole = render(everything());
    expect(equal(whole.left, render(everything()).left)).toBe(true);
    for (const sizes of [[128], [1000], [1, 7, 333, 4096, 31, 32, 33]]) {
      const renderer = createSfxRenderer(everything(), RATE);
      const left = new Float32Array(renderer.totalFrames!), right = new Float32Array(renderer.totalFrames!);
      let done = 0, turn = 0;
      while (done < left.length) {
        const size = Math.min(sizes[turn++ % sizes.length], left.length - done);
        const l = new Float32Array(size), r = new Float32Array(size);
        const written = renderer.process(l, r, size);
        left.set(l.subarray(0, written), done); right.set(r.subarray(0, written), done);
        done += written;
      }
      expect(equal(whole.left, left) && equal(whole.right, right), `chunks of ${sizes}`).toBe(true);
    }
  });
  it('keeps its length and its pitch at 48 kHz', () => {
    const a = render(everything(), 44100), b = render(everything(), 48000);
    expect(Math.abs(a.left.length / 44100 - b.left.length / 48000)).toBeLessThan(0.001);
    expect(peak(b.left)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
    const ring = (rate: number) => render(testSound([testLayer(strike({ material: 'string', freq: 500, decay: 0.5 }), { length: 0.01 })]), rate).left;
    const pitch = (signal: Float32Array, rate: number) => analyzeAudio(signal, signal, rate, { kind: 'sfx' }).sfx!.pitch.endHz!;
    expect(Math.abs(pitch(ring(48000), 48000) / pitch(ring(44100), 44100) - 1)).toBeLessThan(0.01);
  });
});

describe('documents from earlier versions', () => {
  it('gain the new parameters with the values that keep their sound', () => {
    const sound = legacySound(makePatch), song = legacySong(makePatch);
    expect(validateDocument(sound).valid).toBe(false);
    const upgraded = migrateDocument(sound);
    expect(validateDocument(upgraded).issues).toEqual([]);
    expect(upgraded.master).toMatchObject({ clip: 0, reverb: { type: 'classic', predelay: 0, size: 0.6 } });
    expect(upgraded.layers[0].patch).toMatchObject({ unison: { voices: 1 }, body: { mix: 0 }, vary: { pitch: 0, level: 0, tone: 0, time: 0, phase: 0 }, fx: { driveType: 'soft', tone: 20000, drive: 0.4 }, filter: { velocity: 0 } });
    expect(validateDocument(migrateDocument(song)).issues).toEqual([]);
    // Nothing to do for a current document: it comes back as the same object.
    expect(migrateDocument(upgraded)).toBe(upgraded);
    const current = testSound();
    expect(migrateDocument(current)).toBe(current);
    // The input schema fills the same values, so a client that still sends the old shape is accepted.
    const parsed = schema.documentSchema.parse(sound);
    expect(parsed.master).toEqual(upgraded.master);
    expect(parsed.kind === 'sfx' && patchProblems(parsed.layers[0].patch)).toEqual([]);
  });
  it('render to the samples the engine produced before these stages existed', () => {
    // Hashes of both fixtures from the engine before unison, body, variation, drive types, the hall reverb and the
    // clipper were added, at both sample rates. They hold as long as the platform's math functions do.
    expect(hash(renderAll(createSfxRenderer(migrateDocument(legacySound(makePatch)), 44100)))).toBe('013d5e1dc942ea942eb355087d2c51bbf4fa6a3e');
    expect(hash(renderAll(createSfxRenderer(migrateDocument(legacySound(makePatch)), 48000)))).toBe('9b52e7be53fa24f908b24755ab7ac5fe37c93ba7');
    expect(hash(renderAll(createSongRenderer(migrateDocument(legacySong(makePatch)), 44100)))).toBe('8e4c20747368fb9ed2dce6060404e0968507e8ca');
    expect(hash(renderAll(createSongRenderer(migrateDocument(legacySong(makePatch)), 48000)))).toBe('9604f408423b8949d2e6cb07afcf92dddfcee2a7');
  });
  it('mutate as they did: later parameters draw from a stream of their own', () => {
    const firstSet = PATCH_PARAMS.slice(0, PATCH_PARAMS.findIndex(spec => spec.path === 'gain') + 1).filter(spec => spec.kind === 'number' && !spec.integer).length;
    let draws = 0;
    const random = createRng(5);
    const mutated = mutatePatch(INSTRUMENTS.find(entry => entry.name === 'saw-lead')!.patch, 0.3, () => { draws++; return random(); });
    expect(draws).toBe(firstSet);
    expect(patchProblems(mutated)).toEqual([]);
    // A stage that is off stays off; one that is on moves.
    expect(mutated.fx.tone).toBe(20000);
    expect(mutated.body.mix).toBe(0);
    expect(mutated.vary).toEqual(defaultPatch().vary);
    const active = mutatePatch(makePatch({ fx: { tone: 3000 }, body: { mix: 0.5, freq: 400 } }), 0.3, createRng(5));
    expect(active.fx.tone).not.toBe(3000);
    expect(active.body.freq).not.toBe(400);
    expect(active.body.mix).not.toBe(0.5);
    expect(active.body.material).toBe('wood');
    expect(active.unison.voices).toBe(1);
  });
});

describe('master settings', () => {
  const request = (operations: unknown[]) => ({ expectedRevision: 'r', requestId: 'q', editScope: { allowMixChanges: true }, operations });
  it('sets reverb type, pre-delay and clipper and leaves the rest of the reverb alone', () => {
    const doc = testSound([testLayer()], { reverb: { size: 0.7, damp: 0.2, level: 0.4, type: 'hall', predelay: 0.02 } });
    // A partial reverb change must not bring defaults along: the type stays what it was.
    const parsed = schema.applyRequest.parse(request([{ op: 'set_master', reverb: { level: 0.5 } }]));
    expect(parsed.operations[0]).toEqual({ op: 'set_master', reverb: { level: 0.5 } });
    const { document } = applyOperations(doc, parsed.operations as Operation[]);
    expect(document.master.reverb).toEqual({ size: 0.7, damp: 0.2, level: 0.5, type: 'hall', predelay: 0.02 });
    const next = applyOperations(document, [{ op: 'set_master', clip: 6, reverb: { type: 'classic', predelay: 0.05 } }]);
    expect(next.document.master).toMatchObject({ clip: 6, reverb: { type: 'classic', predelay: 0.05, level: 0.5 } });
    expect(next.diff.mix).toEqual(['master']);
  });
  it('rejects values outside their ranges', () => {
    expect(schema.applyRequest.safeParse(request([{ op: 'set_master', clip: 30 }])).success).toBe(false);
    expect(schema.applyRequest.safeParse(request([{ op: 'set_master', reverb: { type: 'plate' } }])).success).toBe(false);
    expect(schema.applyRequest.safeParse(request([{ op: 'set_master', reverb: { predelay: 1 } }])).success).toBe(false);
    expect(() => applyOperations(testSound(), [{ op: 'set_master', clip: 30 }])).toThrow(/master\.clip/);
    expect(() => applyOperations(testSound(), [{ op: 'set_master', reverb: { type: 'plate' as 'hall' } }])).toThrow(/master\.reverb\.type/);
    expect(() => applyOperations(testSound(), [{ op: 'set_master', reverb: { predelay: 1 } }])).toThrow(/predelay/);
  });
  it('starts new assets with the hall reverb and no clipping', () => {
    expect(DEFAULT_MASTER).toMatchObject({ clip: 0, limiter: true, reverb: { type: 'hall', predelay: 0 } });
    expect((createDocument({ kind: 'sfx', category: 'coin', seed: 1 }) as SfxDocument).master).toEqual(DEFAULT_MASTER);
  });
  it('offers every master control in the editor', () => {
    for (const path of Object.keys(MASTER_SLIDERS) as MasterPath[]) expect(MASTER_LABELS[path], path).toBeTruthy();
    expect(Object.keys(MASTER_SLIDERS)).toEqual(expect.arrayContaining(['reverb.predelay', 'clip']));
    expect(masterOperation({ 'reverb.predelay': 0.02 })).toEqual({ op: 'set_master', reverb: { predelay: 0.02 } });
    expect(masterOperation({ clip: 6 })).toEqual({ op: 'set_master', clip: 6 });
    expect(formatParam(paramSpec('fx.tone')!, 20000)).toBe('–');
    expect(formatParam(paramSpec('fx.tone')!, 5000)).toBe('5 kHz');
    expect(formatParam(paramSpec('vary.level')!, 3)).toBe('3 dB');
    expect(formatParam(paramSpec('unison.detune')!, 25)).toBe('25 ct');
    expect(formatParam(paramSpec('osc1.detune')!, 7)).toBe('+7 ct');
    expect(formatParam(paramSpec('gain')!, 3)).toBe('+3 dB');
  });
});

describe('instruments, kits and generators that use the new stages', () => {
  const instrument = (name: string) => INSTRUMENTS.find(entry => entry.name === name)!;
  const lane = (kit: string, id: string) => DRUM_KITS.find(entry => entry.name === kit)!.kit.lanes.find(entry => entry.id === id)!;
  /** One note of a patch the way a track plays it, with the note seed that decides its variation. */
  const play = (patch: PatchOverrides, pitch: number, length: number, gain = 0, seed = 1, velocity = 100) =>
    render({ kind: 'sfx', schemaVersion: 1, seed, master: { ...structuredClone(DEFAULT_MASTER), limiter: false }, layers: [{ id: 'n', name: 'N', muted: false, locked: false, patch: makePatch(patch), pitch, start: 0, length, velocity, gain, pan: 0, sends: { reverb: 0, delay: 0 } }] }).left;

  it('adds rave and hard-techno instruments', () => {
    for (const [name, group] of [['supersaw', 'lead'], ['hoover', 'lead'], ['rave-stab', 'lead'], ['acid-screech', 'lead'], ['reese-bass', 'bass'], ['rumble-bass', 'bass']]) {
      expect(instrument(name), name).toBeDefined();
      expect(instrument(name).group, name).toBe(group);
      expect(instrument(name).description.length, name).toBeGreaterThan(40);
    }
    expect(instrument('supersaw').patch.unison.voices).toBe(7);
    expect(instrument('hoover').patch).toMatchObject({ unison: { voices: 5 }, fx: { driveType: 'tube' } });
    expect(instrument('hoover').patch.glide).toBeGreaterThan(0.05);
    expect(instrument('hoover').patch.lfo.duty).toBeGreaterThan(0);
    expect(instrument('acid-screech').patch).toMatchObject({ fx: { driveType: 'hard' }, osc1: { wave: 'square' } });
    expect(instrument('acid-screech').patch.filter.resonance).toBeGreaterThanOrEqual(0.85);
    // The rumble is all sub and bass: nothing of it reaches the mids.
    const rumble = measured(play(instrument('rumble-bass').patch, 29, 0.5));
    expect(rumble.spectrum.centroidHz).toBeLessThan(120);
    expect(rumble.spectrum.bandsDb[3]).toBeLessThan(rumble.spectrum.bandsDb[1] - 40);
    expect(rumble.level.peakDb).toBeGreaterThan(-20);
  });
  it('adds instruments that ring a body and differ from note to note', () => {
    expect(instrument('kalimba').patch).toMatchObject({ body: { material: 'wood' } });
    expect(instrument('kalimba').patch.vary.level).toBeGreaterThan(0);
    // The string and the chime are the body alone, tuned to the note.
    for (const name of ['plucked-string', 'glass-chime']) {
      const { patch } = instrument(name);
      expect(patch.body.keyTrack, name).toBe(1);
      expect(patch.body.mix, name).toBeGreaterThan(0.9);
      for (const pitch of [57, 69, 76]) {
        const hz = 440 * 2 ** ((pitch - 69) / 12);
        expect(Math.abs(measured(play(patch, pitch, 0.5)).sfx!.pitch.endHz! / hz - 1), `${name} at ${pitch}`).toBeLessThan(0.01);
      }
      expect(measured(play(patch, 69, 0.5)).level.peakDb, name).toBeGreaterThan(-20);
    }
    // Soft notes are darker, and no two notes are the same.
    const string = instrument('plucked-string').patch;
    expect(measured(play(string, 69, 0.5, 0, 1, 40)).spectrum.centroidHz).toBeLessThan(measured(play(string, 69, 0.5, 0, 1, 120)).spectrum.centroidHz);
    expect(equal(play(string, 69, 0.5, 0, 1), play(string, 69, 0.5, 0, 2))).toBe(false);
  });
  it('adds a 909 and a hard-techno kit on the shared lanes', () => {
    const electro = DRUM_KITS.find(kit => kit.name === 'electro')!.kit;
    for (const name of ['909', 'techno']) {
      const kit = DRUM_KITS.find(entry => entry.name === name)!;
      expect(kit.description.length, name).toBeGreaterThan(40);
      expect(kit.kit.lanes.map(entry => [entry.id, entry.midi, entry.choke ?? null]), name).toEqual(electro.lanes.map(entry => [entry.id, entry.midi, entry.choke ?? null]));
    }
    expect(new Set(DRUM_KITS.map(kit => kit.name)).size).toBe(DRUM_KITS.length);
  });
  it('gives the techno kick a long clipped body on a 49 Hz fundamental', () => {
    const kick = lane('techno', 'kick');
    expect(kick.patch.fx).toMatchObject({ driveType: 'hard' });
    expect(kick.patch.fx.drive).toBeGreaterThanOrEqual(0.8);
    const hit = (kit: string) => { const sound = lane(kit, 'kick'); return play(sound.patch, sound.pitch, sound.length, sound.gain); };
    const techno = hit('techno'), sine = hit('808');
    const report = measured(techno);
    expect(report.sfx!.pitch.endHz!).toBeGreaterThan(45);
    expect(report.sfx!.pitch.endHz!).toBeLessThan(55);
    expect(report.durationSec).toBeGreaterThan(0.3);
    expect(report.durationSec).toBeLessThan(0.4);
    expect(report.level.clippedSamples).toBe(0);
    // Clipped flat, the body is close to a square wave: far more level under the same peak than a sine kick, and it holds.
    const body = (signal: Float32Array) => rms(signal, at(0.02), at(0.15)) / peak(signal, at(0.02), at(0.15));
    expect(body(techno)).toBeGreaterThan(0.8);
    expect(body(sine)).toBeLessThan(0.72);
    expect(rms(techno, at(0.15), at(0.2)) / rms(techno, at(0.03), at(0.08))).toBeGreaterThan(0.6);
    // The odd harmonics of that square: the third stands 30 dB above where a sine kick has it.
    const third = (signal: Float32Array) => db(partial(signal, 147, at(0.05), at(0.2)) / partial(signal, 49, at(0.05), at(0.2)));
    expect(third(techno)).toBeGreaterThan(-20);
    expect(third(techno)).toBeGreaterThan(third(sine) + 25);
  });
  it('varies the hits of the acoustic kit and leaves the drum machines exact', () => {
    for (const id of ['snare', 'hat', 'tom-low', 'shaker']) {
      const sound = lane('acoustic', id);
      expect(equal(play(sound.patch, sound.pitch, sound.length, sound.gain, 1), play(sound.patch, sound.pitch, sound.length, sound.gain, 2)), id).toBe(false);
      expect(sound.patch.vary.level, id).toBeGreaterThan(0);
    }
    for (const kit of ['808', 'electro', 'chip']) {
      const sound = lane(kit, 'kick');
      expect(equal(play(sound.patch, sound.pitch, sound.length, sound.gain, 1), play(sound.patch, sound.pitch, sound.length, sound.gain, 2)), kit).toBe(true);
    }
    // The toms ring a head tuned to their own note.
    for (const id of ['tom-low', 'tom-mid', 'tom-high']) expect(lane('acoustic', id).patch.body).toMatchObject({ material: 'skin', keyTrack: 1 });
  });
  it('generates impacts of wood, metal, glass and stone', () => {
    const sounds = Array.from({ length: 24 }, (_, i) => generateSfx('impact', i + 1));
    const materials = new Set(sounds.map(layers => layers.some(entry => entry.id === 'grit') ? 'stone' : layers[0].patch.body.material));
    expect(materials).toEqual(new Set(['wood', 'metal', 'glass', 'stone']));
    for (const layers of sounds) {
      // The first layer is a strike of a few milliseconds into a body that carries the sound alone.
      expect(layers[0].patch.body.mix).toBe(1);
      expect(layers[0].patch.amp.decay).toBeLessThan(0.01);
      expect(layers[0].patch.osc1.wave).toBe('noise');
    }
    // Metal rings longer than wood; glass sits higher than both.
    const of = (material: string) => sounds.filter(layers => layers[0].patch.body.material === material && !layers.some(entry => entry.id === 'grit')).map(layers => layers[0].patch.body);
    expect(Math.min(...of('metal').map(body => body.decay))).toBeGreaterThan(Math.max(...of('wood').map(body => body.decay)));
    expect(Math.min(...of('glass').map(body => body.freq))).toBeGreaterThan(Math.max(...of('wood').map(body => body.freq)));
  });
  it('adds a techno profile with a loud target', () => {
    expect(PROFILE_PRESETS.techno).toMatchObject({ preset: 'techno', defaults: { bpm: 150 }, loudness: { musicLufs: -9 } });
    expect(schema.soundProfile.safeParse(PROFILE_PRESETS.techno).success).toBe(true);
    expect(PROFILE_PRESETS.techno.direction.length).toBeGreaterThan(60);
  });
});

describe('hard techno from the library', () => {
  const idiom = (id: string) => IDIOMS.find(entry => entry.id === id)!;
  const BARS = 4;
  const repeat = (pattern: string, lead = 0) => [...Array<string>(lead).fill('.'), ...Array<string>(BARS - lead).fill(pattern)].join(' ');
  /** Kick alone on the first drum track, the rest of the groove on a second, rumble, acid and stabs: what the Sound Guide describes. */
  function arrangement(): MusicDocument {
    const doc = createDocument({
      kind: 'music', bpm: 150, key: { tonic: 'F', scale: 'phrygian' }, timeSignature: [4, 4], bars: BARS,
      tracks: [{ id: 'kick', kind: 'drums', kit: 'techno' }, { id: 'perc', kind: 'drums', kit: 'techno' }, { id: 'rumble', preset: 'rumble-bass' }, { id: 'acid', preset: 'acid-screech' }, { id: 'stabs', preset: 'rave-stab' }],
    }) as MusicDocument;
    const { kick, ...rest } = idiom('hard-techno').drums!;
    const part = (trackId: string, id: string, octave: number): Operation[] => [
      { op: 'add_pattern', trackId, id: 'A', bars: 1, follow: 'chord' },
      { op: 'write_notes', trackId, patternId: 'A', lines: idiom(id).lines!, relativeTo: 'chord', octave },
      { op: 'arrange', trackId, sequence: repeat('A') },
    ];
    const built = applyOperations(doc, [
      { op: 'set_chords', progression: idiom('phrygian-techno').progression! },
      { op: 'add_pattern', trackId: 'kick', id: 'A', bars: 1 }, { op: 'write_drums', trackId: 'kick', patternId: 'A', lanes: { kick } }, { op: 'arrange', trackId: 'kick', sequence: repeat('A') },
      { op: 'add_pattern', trackId: 'perc', id: 'A', bars: 1 }, { op: 'write_drums', trackId: 'perc', patternId: 'A', lanes: rest }, { op: 'arrange', trackId: 'perc', sequence: repeat('A') },
      ...part('rumble', 'bass-rumble', 1), ...part('acid', 'bass-acid-303', 3), ...part('stabs', 'comp-rave-stabs', 4),
      { op: 'update_track', trackId: 'perc', volume: -8 }, { op: 'update_track', trackId: 'rumble', volume: -3 }, { op: 'update_track', trackId: 'acid', volume: -9 }, { op: 'update_track', trackId: 'stabs', volume: -8 },
    ]).document as MusicDocument;
    const roles = new Map<string, TrackRole>([['kick', 'drums'], ['perc', 'percussion'], ['rumble', 'bass'], ['acid', 'arp'], ['stabs', 'harmony']]);
    return applyOperations(built, mixPresetOperations(built, 'techno', roles)).document as MusicDocument;
  }
  const play = (doc: MusicDocument, only?: string[]) => {
    const renderer = createSongRenderer(doc, RATE, only ? { only } : {});
    const { left, right } = renderAll(renderer);
    return { left, right, reduction: renderer.limiterReductionDb, lufs: integratedLoudness(left, right, RATE)!, report: analyzeAudio(left, right, RATE, { kind: 'music', limiterReductionDb: renderer.limiterReductionDb }) };
  };

  it('has the grooves, parts and progression of the genre', () => {
    for (const id of ['hard-techno', 'schranz', 'rave-breakbeat', 'gabber', 'kick-roll-drop', 'bass-rumble', 'bass-offbeat-techno', 'comp-rave-stabs', 'melody-hoover-riff', 'phrygian-techno']) expect(idiom(id), id).toBeDefined();
    expect(idiom('hard-techno').bpm![0]).toBeGreaterThanOrEqual(140);
    expect(idiom('gabber').bpm![1]).toBeGreaterThanOrEqual(190);
    // The rumble leaves every beat to the kick.
    expect(idiom('bass-rumble').lines![0]).toMatch(/^\(r:1 /);
    expect(idiom('hard-techno').drums!.kick).toBe('x---x---x---x---');
  });
  it('mixes with the techno preset: deep ducking under the kick, a short hall and a clipped master', () => {
    expect(MIX_PRESET_NAMES).toContain('techno');
    const doc = arrangement();
    expect(validateDocument(doc).issues).toEqual([]);
    expect(doc.master).toMatchObject({ clip: 6, limiter: true, reverb: { type: 'hall' } });
    expect(doc.master.reverb.size).toBeLessThan(0.5);
    const track = (id: string) => doc.tracks.find(entry => entry.id === id)!;
    expect(track('rumble').inserts?.duck).toMatchObject({ source: 'kick' });
    expect(track('rumble').inserts!.duck!.amount).toBeGreaterThanOrEqual(12);
    expect(track('perc').inserts?.duck).toMatchObject({ source: 'kick' });
    expect(track('kick').inserts?.duck).toBeUndefined();
    // Every other style leaves the clipper off.
    for (const name of MIX_PRESET_NAMES.filter(entry => entry !== 'techno')) expect(mixPresetOperations(doc, name, new Map())[0], name).toMatchObject({ op: 'set_master', clip: 0 });
    // The kick is clipped flat already: no compressor on it. And the style balances against the kick, which keeps
    // its volume, because the ducking under it follows its level; the other styles balance against the melody.
    expect(track('kick').inserts?.comp).toBeUndefined();
    const roles = new Map<string, TrackRole>([['kick', 'drums'], ['perc', 'percussion'], ['rumble', 'bass'], ['acid', 'arp'], ['stabs', 'harmony']]);
    expect(mixPresetBalance(doc, 'techno', roles)).toEqual({ reference: 'kick', targets: { kick: 0, perc: -7, rumble: 0, acid: -7, stabs: -8 } });
    for (const name of MIX_PRESET_NAMES.filter(entry => entry !== 'techno')) {
      expect(mixPresetBalance(doc, name, roles), name).toEqual({ targets: {} });
      expect(MIX_PRESETS[name].anchor, name).toBeUndefined();
    }
    // The role decides which drum track the others duck under, not the order of the tracks.
    const swapped = { ...doc, tracks: [track('perc'), track('kick'), ...doc.tracks.slice(2)] };
    expect(mixPresetBalance(swapped, 'techno', roles).reference).toBe('kick');
    expect(mixPresetOperations(swapped, 'techno', roles).find(operation => operation.op === 'set_inserts' && operation.trackId === 'rumble')).toMatchObject({ duck: { source: 'kick' } });
  });
  it('gets loud with the clipper while the limiter stays idle, on a low end the kick owns', () => {
    const doc = arrangement();
    const clipped = play(doc), plain = play({ ...doc, master: { ...doc.master, clip: 0 } });
    expect(clipped.report.issues.filter(issue => issue.severity === 'error')).toEqual([]);
    expect(clipped.report.level.clippedSamples).toBe(0);
    expect(peak(clipped.left)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
    expect(clipped.lufs - plain.lufs).toBeGreaterThan(4);
    expect(clipped.lufs).toBeGreaterThan(-10);
    expect(clipped.reduction).toBeLessThan(2);
    // Sub and bass carry the mix; the mids sit well below them.
    const [sub, bass, , mid] = clipped.report.spectrum.bandsDb;
    expect(Math.abs(sub - bass)).toBeLessThan(6);
    expect(Math.min(sub, bass) - mid).toBeGreaterThan(8);
    // The kick is the loudest stem, and the rumble lives below everything else.
    const stems = Object.fromEntries(['kick', 'perc', 'rumble', 'acid', 'stabs'].map(id => [id, play(doc, [id])]));
    for (const id of ['perc', 'rumble', 'acid', 'stabs']) expect(stems.kick.lufs, id).toBeGreaterThan(stems[id].lufs + 3);
    expect(stems.rumble.report.spectrum.centroidHz).toBeLessThan(100);
    expect(stems.perc.report.spectrum.centroidHz).toBeGreaterThan(4000);
    // The rumble fills what the kick leaves: it is quiet on the beat and up between the beats.
    const beat = 60 / 150, rumble = stems.rumble.left;
    const level = (from: number, to: number) => rms(rumble, at(beat * 4 + from), at(beat * 4 + to));
    expect(level(beat * 0.3, beat * 0.9)).toBeGreaterThan(level(0, beat * 0.2) * 2);
  });
});
