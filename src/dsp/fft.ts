// Browser-safe radix-2 FFT with cached tables.

interface Tables { cos: Float64Array; sin: Float64Array; reverse: Uint32Array; window: Float64Array }
const cache = new Map<number, Tables>();

function tables(size: number): Tables {
  let entry = cache.get(size);
  if (entry) return entry;
  if (size < 2 || (size & (size - 1)) !== 0) throw new Error('FFT_SIZE: The FFT size must be a power of two.');
  const bits = Math.log2(size);
  const reverse = new Uint32Array(size);
  for (let i = 0; i < size; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    reverse[i] = r;
  }
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2), window = new Float64Array(size);
  for (let i = 0; i < size / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / size); sin[i] = Math.sin(2 * Math.PI * i / size); }
  for (let i = 0; i < size; i++) window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size);
  entry = { cos, sin, reverse, window };
  cache.set(size, entry);
  return entry;
}

/** In-place forward FFT of re/im (same power-of-two length). */
export function fft(re: Float64Array, im: Float64Array) {
  const size = re.length;
  const { cos, sin, reverse } = tables(size);
  for (let i = 0; i < size; i++) {
    const j = reverse[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let half = 1; half < size; half <<= 1) {
    const step = size / (half << 1);
    for (let start = 0; start < size; start += half << 1) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step], wi = -sin[k * step];
        const a = start + k, b = a + half;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
}

export const hannWindow = (size: number) => tables(size).window;

/**
 * Power spectrum (size/2 + 1 bins) of a Hann-windowed frame starting at offset; samples beyond the end count as zero.
 * Scaled so a full-scale sine reads 1.0 (0 dB) in its bin.
 */
export function powerSpectrum(signal: Float32Array, offset: number, size: number, re: Float64Array, im: Float64Array, out: Float64Array) {
  const window = hannWindow(size);
  for (let i = 0; i < size; i++) {
    const index = offset + i;
    re[i] = index >= 0 && index < signal.length ? signal[index] * window[i] : 0;
    im[i] = 0;
  }
  fft(re, im);
  // The Hann window has a coherent gain of 0.5; a sine of amplitude 1 then peaks at size/4 in magnitude.
  const scale = 1 / ((size / 4) * (size / 4));
  for (let k = 0; k <= size / 2; k++) out[k] = (re[k] * re[k] + im[k] * im[k]) * scale;
}
