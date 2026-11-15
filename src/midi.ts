// Browser-safe Standard MIDI File writer (format 1: one track for tempo and metre, then one per song track) and reader.
import { flattenTrack } from './music.js';
import { INSTRUMENTS } from './presets.js';
import { PPQ, type MusicDocument, type Patch, type SongKey } from './types.js';

const vlq = (value: number): number[] => {
  const bytes = [value & 0x7f];
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
};
const text = (value: string) => [...new TextEncoder().encode(value.slice(0, 120))];
const meta = (type: number, data: number[]) => [0xff, type, ...vlq(data.length), ...data];
const chunk = (id: string, data: number[]) => [...id].map(char => char.charCodeAt(0)).concat([(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255], data);

/** Channels 0-15 without 9, which General MIDI reserves for drums. */
const MELODIC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
const LETTER_FIFTHS: Record<string, number> = { F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5 };
const MINOR_SCALES = ['minor', 'dorian', 'phrygian', 'locrian', 'harmonic-minor', 'melodic-minor', 'minor-pentatonic', 'blues'];
/** A key signature only knows major and minor, so the key itself travels in a text event as well. */
const KEY_TEXT = /^Sonator key: ([A-G][#b]?) ([a-z-]+)$/;
/** How far the render plays a flam's grace note before the hit (FLAM_SECONDS in src/dsp/render.ts). */
const FLAM_SECONDS = 0.025;
/**
 * General MIDI programs (0-based) of the built-in instruments, each inside the range the importer maps back to the same
 * instrument. The other instruments take the program of their group.
 */
const GM_PROGRAMS: Record<string, number> = {
  'e-piano': 4, bell: 14, marimba: 12, organ: 16, pluck: 24, 'fm-bass': 34, 'acid-bass': 38, 'string-pad': 50,
  'saw-lead': 81, 'soft-lead': 73, 'chip-lead': 80, 'warm-pad': 89, 'glass-pad': 98, 'noise-sweep': 122,
};
const GROUP_PROGRAMS: Record<string, number> = { chip: 80, lead: 81, bass: 38, keys: 4, pad: 89, fx: 122 };

/** A patch's parameters by dotted path, lists as one value, so two patches can be compared parameter by parameter. */
function parameters(value: unknown, path = '', into = new Map<string, string>()): Map<string, string> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) for (const [key, inner] of Object.entries(value)) parameters(inner, `${path}.${key}`, into);
  else into.set(path, JSON.stringify(value));
  return into;
}
const PRESET_PARAMETERS = INSTRUMENTS.map(({ name, group, patch }) => ({ name, group, parameters: parameters(patch) }));

/**
 * The General MIDI program for a track's patch: that of the built-in instrument it is, or differs from in the fewest
 * parameters (an edited or project instrument keeps the program of the preset it resembles most).
 */
function gmProgram(patch: Patch): number {
  const own = parameters(patch);
  let best = PRESET_PARAMETERS[0], fewest = Infinity;
  for (const preset of PRESET_PARAMETERS) {
    let differ = 0;
    for (const [path, value] of preset.parameters) if (own.get(path) !== value) differ++;
    if (differ < fewest) { best = preset; fewest = differ; }
  }
  return GM_PROGRAMS[best.name] ?? GROUP_PROGRAMS[best.group] ?? 0;
}

/**
 * The key signature of a spelt tonic in fifths (sharps positive, flats negative): each sharp on the letter adds seven,
 * each flat takes seven away, and a minor key has three fewer than its tonic's major (Gb major -6, Eb minor -6, C# major 7).
 */
export function keyFifths(tonic: string, minor: boolean): number {
  const accidental = tonic[1] === '#' ? 1 : tonic[1] === 'b' ? -1 : 0;
  let fifths = (LETTER_FIFTHS[tonic[0]?.toUpperCase()] ?? 0) + 7 * accidental - (minor ? 3 : 0);
  if (fifths > 7) fifths -= 12;
  if (fifths < -7) fifths += 12;
  return fifths;
}

/** The key signature of a key: modes and the other scales take that of their parallel major or minor. */
export function keySignature(key: SongKey): { fifths: number; minor: boolean } {
  const minor = MINOR_SCALES.includes(key.scale);
  return { fifths: keyFifths(key.tonic, minor), minor };
}

/**
 * The song as a MIDI file: notes, tempo, time signature and key, a General MIDI program per melodic track, without the
 * synth sounds. A key other than major or minor also goes into a text event ("Sonator key: D dorian") that the
 * importer reads back. Muted tracks are included so the file holds the whole arrangement; swing is a playback setting
 * and is not baked in.
 */
export function encodeMidi(doc: MusicDocument): Uint8Array {
  const microseconds = Math.round(60_000_000 / doc.bpm);
  const { fifths, minor } = keySignature(doc.key);
  const [numerator, denominator] = doc.timeSignature;
  // MIDI clocks (24 per quarter) per metronome click: the beat, or the dotted beat of compound meters (36 in 6/8).
  const click = (numerator % 3 === 0 && numerator > 3 && denominator >= 8 ? 3 : 1) * 96 / denominator;
  const named = doc.key.scale !== 'major' && doc.key.scale !== 'minor';
  const tracks: number[][] = [[
    0, ...meta(0x51, [(microseconds >>> 16) & 255, (microseconds >>> 8) & 255, microseconds & 255]),
    0, ...meta(0x58, [numerator, Math.log2(denominator), click, 8]),
    0, ...meta(0x59, [fifths & 255, minor ? 1 : 0]),
    ...(named ? [0, ...meta(0x01, text(`Sonator key: ${doc.key.tonic} ${doc.key.scale}`))] : []),
    0, ...meta(0x2f, []),
  ]];
  // The render plays a flam's grace note 25 ms early; in ticks at the song tempo that is at least one tick.
  const grace = Math.max(1, Math.round(FLAM_SECONDS * doc.bpm / 60 * PPQ));
  let melodic = 0;
  for (const track of doc.tracks) {
    // Drums play on channel 10, melodic tracks on the other fifteen; from the sixteenth on they continue on the next
    // port with the same channels, so no two melodic tracks share a channel.
    const index = track.kind === 'drums' ? -1 : melodic++;
    const channel = index < 0 ? 9 : MELODIC_CHANNELS[index % MELODIC_CHANNELS.length];
    const port = index < 0 ? 0 : Math.floor(index / MELODIC_CHANNELS.length);
    const notes: { start: number; end: number; pitch: number; velocity: number }[] = [];
    for (const note of flattenTrack(doc, track)) {
      // Retriggers and flams are written out as the notes they play, so the file sounds like the render: equal hits
      // placed as the render places them, never more hits than the note has ticks.
      const hits = Math.max(1, Math.min(note.ret ?? 1, note.length));
      for (let hit = 0; hit < hits; hit++) {
        notes.push({ start: note.start + Math.round(hit * note.length / hits), end: note.start + Math.round((hit + 1) * note.length / hits), pitch: note.pitch, velocity: note.velocity });
      }
      // Like the render, a grace note that would start before the song starts with it; only one that would start with
      // the hit itself is left out.
      if (note.flam && note.start > 0) notes.push({ start: Math.max(0, note.start - grace), end: note.start, pitch: note.pitch, velocity: Math.max(1, Math.round(note.velocity * 0.55)) });
    }
    // A key sounds once per channel: a note that starts while the same pitch still sounds ends that one and keeps the
    // later end, so every note-off belongs to the note-on before it.
    notes.sort((a, b) => a.pitch - b.pitch || a.start - b.start || b.end - a.end);
    for (let i = 1; i < notes.length; i++) {
      const before = notes[i - 1], note = notes[i];
      if (note.pitch !== before.pitch || note.start >= before.end) continue;
      note.end = Math.max(note.end, before.end);
      before.end = note.start;
    }
    const events = notes.filter(note => note.end > note.start).flatMap(note => [
      { tick: note.start, order: 1, bytes: [0x90 | channel, note.pitch, note.velocity] },
      { tick: note.end, order: 0, bytes: [0x80 | channel, note.pitch, 0] },
    ]);
    // At the same tick a note ends before the next one starts, so repeated notes retrigger.
    events.sort((a, b) => a.tick - b.tick || a.order - b.order || a.bytes[1] - b.bytes[1]);
    const data = [0, ...meta(0x03, text(track.name))];
    if (port) data.push(0, ...meta(0x21, [port]));
    if (track.kind === 'synth') data.push(0, 0xc0 | channel, gmProgram(track.patch));
    let last = 0;
    for (const event of events) { data.push(...vlq(event.tick - last), ...event.bytes); last = event.tick; }
    data.push(0, ...meta(0x2f, []));
    tracks.push(data);
  }
  return Uint8Array.from([...chunk('MThd', [0, 1, (tracks.length >>> 8) & 255, tracks.length & 255, (PPQ >>> 8) & 255, PPQ & 255]), ...tracks.flatMap(data => chunk('MTrk', data))]);
}

export interface ParsedMidiNote { start: number; length: number; pitch: number; velocity: number; channel: number }
export interface ParsedMidiTrack { name: string; channel: number; program: number | null; notes: ParsedMidiNote[] }
export interface ParsedMidi {
  format: 0 | 1 | 2; ppq: number;
  /** The first tempo, 120 when the file sets none. */
  bpm: number;
  tempoChanges: { tick: number; bpm: number }[];
  /** The first time signature, 4/4 when the file sets none. */
  timeSignature: [number, number];
  meterChanges: { tick: number; timeSignature: [number, number] }[];
  key: { fifths: number; minor: boolean } | null;
  /** The key with its mode from the text event Sonator writes ("Sonator key: D dorian"); null without one. */
  sonatorKey: SongKey | null;
  /** Only tracks with notes; a format 0 file is split into one track per channel. */
  tracks: ParsedMidiTrack[];
}

interface Timed<T> { tick: number; value: T }
interface TrackEvents {
  name: string; notes: ParsedMidiNote[];
  /** The MIDI port of the port prefix event, 0 without one: channels repeat on every port. */
  port: number;
  /** Program changes per channel. */
  programs: Timed<number>[][];
  tempos: Timed<number>[]; signatures: Timed<[number, number]>[]; keys: Timed<{ fifths: number; minor: boolean }>[]; keyTexts: Timed<SongKey>[];
}

function fail(message: string): never { throw new Error(`MIDI_FORMAT: ${message}`); }

/**
 * Reads a Standard MIDI File into notes per track, with tempo, time signature and key; ticks keep the file's
 * resolution (ppq). A note lasts at least one tick; one still sounding when its track ends stops at the track's last
 * event. A track's channel is the one most of its notes use, its program the first program change on that channel, in
 * the track or else in any track on the same port. SMPTE timing and damaged or truncated files are rejected.
 */
export function parseMidi(bytes: Uint8Array): ParsedMidi {
  const id = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const u16 = (offset: number) => (bytes[offset] << 8) | bytes[offset + 1];
  const u32 = (offset: number) => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  if (bytes.length < 14 || id(0) !== 'MThd' || u32(4) < 6) fail('Not a Standard MIDI File.');
  const format = u16(8), declared = u16(10), division = u16(12);
  if (format > 2) fail(`Unknown file format ${format}.`);
  if (division & 0x8000) fail('SMPTE time division is not supported, only ticks per quarter note.');
  if (!division) fail('The time division is zero.');
  // Chunks other than MTrk are skipped, as the format asks; a file that ends before its last track is truncated.
  const read: TrackEvents[] = [];
  for (let offset = 8 + u32(4); read.length < declared;) {
    if (offset + 8 > bytes.length) fail('The file is truncated.');
    const body = offset + 8, end = body + u32(offset + 4);
    if (end > bytes.length) fail('The file is truncated.');
    if (id(offset) === 'MTrk') read.push(readTrack(bytes, body, end));
    offset = end;
  }
  const earliest = <T>(lists: Timed<T>[][]) => lists.flat().sort((a, b) => a.tick - b.tick);
  const tempoChanges = earliest(read.map(track => track.tempos)).map(({ tick, value }) => ({ tick, bpm: value }));
  const tracks: ParsedMidiTrack[] = [];
  for (const track of read) {
    const channels = [...new Set(track.notes.map(note => note.channel))].sort((a, b) => a - b);
    const groups = format === 0 && channels.length > 1 ? channels.map(channel => track.notes.filter(note => note.channel === channel)) : [track.notes];
    for (const notes of groups) {
      if (!notes.length) continue;
      const counts = new Array<number>(16).fill(0);
      for (const note of notes) counts[note.channel]++;
      const channel = counts.indexOf(Math.max(...counts)); // a tie goes to the lower channel
      const program = track.programs[channel][0] ?? earliest(read.filter(other => other.port === track.port).map(other => other.programs[channel]))[0];
      tracks.push({ name: groups.length > 1 ? `Channel ${channel + 1}` : track.name, channel, program: program?.value ?? null, notes });
    }
  }
  const signatures = earliest(read.map(track => track.signatures));
  return {
    format: format as 0 | 1 | 2, ppq: division, bpm: tempoChanges[0]?.bpm ?? 120, tempoChanges,
    timeSignature: signatures[0]?.value ?? [4, 4],
    meterChanges: signatures.map(({ tick, value }) => ({ tick, timeSignature: value })),
    key: earliest(read.map(track => track.keys))[0]?.value ?? null,
    sonatorKey: earliest(read.map(track => track.keyTexts))[0]?.value ?? null,
    tracks,
  };
}

/** Reads one MTrk chunk. Notes of the same pitch and channel are paired first in, first out. */
function readTrack(bytes: Uint8Array, start: number, end: number): TrackEvents {
  const track: TrackEvents = { name: '', notes: [], port: 0, programs: Array.from({ length: 16 }, () => []), tempos: [], signatures: [], keys: [], keyTexts: [] };
  const open = new Map<number, { start: number; velocity: number }[]>(); // by channel * 128 + pitch
  let position = start, tick = 0, status = 0, named = false, ported = false;
  const byte = () => position < end ? bytes[position++] : fail('A track is truncated.');
  const data = () => { const value = byte(); return value < 0x80 ? value : fail('A status byte stands where data belongs.'); };
  const number = () => {
    let value = 0;
    for (let i = 0; i < 4; i++) { const next = byte(); value = value * 128 + (next & 0x7f); if (next < 0x80) return value; }
    return fail('A variable-length number is longer than four bytes.');
  };
  const payload = () => {
    const length = number();
    if (position + length > end) fail('A track is truncated.');
    position += length;
    return bytes.subarray(position - length, position);
  };
  while (position < end) {
    tick += number();
    const lead = byte();
    if (lead === 0xff) {
      const type = byte(), value = payload();
      if (type === 0x2f) break; // end of track
      if (type === 0x03 && !named) { track.name = metaText(value); named = true; }
      else if (type === 0x21 && value.length >= 1 && !ported) { track.port = value[0]; ported = true; }
      else if (type === 0x01) {
        const match = KEY_TEXT.exec(metaText(value));
        if (match) track.keyTexts.push({ tick, value: { tonic: match[1], scale: match[2] } });
      } else if (type === 0x51 && value.length >= 3) {
        const microseconds = (value[0] << 16) | (value[1] << 8) | value[2];
        if (microseconds > 0) track.tempos.push({ tick, value: Math.round(60_000_000_000 / microseconds) / 1000 });
      } else if (type === 0x58 && value.length >= 2 && value[0] > 0 && value[1] <= 6) track.signatures.push({ tick, value: [value[0], 2 ** value[1]] });
      else if (type === 0x59 && value.length >= 2) {
        const fifths = (value[0] << 24) >> 24;
        if (Math.abs(fifths) <= 7 && value[1] <= 1) track.keys.push({ tick, value: { fifths, minor: value[1] === 1 } });
      }
      continue;
    }
    if (lead === 0xf0 || lead === 0xf7) { payload(); continue; } // system exclusive
    if (lead > 0xf0) fail(`Unexpected status byte 0x${lead.toString(16)}.`);
    // Running status: a data byte repeats the last channel status. Meta and sysex events in between keep it.
    if (lead >= 0x80) status = lead;
    else if (status) position--;
    else fail('A data byte has no status byte before it.');
    const kind = status & 0xf0, channel = status & 0x0f, first = data();
    const second = kind === 0xc0 || kind === 0xd0 ? 0 : data();
    const key = channel * 128 + first;
    if (kind === 0x90 && second > 0) {
      const notes = open.get(key) ?? [];
      notes.push({ start: tick, velocity: second });
      open.set(key, notes);
    } else if (kind === 0x80 || kind === 0x90) {
      const note = open.get(key)?.shift();
      if (note) track.notes.push({ start: note.start, length: Math.max(1, tick - note.start), pitch: first, velocity: note.velocity, channel });
    } else if (kind === 0xc0) track.programs[channel].push({ tick, value: first });
  }
  for (const [key, notes] of open) {
    for (const note of notes) track.notes.push({ start: note.start, length: Math.max(1, tick - note.start), pitch: key % 128, velocity: note.velocity, channel: key >> 7 });
  }
  track.notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  return track;
}

/** Text of a meta event: UTF-8 when it decodes as such, else Latin-1, which older files use. */
function metaText(data: Uint8Array): string {
  let value = '';
  try { value = new TextDecoder('utf-8', { fatal: true }).decode(data); }
  catch { for (const code of data) value += String.fromCharCode(code); }
  return value.replace(/\0/g, '').trim();
}
