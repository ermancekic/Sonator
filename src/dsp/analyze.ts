// Browser-safe analysis of rendered audio. This is what lets an agent that cannot hear judge a sound: every number
// is measured on the real render, never derived from the document.
import type { AnalysisReport, AssetKind, Issue } from '../types.js';
import { powerSpectrum } from './fft.js';
import { gainToDb, powerToDb, round, tan } from './math.js';

const FRAME = 2048;
const HOP = 1024;
/** Upper band edges in Hz for sub, bass, low-mid, mid, high-mid; everything above is "high". */
export const BAND_EDGES = [60, 250, 500, 2000, 6000];
const AUDIBLE = 0.001; // -60 dBFS
const CLIP = 0.9999;

export interface AnalyzeOptions {
  kind: AssetKind;
  /** Largest gain reduction of the limiter during the render, in dB. */
  limiterReductionDb?: number;
  /** The render stopped at the length cap instead of ending naturally. */
  capped?: boolean;
}

/** Integrated loudness after ITU-R BS.1770 (K-weighting, 400 ms blocks, absolute and relative gate). null under 0.4 s. */
export function integratedLoudness(left: Float32Array, right: Float32Array, sampleRate: number): number | null {
  const block = Math.round(0.4 * sampleRate), hop = Math.round(0.1 * sampleRate);
  if (left.length < block) return null;
  const shelf = (() => {
    const k = tan(Math.PI * 1681.974450955533 / sampleRate), q = 0.7071752369554196;
    const vh = 10 ** (3.999843853973347 / 20), vb = vh ** 0.4996667741545416;
    const a0 = 1 + k / q + k * k;
    return { b0: (vh + vb * k / q + k * k) / a0, b1: 2 * (k * k - vh) / a0, b2: (vh - vb * k / q + k * k) / a0, a1: 2 * (k * k - 1) / a0, a2: (1 - k / q + k * k) / a0 };
  })();
  const highpass = (() => {
    const k = tan(Math.PI * 38.13547087602444 / sampleRate), q = 0.5003270373238773;
    const a0 = 1 + k / q + k * k;
    return { b0: 1, b1: -2, b2: 1, a1: 2 * (k * k - 1) / a0, a2: (1 - k / q + k * k) / a0 };
  })();
  // Running sum of squares of the K-weighted signal, so every block is two lookups.
  const cumulative = new Float64Array(left.length + 1);
  for (const channel of [left, right]) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, u1 = 0, u2 = 0, v1 = 0, v2 = 0;
    for (let i = 0; i < channel.length; i++) {
      const x = channel[i];
      const y = shelf.b0 * x + shelf.b1 * x1 + shelf.b2 * x2 - shelf.a1 * y1 - shelf.a2 * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      const v = highpass.b0 * y + highpass.b1 * u1 + highpass.b2 * u2 - highpass.a1 * v1 - highpass.a2 * v2;
      u2 = u1; u1 = y; v2 = v1; v1 = v;
      cumulative[i + 1] += v * v;
    }
  }
  // cumulative currently holds per-sample squares of both channels; turn it into a running sum.
  for (let i = 1; i < cumulative.length; i++) cumulative[i] += cumulative[i - 1];
  const powers: number[] = [];
  for (let start = 0; start + block <= left.length; start += hop) powers.push((cumulative[start + block] - cumulative[start]) / block);
  const loudness = (power: number) => -0.691 + 10 * Math.log10(Math.max(power, 1e-20));
  const absolute = powers.filter(power => loudness(power) > -70);
  if (!absolute.length) return -70;
  const threshold = loudness(absolute.reduce((sum, power) => sum + power, 0) / absolute.length) - 10;
  const gated = absolute.filter(power => loudness(power) > threshold);
  return loudness((gated.length ? gated : absolute).reduce((sum, power) => sum + power, 0) / (gated.length || absolute.length));
}

/**
 * How periodic a slice is, by normalised autocorrelation. clarity runs from 0 (noise) to 1 (a steady tone); hz is the
 * fundamental when clarity is high enough to trust it. null when the slice is too short or too quiet to say.
 */
export function periodicity(signal: Float32Array, start: number, length: number, sampleRate: number): { hz: number | null; clarity: number } | null {
  const size = Math.min(2048, length, signal.length - start);
  if (size < 128) return null;
  let mean = 0;
  for (let i = 0; i < size; i++) mean += signal[start + i];
  mean /= size;
  let energy = 0;
  for (let i = 0; i < size; i++) { const v = signal[start + i] - mean; energy += v * v; }
  if (energy / size < 1e-6) return null;
  const minLag = Math.max(2, Math.floor(sampleRate / 6000));
  const maxLag = Math.min(Math.floor(size / 2), Math.ceil(sampleRate / 45));
  const correlation = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let cross = 0, a = 0, b = 0;
    for (let i = 0; i + lag < size; i++) {
      const x = signal[start + i] - mean, y = signal[start + i + lag] - mean;
      cross += x * y; a += x * x; b += y * y;
    }
    correlation[lag] = a > 0 && b > 0 ? cross / Math.sqrt(a * b) : 0;
  }
  // Skip the lobe around lag 0, then take the first peak that comes close to the best one (avoids octave-down errors).
  let from = minLag;
  while (from < maxLag && correlation[from] > 0.5) from++;
  let best = 0;
  for (let lag = from; lag <= maxLag; lag++) if (correlation[lag] > best) best = correlation[lag];
  const clarity = Math.min(1, Math.max(0, best));
  if (best < 0.6) return { hz: null, clarity };
  for (let lag = from; lag <= maxLag; lag++) {
    if (correlation[lag] >= best * 0.93 && correlation[lag] >= correlation[lag - 1] && correlation[lag] >= correlation[lag + 1]) {
      const left = correlation[lag - 1], mid = correlation[lag], right = correlation[lag + 1];
      const denominator = left - 2 * mid + right;
      const shift = denominator !== 0 ? 0.5 * (left - right) / denominator : 0;
      return { hz: sampleRate / (lag + Math.max(-1, Math.min(1, shift))), clarity };
    }
  }
  return { hz: null, clarity };
}
/** Fundamental frequency of a slice; null when it is too quiet or not periodic. */
export const estimatePitch = (signal: Float32Array, start: number, length: number, sampleRate: number) => periodicity(signal, start, length, sampleRate)?.hz ?? null;

/** RMS envelope in 2 ms hops over 5 ms windows of the mono mix. */
function envelope(mono: Float32Array, sampleRate: number): { values: Float64Array; hop: number } {
  const hop = Math.max(1, Math.round(0.002 * sampleRate)), window = Math.max(hop, Math.round(0.005 * sampleRate));
  const count = Math.max(1, Math.ceil(mono.length / hop));
  const values = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const begin = i * hop, end = Math.min(mono.length, begin + window);
    let sum = 0;
    for (let j = begin; j < end; j++) sum += mono[j] * mono[j];
    values[i] = Math.sqrt(sum / Math.max(1, end - begin));
  }
  return { values, hop };
}

/** Brightness (power-weighted mean frequency) and the level of the six bands of a mono signal. */
export function averageSpectrum(mono: Float32Array, sampleRate: number): { centroidHz: number; bandsDb: number[] } {
  const frames = mono.length;
  const bins = FRAME / 2 + 1;
  const re = new Float64Array(FRAME), im = new Float64Array(FRAME), spectrum = new Float64Array(bins), average = new Float64Array(bins);
  for (let offset = -HOP; offset < frames; offset += HOP) {
    powerSpectrum(mono, offset, FRAME, re, im, spectrum);
    for (let k = 0; k < bins; k++) average[k] += spectrum[k];
  }
  const bands = new Float64Array(BAND_EDGES.length + 1);
  let weighted = 0, total = 0;
  for (let k = 1; k < bins; k++) {
    const hz = k * sampleRate / FRAME;
    // Every sample lies in two half-overlapping frames, so the frame sum covers the signal frames / HOP times.
    const power = average[k] / Math.max(1, frames / HOP);
    weighted += hz * power; total += power;
    let band = 0;
    while (band < BAND_EDGES.length && hz >= BAND_EDGES[band]) band++;
    bands[band] += power;
  }
  // The Hann window spreads a sine over three bins (0.25 + 1 + 0.25), so a band sum divided by 3 is the mean square
  // of what lies in that band.
  return { centroidHz: total > 0 ? Math.round(weighted / total) : 0, bandsDb: Array.from(bands, power => round(powerToDb(power / 3), 1)) };
}

/** Level and spectrum of one stem: what the per-track table of a song analysis needs, without the costly parts. */
export function stemStats(left: Float32Array, right: Float32Array, sampleRate: number): { peakDb: number; rmsDb: number; centroidHz: number; bandsDb: number[] } {
  const mono = new Float32Array(left.length);
  let peak = 0, sumSquares = 0;
  for (let i = 0; i < left.length; i++) {
    const l = left[i], r = right[i];
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
    sumSquares += (l * l + r * r) * 0.5;
    mono[i] = (l + r) * 0.5;
  }
  return { peakDb: round(gainToDb(peak), 1), rmsDb: round(gainToDb(Math.sqrt(sumSquares / Math.max(1, left.length))), 1), ...averageSpectrum(mono, sampleRate) };
}

export function analyzeAudio(left: Float32Array, right: Float32Array, sampleRate: number, options: AnalyzeOptions): AnalysisReport {
  const frames = left.length;
  const mono = new Float32Array(frames);
  let peak = 0, sumSquares = 0, clipped = 0, first = -1, last = -1, dc = 0;
  for (let i = 0; i < frames; i++) {
    const l = left[i], r = right[i];
    const a = Math.max(Math.abs(l), Math.abs(r));
    if (a > peak) peak = a;
    if (a >= CLIP) clipped++;
    if (a >= AUDIBLE) { if (first < 0) first = i; last = i; }
    sumSquares += (l * l + r * r) * 0.5;
    mono[i] = (l + r) * 0.5;
    dc += mono[i];
  }
  const durationSec = frames / sampleRate;
  const rms = Math.sqrt(sumSquares / Math.max(1, frames));
  const leadMs = first < 0 ? durationSec * 1000 : first / sampleRate * 1000;
  const tailMs = last < 0 ? durationSec * 1000 : (frames - 1 - last) / sampleRate * 1000;

  const { centroidHz, bandsDb } = averageSpectrum(mono, sampleRate);

  const issues: Issue[] = [];
  const issue = (severity: Issue['severity'], code: string, message: string) => issues.push({ severity, code, message });
  const silent = peak < AUDIBLE;
  if (silent) issue('error', 'SILENT', 'The render is silent. Check levels, mutes and that at least one oscillator has a level above 0.');
  if (clipped > 0) issue('error', 'CLIPPING', `${clipped} samples clip at full scale. Lower gains or turn the master limiter on.`);
  const limiterReductionDb = round(options.limiterReductionDb ?? 0, 1);
  if (limiterReductionDb > 6) issue('warning', 'LIMITER_HOT', `The limiter reduces peaks by ${limiterReductionDb} dB, which squashes the sound. Lower layer or track gains.`);
  if (!silent && Math.abs(dc / Math.max(1, frames)) > 0.02) issue('warning', 'DC_OFFSET', 'The signal is not centred around zero; a narrow pulse or heavy drive causes this. Add a high-pass filter or change the duty.');
  if (options.capped && !silent) issue('warning', 'TAIL_CUT', 'The sound is cut at the length limit. Shorten releases or the reverb and delay tails.');

  const report: AnalysisReport = {
    sampleRate, durationSec: round(durationSec, 3), valid: true, issues,
    level: { peakDb: round(gainToDb(peak), 1), rmsDb: round(gainToDb(rms), 1), lufs: null, clippedSamples: clipped, limiterReductionDb },
    silence: { leadMs: Math.round(leadMs), tailMs: Math.round(tailMs) },
    spectrum: { centroidHz, bandsDb },
  };

  if (options.kind === 'music') {
    const lufs = integratedLoudness(left, right, sampleRate);
    report.level.lufs = lufs === null ? null : round(lufs, 1);
  } else {
    if (!silent && leadMs > 30) issue('warning', 'LEADING_SILENCE', `The sound starts after ${Math.round(leadMs)} ms of silence. Games trigger effects on the frame of the event; start the first layer at 0.`);
    if (!silent && tailMs > Math.max(150, durationSec * 250)) issue('warning', 'TRAILING_SILENCE', `The last ${Math.round(tailMs)} ms are silent. Shorten layer lengths or releases.`);
    if (!silent && peak < 0.1) issue('warning', 'QUIET', `The peak is only ${round(gainToDb(peak), 1)} dBFS. Raise the gain so the effect can sit in a mix.`);
    const { values, hop } = envelope(mono, sampleRate);
    let top = 0, topIndex = 0;
    for (let i = 0; i < values.length; i++) if (values[i] > top) { top = values[i]; topIndex = i; }
    let onset = 0;
    while (onset < values.length && values[onset] < top * 0.1) onset++;
    let reached = onset;
    while (reached < values.length && values[reached] < top * 0.9) reached++;
    let end = values.length - 1;
    while (end > topIndex && values[end] < top * 0.1) end--;
    const hopMs = hop / sampleRate * 1000;
    // Eight pitch readings spread over the audible part.
    const contour: (number | null)[] = [];
    let claritySum = 0, clarityCount = 0;
    if (first >= 0) {
      const span = Math.max(1, last - first + 1);
      const window = Math.min(2048, Math.max(256, Math.floor(span / 8)));
      for (let i = 0; i < 8; i++) {
        const centre = first + Math.floor(span * (i + 0.5) / 8);
        const begin = Math.max(0, Math.min(frames - window, centre - (window >> 1)));
        const reading = span >= 128 ? periodicity(mono, begin, window, sampleRate) : null;
        if (reading) { claritySum += reading.clarity; clarityCount++; }
        contour.push(reading?.hz == null ? null : Math.round(reading.hz));
      }
    }
    const voiced = contour.filter((hz): hz is number => hz !== null);
    report.sfx = {
      attackMs: silent ? 0 : Math.round((reached - onset) * hopMs),
      decayMs: silent ? 0 : Math.round((end - topIndex) * hopMs),
      noisiness: clarityCount ? round(1 - claritySum / clarityCount, 2) : 0,
      pitch: { startHz: voiced.length ? voiced[0] : null, endHz: voiced.length ? voiced[voiced.length - 1] : null, contourHz: contour },
    };
  }
  report.valid = !issues.some(entry => entry.severity === 'error');
  return report;
}
