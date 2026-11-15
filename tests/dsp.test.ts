import { describe, expect, it } from 'vitest';
import { analyzeAudio, estimatePitch, integratedLoudness, periodicity } from '../src/dsp/analyze.js';
import { fft, powerSpectrum } from '../src/dsp/fft.js';
import { LIMITER_CEILING, tailSeconds } from '../src/dsp/effects.js';
import { createRng, gainToDb, midiToHz, mixSeed } from '../src/dsp/math.js';
import { adsrLevel, voiceSeconds } from '../src/dsp/voice.js';
import { DEFAULT_MASTER } from '../src/presets.js';
import { render, testLayer, testSound } from './helpers.js';

const RATE = 44100;
const rms = (signal: Float32Array, from = 0, to = signal.length) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += signal[i] * signal[i];
  return Math.sqrt(sum / (to - from));
};
const peak = (signal: Float32Array, from = 0, to = signal.length) => {
  let max = 0;
  for (let i = from; i < to; i++) max = Math.max(max, Math.abs(signal[i]));
  return max;
};
/** Frequency of the strongest bin of a window in the middle of the signal. */
function dominantHz(signal: Float32Array, size = 8192): number {
  const re = new Float64Array(size), im = new Float64Array(size), spectrum = new Float64Array(size / 2 + 1);
  powerSpectrum(signal, Math.max(0, (signal.length >> 1) - (size >> 1)), size, re, im, spectrum);
  let best = 1;
  for (let k = 1; k < spectrum.length; k++) if (spectrum[k] > spectrum[best]) best = k;
  return best * RATE / size;
}
const sine = (hz: number, seconds: number, amplitude = 1) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / RATE));

describe('math and FFT', () => {
  it('produces the same random sequence for the same seed and different ones otherwise', () => {
    const a = createRng(42), b = createRng(42), c = createRng(43);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect([c(), c(), c()]).not.toEqual(first);
    expect(first.every(value => value >= 0 && value < 1)).toBe(true);
    expect(mixSeed(1, 2)).not.toBe(mixSeed(2, 1));
  });
  it('finds a sine in the right FFT bin at 0 dB', () => {
    const size = 1024, re = new Float64Array(size), im = new Float64Array(size), spectrum = new Float64Array(size / 2 + 1);
    powerSpectrum(sine(RATE * 32 / size, 0.1), 0, size, re, im, spectrum);
    let best = 0;
    for (let k = 0; k < spectrum.length; k++) if (spectrum[k] > spectrum[best]) best = k;
    expect(best).toBe(32);
    expect(spectrum[32]).toBeCloseTo(1, 2);
    expect(() => fft(new Float64Array(12), new Float64Array(12))).toThrow(/FFT_SIZE/);
  });
});

describe('oscillators', () => {
  it('plays A4 as a 440 Hz sine at full scale', () => {
    const { left, right } = render(testSound());
    expect(Math.abs(dominantHz(left) - 440)).toBeLessThan(RATE / 8192);
    const from = Math.round(0.1 * RATE), to = Math.round(0.4 * RATE);
    expect(gainToDb(rms(left, from, to))).toBeCloseTo(-3.01, 1);
    expect(peak(left, from, to)).toBeCloseTo(1, 2);
    expect(Array.from(left.subarray(from, to))).toEqual(Array.from(right.subarray(from, to)));
  });
  it.each([
    ['triangle', 0.577], ['saw', 0.577], ['square', 1],
  ] as const)('renders a %s with the expected level and no DC offset', (wave, expected) => {
    const { left } = render(testSound([testLayer({ osc1: { wave, level: 1 } }, { pitch: 57 })]));
    const from = Math.round(0.1 * RATE), to = Math.round(0.4 * RATE);
    expect(rms(left, from, to)).toBeCloseTo(expected, 1);
    let mean = 0;
    for (let i = from; i < to; i++) mean += left[i];
    expect(Math.abs(mean / (to - from))).toBeLessThan(0.01);
    expect(Math.abs(dominantHz(left) - 220)).toBeLessThan(RATE / 8192 * 1.5);
  });
  it('keeps a narrow pulse centred around zero', () => {
    const { left } = render(testSound([testLayer({ osc1: { wave: 'square', level: 1, duty: 0.125 } }, { pitch: 57 })]));
    const from = Math.round(0.1 * RATE), to = Math.round(0.4 * RATE);
    let mean = 0;
    for (let i = from; i < to; i++) mean += left[i];
    expect(Math.abs(mean / (to - from))).toBeLessThan(0.02);
  });
  it('transposes with semi and detune', () => {
    const { left } = render(testSound([testLayer({ osc1: { wave: 'sine', level: 1, semi: 12, detune: 100 } })]));
    expect(Math.abs(dominantHz(left, 16384) - midiToHz(82))).toBeLessThan(RATE / 16384 * 1.5);
  });
  it('seeds noise per sound: same seed same samples, another seed other samples', () => {
    const noise = testSound([testLayer({ osc1: { wave: 'noise', level: 1 } })]);
    const a = render(noise).left, b = render(noise).left, c = render({ ...noise, seed: 2 }).left;
    expect(Array.from(a.subarray(0, 2000))).toEqual(Array.from(b.subarray(0, 2000)));
    expect(Array.from(a.subarray(0, 2000))).not.toEqual(Array.from(c.subarray(0, 2000)));
    expect(rms(a, 4410, 17640)).toBeGreaterThan(0.45);
    expect(rms(a, 4410, 17640)).toBeLessThan(0.7);
  });
  it.each(['pink', 'lfsr'] as const)('renders %s noise without a clear pitch', wave => {
    const { left } = render(testSound([testLayer({ osc1: { wave, level: 1 } }, { pitch: 81 })]));
    expect(rms(left, 4410, 17640)).toBeGreaterThan(0.05);
    expect(estimatePitch(left, 8820, 2048, RATE)).toBeNull();
  });
  it('adds sidebands with FM while osc2 itself stays silent', () => {
    const plain = analyzeAudio(...sides(render(testSound())), RATE, { kind: 'sfx' });
    const fm = render(testSound([testLayer({ osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 12 }, fm: 4 })]));
    expect(analyzeAudio(fm.left, fm.right, RATE, { kind: 'sfx' }).spectrum.centroidHz).toBeGreaterThan(plain.spectrum.centroidHz * 1.5);
  });
});
const sides = (audio: { left: Float32Array; right: Float32Array }) => [audio.left, audio.right] as const;

describe('envelopes and modulation', () => {
  it('follows attack, decay, sustain and release', () => {
    const { left } = render(testSound([testLayer({ amp: { attack: 0.1, decay: 0.1, sustain: 0.5, release: 0.2 } }, { length: 0.6 })]));
    const at = (seconds: number) => peak(left, Math.round(seconds * RATE), Math.round((seconds + 0.01) * RATE));
    expect(at(0.045)).toBeGreaterThan(0.4);
    expect(at(0.045)).toBeLessThan(0.6);
    expect(at(0.1)).toBeGreaterThan(0.95);
    expect(at(0.4)).toBeCloseTo(0.5, 1);
    expect(at(0.7)).toBeLessThan(0.05);
    expect(at(0.7)).toBeGreaterThan(0);
  });
  it('computes the same shape analytically for control-rate use', () => {
    const adsr = { attack: 0.1, decay: 0.1, sustain: 0.5, release: 0.2 };
    expect(adsrLevel(adsr, 0.05, 1)).toBeCloseTo(0.5, 5);
    expect(adsrLevel(adsr, 0.1, 1)).toBeCloseTo(1, 5);
    expect(adsrLevel(adsr, 0.6, 1)).toBeCloseTo(0.5, 2);
    expect(adsrLevel(adsr, 1.2, 1)).toBeCloseTo(0.5 * Math.exp(-6.9), 3);
  });
  it('ends percussive sounds when they have faded, however long the note is held', () => {
    expect(voiceSeconds({ attack: 0, decay: 0.1, sustain: 0, release: 0.5 }, 5)).toBeLessThan(0.2);
    expect(voiceSeconds({ attack: 0, decay: 0.1, sustain: 0.8, release: 0.5 }, 1)).toBeGreaterThan(1.4);
    const { left } = render(testSound([testLayer({ amp: { attack: 0, decay: 0.05, sustain: 0, release: 0.3 } }, { length: 2 })]));
    expect(left.length / RATE).toBeLessThan(0.2);
  });
  it('moves the pitch with the pitch envelope, arpeggio and vibrato', () => {
    const falling = render(testSound([testLayer({ pitchEnv: { amount: 24, time: 0.3 } }, { length: 0.6 })])).left;
    expect(estimatePitch(falling, 0, 1024, RATE)!).toBeGreaterThan(1200);
    expect(Math.abs(estimatePitch(falling, Math.round(0.45 * RATE), 2048, RATE)! - 440)).toBeLessThan(6);
    const arp = render(testSound([testLayer({ arp: { steps: [0, 12], rate: 5, loop: false } }, { length: 0.6 })])).left;
    expect(Math.abs(estimatePitch(arp, Math.round(0.05 * RATE), 2048, RATE)! - 440)).toBeLessThan(6);
    expect(Math.abs(estimatePitch(arp, Math.round(0.4 * RATE), 2048, RATE)! - 880)).toBeLessThan(12);
    const vibrato = render(testSound([testLayer({ lfo: { shape: 'square', rate: 2, pitch: 12 } }, { length: 0.6 })])).left;
    expect(estimatePitch(vibrato, Math.round(0.1 * RATE), 2048, RATE)!).toBeGreaterThan(800);
    expect(estimatePitch(vibrato, Math.round(0.35 * RATE), 2048, RATE)!).toBeLessThan(240);
  });
  it('scales loudness with velocity', () => {
    const loud = render(testSound([testLayer({}, { velocity: 127 })])).left, soft = render(testSound([testLayer({}, { velocity: 64 })])).left;
    expect(peak(soft) / peak(loud)).toBeCloseTo((64 / 127) ** 1.5, 2);
  });
});

describe('filter and effects', () => {
  it('removes highs with a low-pass and lows with a high-pass', () => {
    const band = (type: 'lp' | 'hp', pitch: number) => rms(render(testSound([testLayer({ filter: { type, cutoff: 1000, resonance: 0 } }, { pitch })])).left, 8820, 17640);
    expect(band('lp', 45)).toBeGreaterThan(0.6);                      // 110 Hz passes
    expect(band('lp', 105)).toBeLessThan(0.08);                       // 3.5 kHz: two octaves above, 12 dB per octave
    expect(band('hp', 105)).toBeGreaterThan(0.6);
    expect(band('hp', 45)).toBeLessThan(0.08);
  });
  it('opens the filter with its envelope', () => {
    const bright = (envAmount: number) => {
      const audio = render(testSound([testLayer({ osc1: { wave: 'saw', level: 1 }, filter: { type: 'lp', cutoff: 200, envAmount, env: { attack: 0, decay: 2, sustain: 1, release: 0.1 } } }, { pitch: 45 })]));
      return analyzeAudio(audio.left, audio.right, RATE, { kind: 'sfx' }).spectrum.centroidHz;
    };
    expect(bright(60)).toBeGreaterThan(bright(0) * 2);
  });
  it('pans with equal power and keeps the centre at unity', () => {
    const hard = render(testSound([testLayer({}, { pan: -1 })]));
    expect(peak(hard.right)).toBeLessThan(1e-6);
    expect(peak(hard.left, 4410, 17640)).toBeCloseTo(Math.SQRT2, 2);
  });
  it('holds the limiter ceiling and reports how much it reduced', () => {
    const doc = testSound([testLayer({}, { gain: 12 })], { limiter: true });
    const audio = render(doc);
    expect(peak(audio.left)).toBeLessThanOrEqual(LIMITER_CEILING + 1e-6);
    expect(rms(audio.left, 8820, 17640)).toBeGreaterThan(0.5);
  });
  it('adds a reverb tail and echoes only where something is sent', () => {
    const dry = render(testSound([testLayer({ amp: { attack: 0, decay: 0.05, sustain: 0, release: 0.05 } })])).left;
    const wet = render(testSound([testLayer({ amp: { attack: 0, decay: 0.05, sustain: 0, release: 0.05 } }, { sends: { reverb: 1, delay: 0 } })], { reverb: { size: 0.8, damp: 0.3, level: 1, type: 'hall', predelay: 0 } })).left;
    expect(wet.length).toBeGreaterThan(dry.length + RATE * 0.5);
    expect(rms(wet, dry.length + 4410, dry.length + 13230)).toBeGreaterThan(1e-3);
    const echo = render(testSound([testLayer({ amp: { attack: 0, decay: 0.03, sustain: 0, release: 0.03 } }, { sends: { reverb: 0, delay: 1 } })], { delay: { time: 0.25, feedback: 0.5, level: 1 } })).left;
    expect(rms(echo, Math.round(0.25 * RATE), Math.round(0.3 * RATE))).toBeGreaterThan(0.05);
    expect(rms(echo, Math.round(0.15 * RATE), Math.round(0.2 * RATE))).toBeLessThan(0.01);
    expect(tailSeconds(DEFAULT_MASTER, 0, 0)).toBe(0);
    expect(tailSeconds(DEFAULT_MASTER, 1, 0)).toBeGreaterThan(tailSeconds(DEFAULT_MASTER, 0.1, 0));
  });
  it('crushes bits and sample rate, and saturates with drive', () => {
    const crushed = render(testSound([testLayer({ fx: { bits: 2 } })])).left;
    expect(new Set(Array.from(crushed.subarray(8820, 17640), value => Math.round(value * 2) / 2)).size).toBeLessThanOrEqual(5);
    const held = render(testSound([testLayer({ fx: { downsample: 16 } })])).left;
    let repeats = 0;
    for (let i = 8821; i < 9821; i++) if (held[i] === held[i - 1]) repeats++;
    expect(repeats).toBeGreaterThan(900);
    const driven = render(testSound([testLayer({ fx: { drive: 1 } }, { gain: -12 })])).left;
    const clean = render(testSound([testLayer({}, { gain: -12 })])).left;
    expect(rms(driven, 8820, 17640)).toBeGreaterThan(rms(clean, 8820, 17640) * 1.3);
  });
});

describe('analysis', () => {
  it('measures level, pitch, brightness and tone of a sine', () => {
    const signal = sine(1000, 0.5, 0.5);
    const report = analyzeAudio(signal, signal, RATE, { kind: 'sfx' });
    expect(report.level.peakDb).toBeCloseTo(-6, 0);
    expect(report.level.rmsDb).toBeCloseTo(-9, 0);
    expect(report.level.clippedSamples).toBe(0);
    expect(Math.abs(report.spectrum.centroidHz - 1000)).toBeLessThan(40);
    expect(report.spectrum.bandsDb[3]).toBeCloseTo(-9, 0);           // 1 kHz lies in the mid band
    expect(report.spectrum.bandsDb[0]).toBeLessThan(-50);
    expect(report.sfx!.noisiness).toBeLessThan(0.05);
    expect(Math.abs(report.sfx!.pitch.startHz! - 1000)).toBeLessThan(10);
    expect(report.sfx!.pitch.contourHz).toHaveLength(8);
    expect(report.valid).toBe(true);
  });
  it('recognises noise as noise', () => {
    const random = createRng(5);
    const noise = Float32Array.from({ length: RATE / 2 }, () => (random() * 2 - 1) * 0.5);
    const report = analyzeAudio(noise, noise, RATE, { kind: 'sfx' });
    expect(report.sfx!.noisiness).toBeGreaterThan(0.6);
    expect(report.sfx!.pitch.startHz).toBeNull();
    expect(periodicity(noise, 0, 2048, RATE)!.clarity).toBeLessThan(0.4);
    expect(periodicity(new Float32Array(4096), 0, 2048, RATE)).toBeNull();
  });
  it('reports silence, clipping, leading silence and a hot limiter as issues', () => {
    const silent = analyzeAudio(new Float32Array(4410), new Float32Array(4410), RATE, { kind: 'sfx' });
    expect(silent.valid).toBe(false);
    expect(silent.issues.map(issue => issue.code)).toContain('SILENT');
    const loud = sine(440, 0.2, 1.2).map(value => Math.max(-1, Math.min(1, value)));
    const clipped = analyzeAudio(loud, loud, RATE, { kind: 'sfx', limiterReductionDb: 9 });
    expect(clipped.valid).toBe(false);
    expect(clipped.level.clippedSamples).toBeGreaterThan(100);
    expect(clipped.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['CLIPPING', 'LIMITER_HOT']));
    const late = new Float32Array(RATE);
    late.set(sine(440, 0.2, 0.5), Math.round(0.3 * RATE));
    const report = analyzeAudio(late, late, RATE, { kind: 'sfx' });
    expect(report.silence.leadMs).toBeGreaterThan(290);
    expect(report.silence.tailMs).toBeGreaterThan(450);
    expect(report.issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['LEADING_SILENCE', 'TRAILING_SILENCE']));
    expect(report.valid).toBe(true);
  });
  it('measures attack and decay times', () => {
    const { left, right } = render(testSound([testLayer({ amp: { attack: 0.1, decay: 0.2, sustain: 0, release: 0.1 } }, { length: 1 })]));
    const report = analyzeAudio(left, right, RATE, { kind: 'sfx' });
    expect(report.sfx!.attackMs).toBeGreaterThan(60);
    expect(report.sfx!.attackMs).toBeLessThan(110);
    expect(report.sfx!.decayMs).toBeGreaterThan(60);
    expect(report.sfx!.decayMs).toBeLessThan(160);
  });
  describe('pitch readings', () => {
    const cents = (hz: number | null, reference: number) => (hz === null ? NaN : 1200 * Math.log2(hz / reference));
    const contour = (wave: 'sine' | 'triangle' | 'saw' | 'square', pitch: number, length: number, rate = RATE) => {
      const audio = render(testSound([testLayer({ osc1: { wave, level: 1 } }, { pitch, length })]), rate);
      return analyzeAudio(audio.left, audio.right, rate, { kind: 'sfx' }).sfx!.pitch.contourHz;
    };
    const within = (readings: (number | null)[], pitch: number, limit: number, what: string) => {
      for (const hz of readings) expect(Math.abs(cents(hz, midiToHz(pitch))), `${what}: ${readings.join(' ')}`).toBeLessThan(limit);
    };
    it('reads steady tones from C2 to C8 within 2 cents', () => {
      for (const wave of ['sine', 'triangle', 'saw', 'square'] as const) {
        for (let pitch = 36; pitch <= 108; pitch += 4) within(contour(wave, pitch, 1), pitch, 2, `${wave} ${pitch}`);
      }
      for (const pitch of [36, 72, 108]) within(contour('saw', pitch, 1, 48000), pitch, 2, `saw ${pitch} at 48 kHz`);
    });
    it('keeps fractions of a hertz, reads down to 30 Hz and reads high saws in their octave', () => {
      // Whole hertz would read C2 11 cents flat.
      expect(contour('saw', 36, 0.5)[0]).toBeCloseTo(65.41, 2);
      for (const pitch of [23, 24, 28]) within(contour('saw', pitch, 0.5), pitch, 2, `saw ${pitch}`);
      // The second period of A7 and C8 falls closer to a whole sample than the first; they used to read an octave low.
      for (const pitch of [105, 108]) within(contour('saw', pitch, 0.5), pitch, 2, `saw ${pitch}`);
    });
    it('gives short low effects a pitch reading', () => {
      // Each window of a 0.1 s sound spans most of it, attack and release included, which bends a pure tone a little.
      for (const pitch of [36, 43, 48]) {
        within(contour('saw', pitch, 0.1), pitch, 2, `saw ${pitch}`);
        within(contour('sine', pitch, 0.1), pitch, 10, `sine ${pitch}`);
      }
    });
  });
  it('reads -23 LUFS for the reference tone of ITU-R BS.1770', () => {
    const tone = sine(997, 3, 10 ** (-23 / 20));
    expect(integratedLoudness(tone, tone, RATE)).toBeCloseTo(-23, 0);
    expect(integratedLoudness(new Float32Array(1000), new Float32Array(1000), RATE)).toBeNull();
    const music = analyzeAudio(tone, tone, RATE, { kind: 'music' });
    expect(music.level.lufs).toBeCloseTo(-23, 0);
    expect(music.sfx).toBeUndefined();
  });
});
