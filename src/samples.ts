// Browser-safe. Turns a stored sample (its untouched audio plus settings) into what the synth plays: the trimmed
// region with fades and gain applied, and the loop relative to it. The stored audio is never changed.
import type { SampleData, SampleInfo } from './types.js';

export const MAX_SAMPLE_SECONDS = 120;

/** Mono mix of a decoded file. */
export function toMono(left: Float32Array, right: Float32Array): Float32Array {
  const mono = new Float32Array(left.length);
  for (let i = 0; i < left.length; i++) mono[i] = (left[i] + right[i]) * 0.5;
  return mono;
}

/** Problems of a sample's settings against its length, or an empty list. */
export function sampleProblems(info: Pick<SampleInfo, 'frames' | 'trim' | 'loop' | 'root' | 'fadeIn' | 'fadeOut' | 'gain' | 'sampleRate'>): string[] {
  const problems: string[] = [];
  if (info.trim.start < 0 || info.trim.end > info.frames || info.trim.start >= info.trim.end) problems.push(`trim must lie within 0-${info.frames} frames with start before end.`);
  const length = info.trim.end - info.trim.start;
  if (info.loop && (info.loop.start < 0 || info.loop.end > length || info.loop.start >= info.loop.end)) problems.push(`loop must lie within the trimmed region (0-${length} frames) with start before end.`);
  if ((info.fadeIn + info.fadeOut) * info.sampleRate > length) problems.push('The fades are longer than the trimmed sample.');
  return problems;
}

/** The playable form of a sample. */
export function prepareSample(info: SampleInfo, audio: Float32Array): SampleData {
  const start = Math.max(0, Math.min(info.trim.start, audio.length)), end = Math.max(start, Math.min(info.trim.end, audio.length));
  const data = audio.slice(start, end);
  const gain = Math.pow(10, info.gain / 20);
  const fadeIn = Math.round(info.fadeIn * info.sampleRate), fadeOut = Math.round(info.fadeOut * info.sampleRate);
  for (let i = 0; i < data.length; i++) {
    let scale = gain;
    if (i < fadeIn) scale *= i / fadeIn;
    if (i >= data.length - fadeOut) scale *= (data.length - i) / fadeOut;
    data[i] *= scale;
  }
  return { data, sampleRate: info.sampleRate, root: info.root, loopStart: info.loop?.start ?? 0, loopEnd: info.loop?.end ?? 0 };
}
