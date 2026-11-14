// Browser-safe psychoacoustics on band-energy matrices. A stem is reduced once to frames × 24 critical bands (a
// 10-minute stem at 48 kHz is about 2.7 MB), so masking between many tracks and sharpness never need the samples again.
import { powerSpectrum } from './fft.js';
import { round } from './math.js';

/** Upper edges (Hz) of Zwicker's 24 critical bands. */
export const BARK_EDGES: readonly number[] = Object.freeze([
  100, 200, 300, 400, 510, 630, 770, 920, 1080, 1270, 1480, 1720,
  2000, 2320, 2700, 3150, 3700, 4400, 5300, 6400, 7700, 9500, 12000, 15500,
]);

/**
 * Mean power per critical band and frame, scaled like powerSpectrum: a full-scale sine reads 1.0 (0 dBFS) in its band,
 * and powers of independent sources add. Frame f is centred on sample f·hop; the value is energy[f * bands + band].
 * DC and everything above 15.5 kHz, the top of the Bark scale, are left out.
 */
export interface BandMatrix { sampleRate: number; hop: number; frames: number; bands: number; energy: Float32Array }

/** The Hann window's equivalent noise bandwidth in bins: the bins of one sine sum to 1.5 times its power. */
const HANN_ENBW = 1.5;
const ACTIVE_POWER = 1e-6; // -60 dBFS

/** Band powers of a stereo render mixed to mono as (L + R) / 2, in Hann frames of fftSize (2048) every hop (1024) samples. */
export function bandMatrix(left: Float32Array, right: Float32Array, sampleRate: number, options: { fftSize?: number; hop?: number } = {}): BandMatrix {
  const size = options.fftSize ?? 2048, hop = options.hop ?? 1024;
  if (!(sampleRate > 0) || !Number.isFinite(sampleRate)) throw new Error('BAND_MATRIX_RATE: The sample rate must be a positive number.');
  if (!Number.isInteger(size) || size < 16 || (size & (size - 1)) !== 0) throw new Error('FFT_SIZE: The FFT size must be a power of two of at least 16.');
  if (!Number.isInteger(hop) || hop < 1) throw new Error('BAND_MATRIX_HOP: The hop must be a positive whole number of samples.');
  const bands = BARK_EDGES.length, half = size / 2;
  const length = Math.max(left.length, right.length);
  const frames = length ? Math.floor(length / hop) + 1 : 0;
  const bandOf = new Int8Array(half + 1).fill(-1);
  for (let k = 1, b = 0; k <= half; k++) {
    const hz = k * sampleRate / size;
    while (b < bands && hz >= BARK_EDGES[b]) b++;
    if (b === bands) break;
    bandOf[k] = b;
  }
  const energy = new Float32Array(frames * bands);
  // One frame of mono at a time: the stem is never copied whole.
  const frame = new Float32Array(size), re = new Float64Array(size), im = new Float64Array(size), spectrum = new Float64Array(half + 1);
  for (let f = 0; f < frames; f++) {
    const start = f * hop - half;
    for (let i = 0; i < size; i++) {
      const n = start + i;
      frame[i] = n < 0 ? 0 : ((n < left.length ? left[n] : 0) + (n < right.length ? right[n] : 0)) * 0.5;
    }
    powerSpectrum(frame, 0, size, re, im, spectrum);
    const row = f * bands;
    for (let k = 1; k <= half; k++) if (bandOf[k] >= 0) energy[row + bandOf[k]] += spectrum[k] / HANN_ENBW;
  }
  return { sampleRate, hop, frames, bands, energy };
}

function compatible(matrices: BandMatrix[]) {
  const [first] = matrices;
  for (const matrix of matrices) {
    if (matrix.sampleRate !== first.sampleRate || matrix.hop !== first.hop || matrix.bands !== first.bands) {
      throw new Error('BAND_MATRIX_MISMATCH: All band matrices need the same sample rate, hop and band count.');
    }
  }
  return { sampleRate: first.sampleRate, hop: first.hop, bands: first.bands, frames: Math.max(...matrices.map(matrix => matrix.frames)) };
}

/** Band powers of all matrices added, i.e. the mix of independent stems. Frame counts may differ; shorter ones count as silent. */
export function sumMatrices(matrices: BandMatrix[]): BandMatrix {
  if (!matrices.length) throw new Error('BAND_MATRIX_EMPTY: There are no band matrices to sum.');
  const { sampleRate, hop, bands, frames } = compatible(matrices);
  const sum = new Float64Array(frames * bands);
  for (const { energy } of matrices) for (let i = 0; i < energy.length; i++) sum[i] += energy[i];
  return { sampleRate, hop, frames, bands, energy: Float32Array.from(sum) };
}

export interface Audibility { id: string; audibilityPct: number; maskedBy: string | null; activeFrames: number }

/**
 * How much of each stem stays audible in the mix of all stems.
 *
 * A frame is active for a stem when the stem's total power there is above activeDb (default -60 dBFS). In an active
 * frame a band is unmasked when the stem's power in it is at least the summed power of all other stems in that band
 * minus marginDb (default 6 dB). The frame's audible share is the stem's power in unmasked bands divided by its total
 * power. audibilityPct is the mean share over active frames × 100, rounded: 100 for a stem alone, 0 without active
 * frames. The power the stem loses in a masked band is split among the other stems by their share of the power there;
 * maskedBy is the stem that takes the largest part summed over all active frames (each frame weighted equally), or
 * null when audibilityPct is 90 or more or there is no other stem.
 */
export function audibility(stems: { id: string; matrix: BandMatrix }[], options: { marginDb?: number; activeDb?: number } = {}): Audibility[] {
  if (!stems.length) return [];
  const { bands, frames } = compatible(stems.map(stem => stem.matrix));
  const margin = 10 ** (-(options.marginDb ?? 6) / 10);
  const floor = 10 ** ((options.activeDb ?? -60) / 10);
  const mix = new Float64Array(frames * bands);
  for (const { matrix: { energy } } of stems) for (let i = 0; i < energy.length; i++) mix[i] += energy[i];
  return stems.map(({ id, matrix }, s) => {
    const { energy } = matrix;
    const lost = new Float64Array(stems.length);
    let shares = 0, activeFrames = 0;
    for (let f = 0; f < matrix.frames; f++) {
      const row = f * bands;
      let total = 0;
      for (let b = 0; b < bands; b++) total += energy[row + b];
      if (!(total > floor)) continue;
      activeFrames++;
      let audible = 0;
      for (let b = 0; b < bands; b++) {
        const own = energy[row + b], others = Math.max(0, mix[row + b] - own);
        if (own >= others * margin) { audible += own; continue; }
        // Masked: others > 0 here, since own >= 0 always passes against silence.
        for (let t = 0; t < stems.length; t++) {
          const masker = stems[t].matrix;
          if (t !== s && f < masker.frames) lost[t] += (own / total) * (masker.energy[row + b] / others);
        }
      }
      shares += audible / total;
    }
    const audibilityPct = activeFrames ? Math.round(shares / activeFrames * 100) : 0;
    let maskedBy: string | null = null;
    if (audibilityPct < 90) {
      let most = 0;
      for (let t = 0; t < stems.length; t++) if (lost[t] > most) { most = lost[t]; maskedBy = stems[t].id; }
    }
    return { id, audibilityPct, maskedBy, activeFrames };
  });
}

/** Playback level assumed for the hearing threshold: a full-scale sine at 96 dB SPL, as in the MPEG-1 psychoacoustic model. */
const FULL_SCALE_SPL = 96;
/** Per band: z·g(z) with the DIN 45692 weighting, the threshold-in-quiet power (Terhardt) and its 0.23th power. */
const SHARPNESS_BANDS = BARK_EDGES.map((upper, b) => {
  const z = b + 0.5, khz = ((b ? BARK_EDGES[b - 1] : 0) + upper) / 2000;
  const thresholdSpl = 3.64 * khz ** -0.8 - 6.5 * Math.exp(-0.6 * (khz - 3.3) ** 2) + 1e-3 * khz ** 4;
  const quiet = 10 ** ((thresholdSpl - FULL_SCALE_SPL) / 10);
  return { weight: z * (z > 15.8 ? 0.15 * Math.exp(0.42 * (z - 15.8)) + 0.85 : 1), quiet, scale: quiet ** 0.23 };
});

/**
 * Psychoacoustic sharpness in acum (approximation of DIN 45692 from band energies), averaged over audible frames; null for silence.
 *
 * Specific loudness per band follows Zwicker's power law with his threshold term, N' ∝ E_TQ^0.23·((0.5 + 0.5·E/E_TQ)^0.23 − 1),
 * which is ∝ E^0.23 well above the hearing threshold E_TQ and 0 below it, so leakage and noise floors far down do not
 * pull the result up. S = 0.11 · Σ N'(z)·g(z)·z / Σ N'(z) with z the band centre in Bark, per frame whose total power
 * exceeds -60 dBFS, averaged over those frames and rounded to 2 digits. A 1 kHz tone reads about 0.94, white noise about 3.
 */
export function sharpness(matrix: BandMatrix): number | null {
  if (matrix.bands !== SHARPNESS_BANDS.length) throw new Error('BAND_MATRIX_BANDS: Sharpness needs the 24 critical bands of bandMatrix.');
  const { frames, bands, energy } = matrix;
  let sum = 0, counted = 0;
  for (let f = 0; f < frames; f++) {
    const row = f * bands;
    let total = 0;
    for (let b = 0; b < bands; b++) total += energy[row + b];
    if (!(total > ACTIVE_POWER)) continue;
    let loudness = 0, weighted = 0;
    for (let b = 0; b < bands; b++) {
      const { quiet, scale, weight } = SHARPNESS_BANDS[b];
      const specific = scale * ((0.5 + 0.5 * energy[row + b] / quiet) ** 0.23 - 1);
      if (specific > 0) { loudness += specific; weighted += specific * weight; }
    }
    if (loudness > 0) { sum += 0.11 * weighted / loudness; counted++; }
  }
  return counted ? round(sum / counted, 2) : null;
}
