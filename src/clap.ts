// Node-only. Optional CLAP text–audio scoring: ranks renders by how well they match a description. transformers.js is
// an optional dependency loaded on first use, so Sonator runs and type-checks without it.
import { round } from './dsp/math.js';

export interface AudioEmbedder {
  embedText(texts: string[]): Promise<Float32Array[]>;
  /** Clips are mono at 48 kHz; anything past 10 s is cut off. */
  embedAudio(clips: Float32Array[]): Promise<Float32Array[]>;
}

const PACKAGE = '@huggingface/transformers';
const DEFAULT_MODEL = 'Xenova/clap-htsat-unfused';
const CLAP_RATE = 48000;
const CLIP_SAMPLES = 10 * CLAP_RATE;
/** Stands in for an empty clip: the CLAP feature extractor never finishes padding a zero-length waveform. */
const SILENCE = new Float32Array(CLAP_RATE / 10);

/** The slice of the transformers.js API used here, typed locally so the package can be missing. */
interface Tensor { data: ArrayLike<number>; dims: number[] }
type Inputs = Record<string, unknown>;
interface Pretrained<T> { from_pretrained(model: string, options?: Record<string, unknown>): Promise<T> }
interface Transformers {
  env: { cacheDir: string | null };
  AutoTokenizer: Pretrained<(texts: string[], options: { padding: boolean; truncation: boolean }) => Inputs>;
  AutoProcessor: Pretrained<(audio: Float32Array) => Promise<Inputs>>;
  ClapTextModelWithProjection: Pretrained<(inputs: Inputs) => Promise<{ text_embeds: Tensor }>>;
  ClapAudioModelWithProjection: Pretrained<(inputs: Inputs) => Promise<{ audio_embeds: Tensor }>>;
}

const loaded = new Map<string, Promise<AudioEmbedder>>();
const describe = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Loads CLAP once per model and cache directory. The first use downloads the 8-bit weights from Hugging Face (about
 * 155 MB for the default model) into cacheDir, or into the transformers.js package folder when none is given.
 */
export async function loadClap(options: { cacheDir?: string; model?: string } = {}): Promise<AudioEmbedder> {
  const model = options.model ?? DEFAULT_MODEL;
  const key = `${model}\n${options.cacheDir ?? ''}`;
  let embedder = loaded.get(key);
  if (!embedder) {
    const loading = open(model, options.cacheDir);
    loaded.set(key, loading);
    // A failed load is forgotten so the next call can try again.
    loading.catch(() => { if (loaded.get(key) === loading) loaded.delete(key); });
    embedder = loading;
  }
  return embedder;
}

async function open(model: string, cacheDir: string | undefined): Promise<AudioEmbedder> {
  let lib: Transformers;
  try {
    lib = await import(PACKAGE) as Transformers;
  } catch (error) {
    throw new Error(`CLAP_UNAVAILABLE: The optional package ${PACKAGE} could not be loaded (${describe(error)}). Install it with "npm install ${PACKAGE}" to score sounds against text.`, { cause: error });
  }
  if (cacheDir) lib.env.cacheDir = cacheDir;
  try {
    const weights = { dtype: 'q8' };
    const [tokenizer, processor, textModel, audioModel] = await Promise.all([
      lib.AutoTokenizer.from_pretrained(model),
      lib.AutoProcessor.from_pretrained(model),
      lib.ClapTextModelWithProjection.from_pretrained(model, weights),
      lib.ClapAudioModelWithProjection.from_pretrained(model, weights),
    ]);
    return {
      async embedText(texts) {
        if (!texts.length) return [];
        const { text_embeds } = await textModel(tokenizer(texts, { padding: true, truncation: true }));
        return normalisedRows(text_embeds);
      },
      async embedAudio(clips) {
        const embeddings: Float32Array[] = [];
        // One clip at a time: the feature extractor takes a single waveform.
        for (const clip of clips) {
          const { audio_embeds } = await audioModel(await processor(clip.length ? clip.subarray(0, CLIP_SAMPLES) : SILENCE));
          embeddings.push(...normalisedRows(audio_embeds));
        }
        return embeddings;
      },
    };
  } catch (error) {
    throw new Error(`CLAP_UNAVAILABLE: The CLAP model "${model}" could not be loaded (${describe(error)}). The first use downloads it from Hugging Face; check the network connection and the cache directory, or reinstall ${PACKAGE}.`, { cause: error });
  }
}

/** Splits a [rows, width] tensor into unit-length vectors. */
function normalisedRows({ data, dims }: Tensor): Float32Array[] {
  const width = dims[dims.length - 1];
  return Array.from({ length: Math.floor(data.length / width) }, (_, r) => {
    const row = new Float32Array(width);
    let norm = 0;
    for (let i = 0; i < width; i++) { row[i] = data[r * width + i]; norm += row[i] * row[i]; }
    norm = Math.sqrt(norm);
    if (norm > 0) for (let i = 0; i < width; i++) row[i] /= norm;
    return row;
  });
}

/** Linear-interpolation resampling; the result has round(length · to / from) samples. */
export function resample(mono: Float32Array, from: number, to: number): Float32Array {
  if (!(from > 0) || !(to > 0) || !Number.isFinite(from) || !Number.isFinite(to)) throw new Error('RESAMPLE_RATE: Both sample rates must be positive numbers.');
  if (from === to) return mono.slice();
  const out = new Float32Array(Math.round(mono.length * to / from));
  const step = from / to, last = mono.length - 1;
  for (let i = 0; i < out.length; i++) {
    const position = i * step, index = Math.floor(position);
    out[i] = index >= last ? mono[last] : mono[index] + (mono[index + 1] - mono[index]) * (position - index);
  }
  return out;
}

/** Cosine similarity; 0 when either vector is all zeros. */
export function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new Error('COSINE_LENGTH: Both vectors need the same length.');
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
  return aa > 0 && bb > 0 ? dot / Math.sqrt(aa * bb) : 0;
}

/** Ranks candidates by CLAP similarity to the prompt, best first; each is resampled to 48 kHz and cut to its first 10 s. */
export async function rankByText(embedder: AudioEmbedder, prompt: string, candidates: { id: string; mono: Float32Array; sampleRate: number }[]): Promise<{ id: string; score: number }[]> {
  if (!candidates.length) return [];
  const [text] = await embedder.embedText([prompt]);
  const clips = candidates.map(({ mono, sampleRate }) => {
    // Cut before resampling so a long render costs no more than 10 s; one spare sample keeps the interpolation exact.
    const clip = resample(mono.subarray(0, Math.ceil(10 * sampleRate) + 1), sampleRate, CLAP_RATE);
    return clip.length > CLIP_SAMPLES ? clip.slice(0, CLIP_SAMPLES) : clip;
  });
  const audio = await embedder.embedAudio(clips);
  return candidates
    .map(({ id }, i) => ({ id, score: round(cosine(text, audio[i]), 3) }))
    .sort((a, b) => b.score - a.score);
}
