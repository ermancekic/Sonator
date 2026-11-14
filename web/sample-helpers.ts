// Pure helpers for project samples: base64 transport, the playable form the render worker needs, root notes and the
// settings form of the samples dialog.
import { parseNote } from '../src/theory';
import type { SampleData, SampleInfo } from '../src/types';
import { msg, type Params } from './i18n';
import { noteName } from './view-helpers';

/** What GET /api/projects/:id/samples/prepared returns: trimmed, faded mono audio as base64 32-bit floats. */
export interface PreparedSamples {
  signature: string;
  samples: Record<string, { sampleRate: number; root: number; loopStart: number; loopEnd: number; data: string }>;
}

export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  // In slices: String.fromCharCode takes its characters as arguments, and arguments are limited.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Little-endian 32-bit floats from base64, each array in a buffer of its own so it can be handed to a worker. */
export function base64ToFloat32(text: string): Float32Array<ArrayBuffer> {
  const bytes = base64ToBytes(text);
  const count = bytes.length >> 2;
  if (LITTLE_ENDIAN) return new Float32Array(bytes.buffer, 0, count);
  const view = new DataView(bytes.buffer), floats = new Float32Array(count);
  for (let i = 0; i < count; i++) floats[i] = view.getFloat32(i * 4, true);
  return floats;
}

/** The project's samples as the renderer takes them. */
export function decodePreparedSamples(prepared: PreparedSamples): Map<string, SampleData> {
  return new Map(Object.entries(prepared.samples).map(([id, sample]) => [id, {
    data: base64ToFloat32(sample.data), sampleRate: sample.sampleRate, root: sample.root, loopStart: sample.loopStart, loopEnd: sample.loopEnd,
  }]));
}

/** A file name without folders and extension, as the default name of an import: "drums/kick_01.wav" is "kick_01". */
export const fileStem = (name: string) => name.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '').trim();

/** A root note from a note name (C4, F#3, Bb2) or a MIDI number (60, 61.5); null when it is neither. */
export function parseRoot(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const named = parseNote(trimmed);
  if (named !== null) return named;
  const value = Number(trimmed.replace(',', '.'));
  return /^[\d.,]+$/.test(trimmed) && Number.isFinite(value) && value >= 0 && value <= 127 ? value : null;
}
/** A root note for its field: the note name, or the number when it lies between two notes. */
export const rootText = (root: number) => Number.isInteger(root) ? noteName(root) : String(root);

/** Seconds a sample plays after trimming. */
export const sampleSeconds = (info: Pick<SampleInfo, 'trim' | 'sampleRate'>) => (info.trim.end - info.trim.start) / info.sampleRate;

/** The settings form of a sample: times in seconds as typed, the loop relative to the trimmed start. */
export interface SampleDraft {
  name: string; root: string; gain: string; fadeIn: string; fadeOut: string; trimStart: string; trimEnd: string;
  loop: boolean; loopStart: string; loopEnd: string; source: string; license: string;
}
const secondsText = (frames: number, rate: number) => String(Math.round(frames / rate * 1000) / 1000);

export function sampleDraft(info: SampleInfo): SampleDraft {
  const length = info.trim.end - info.trim.start;
  return {
    name: info.name, root: rootText(info.root), gain: String(info.gain), fadeIn: String(info.fadeIn), fadeOut: String(info.fadeOut),
    trimStart: secondsText(info.trim.start, info.sampleRate), trimEnd: secondsText(info.trim.end, info.sampleRate),
    loop: !!info.loop, loopStart: secondsText(info.loop?.start ?? 0, info.sampleRate), loopEnd: secondsText(info.loop?.end ?? length, info.sampleRate),
    source: info.source, license: info.license,
  };
}

export type SampleUpdate = Partial<Pick<SampleInfo, 'name' | 'root' | 'trim' | 'loop' | 'fadeIn' | 'fadeOut' | 'gain' | 'source' | 'license'>>;

/**
 * The PATCH body with the settings a draft changed (empty when nothing changed), or why it cannot be saved. Times
 * that were not touched keep their exact frames; typed seconds are rounded to frames.
 */
export function sampleChanges(info: SampleInfo, draft: SampleDraft): { changes: SampleUpdate } | { error: string; params?: Params } {
  const original = sampleDraft(info);
  const number = (text: string) => { const value = Number(text.trim().replace(',', '.')); return text.trim() && Number.isFinite(value) ? value : null; };
  type Time = 'trimStart' | 'trimEnd' | 'loopStart' | 'loopEnd';
  const frames = (key: Time, kept: number) => { if (draft[key] === original[key]) return kept; const value = number(draft[key]); return value === null ? null : Math.round(value * info.sampleRate); };
  // Typed seconds round to a millisecond; a value that ends up a hair past the end means the end.
  const snap = (value: number | null, end: number) => value !== null && value > end && value - end <= info.sampleRate / 1000 ? end : value;
  const name = draft.name.trim();
  if (!name || name.length > 160) return { error: msg('Der Name braucht 1 bis 160 Zeichen.') };
  const root = parseRoot(draft.root);
  if (root === null) return { error: msg('Der Grundton ist ein Notenname wie C4 oder eine MIDI-Nummer von 0 bis 127.') };
  const gain = number(draft.gain);
  if (gain === null || gain < -48 || gain > 24) return { error: msg('Der Pegel liegt zwischen -48 und 24 dB.') };
  const fadeIn = number(draft.fadeIn), fadeOut = number(draft.fadeOut);
  if (fadeIn === null || fadeOut === null || fadeIn < 0 || fadeOut < 0 || fadeIn > 10 || fadeOut > 10) return { error: msg('Blenden dauern 0 bis 10 Sekunden.') };
  const start = frames('trimStart', info.trim.start), end = snap(frames('trimEnd', info.trim.end), info.frames);
  if (start === null || end === null || start < 0 || end > info.frames || start >= end) {
    return { error: msg('Der Ausschnitt liegt zwischen 0 und {seconds} s, mit dem Anfang vor dem Ende.'), params: { seconds: secondsText(info.frames, info.sampleRate) } };
  }
  const length = end - start;
  let loop: SampleInfo['loop'] = null;
  if (draft.loop) {
    const loopStart = frames('loopStart', info.loop?.start ?? 0), loopEnd = snap(frames('loopEnd', info.loop?.end ?? length), length);
    if (loopStart === null || loopEnd === null || loopStart < 0 || loopEnd > length || loopStart >= loopEnd) {
      return { error: msg('Die Schleife liegt im Ausschnitt (0 bis {seconds} s), mit dem Anfang vor dem Ende.'), params: { seconds: secondsText(length, info.sampleRate) } };
    }
    loop = { start: loopStart, end: loopEnd };
  }
  if ((fadeIn + fadeOut) * info.sampleRate > length) return { error: msg('Die Blenden sind länger als der Ausschnitt.') };
  const source = draft.source.trim(), license = draft.license.trim();
  if (!source || source.length > 500) return { error: msg('Gib die Herkunft an (höchstens 500 Zeichen).') };
  if (!license || license.length > 200) return { error: msg('Gib die Lizenz an (höchstens 200 Zeichen).') };
  const changes: SampleUpdate = {};
  if (name !== info.name) changes.name = name;
  if (root !== info.root) changes.root = root;
  if (gain !== info.gain) changes.gain = gain;
  if (fadeIn !== info.fadeIn) changes.fadeIn = fadeIn;
  if (fadeOut !== info.fadeOut) changes.fadeOut = fadeOut;
  if (start !== info.trim.start || end !== info.trim.end) changes.trim = { start, end };
  if (JSON.stringify(loop) !== JSON.stringify(info.loop)) changes.loop = loop;
  if (source !== info.source) changes.source = source;
  if (license !== info.license) changes.license = license;
  return { changes };
}
