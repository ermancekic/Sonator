// Browser-safe. Turns a parsed MIDI file into a Sonator song: tracks with instruments chosen from the General MIDI
// program, drums mapped onto the kit lanes, notes cut into reusable patterns (identical chunks become one pattern).
import { LIMITS } from './rules.js';
import { DEFAULT_MASTER, DRUM_KITS, findInstrument, findKit } from './presets.js';
import { SCALES } from './theory.js';
import { PPQ, type MusicDocument, type Note, type Pattern, type SongKey, type Track } from './types.js';
import type { ParsedMidi } from './midi.js';

/** General MIDI program ranges and the built-in instrument that comes closest. */
const PROGRAMS: [number, number, string][] = [
  [0, 7, 'e-piano'], [8, 11, 'bell'], [12, 13, 'marimba'], [14, 15, 'bell'], [16, 23, 'organ'], [24, 31, 'pluck'],
  [32, 37, 'fm-bass'], [38, 39, 'acid-bass'], [40, 55, 'string-pad'], [56, 63, 'saw-lead'], [64, 79, 'soft-lead'],
  [80, 80, 'chip-lead'], [81, 87, 'saw-lead'], [88, 95, 'warm-pad'], [96, 103, 'glass-pad'], [104, 119, 'pluck'], [120, 127, 'noise-sweep'],
];
/** General MIDI drum keys outside the kit, moved to the lane that plays the same role. */
const DRUM_ALIASES: Record<number, number> = { 35: 36, 40: 38, 41: 45, 43: 45, 44: 42, 48: 47, 52: 49, 55: 49, 57: 49, 53: 51, 59: 51, 54: 70, 69: 70, 82: 70, 75: 37, 76: 37, 77: 37 };
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJOR_BY_FIFTHS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_BY_FIFTHS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];

export interface MidiImportReport { tracks: { name: string; id: string; kind: 'synth' | 'drums'; instrument: string; notes: number; patterns: number }[]; droppedNotes: number; key: string; keySource: 'file' | 'detected'; bars: number }

/** The key from the file's key signature, or the major or minor key whose scale covers most of the sounding notes. */
function detectKey(midi: ParsedMidi): { key: SongKey; source: 'file' | 'detected' } {
  if (midi.key && midi.key.fifths >= -7 && midi.key.fifths <= 7) {
    // Minor keys are named from their own signature, so five sharps give G# minor, not Ab minor.
    if (midi.key.minor) return { key: { tonic: MINOR_BY_FIFTHS[midi.key.fifths + 7], scale: 'minor' }, source: 'file' };
    return { key: { tonic: MAJOR_BY_FIFTHS[midi.key.fifths + 7], scale: 'major' }, source: 'file' };
  }
  const weights = new Float64Array(12);
  for (const track of midi.tracks) if (track.channel !== 9) for (const note of track.notes) weights[note.pitch % 12] += note.length;
  let best = { tonic: 0, scale: 'major', score: -1 };
  for (const scale of ['major', 'minor']) {
    for (let tonic = 0; tonic < 12; tonic++) {
      let score = SCALES[scale].reduce((sum, step) => sum + weights[(tonic + step) % 12], 0);
      score += weights[tonic] * 0.5; // the tonic itself tips the balance between relative keys
      if (score > best.score + 1e-9) best = { tonic, scale, score };
    }
  }
  return { key: { tonic: NAMES[best.tonic], scale: best.scale }, source: 'detected' };
}

/** A song from a parsed MIDI file. patternBars is the chunk length for patterns (it grows when a track needs more than 64). */
export function songFromMidi(midi: ParsedMidi, options: { patternBars?: number; seed?: number } = {}): { document: MusicDocument; report: MidiImportReport } {
  const { key, source: keySource } = detectKey(midi);
  const timeSignature: [number, number] = [2, 4, 8, 16].includes(midi.timeSignature[1]) && midi.timeSignature[0] >= 1 && midi.timeSignature[0] <= 12 ? midi.timeSignature : [4, 4];
  const bpm = Math.min(300, Math.max(20, Math.round(midi.bpm * 100) / 100));
  const barTicks = PPQ * 4 * timeSignature[0] / timeSignature[1];
  const scale = PPQ / midi.ppq;
  const maxBarsByTime = Math.floor(LIMITS.songMinutes * 60 / (60 / bpm * 4 * timeSignature[0] / timeSignature[1]));
  const songBarsLimit = Math.min(LIMITS.songBars, maxBarsByTime);
  const end = Math.max(1, ...midi.tracks.flatMap(track => track.notes.map(note => Math.round((note.start + note.length) * scale))));
  const bars = Math.max(1, Math.min(songBarsLimit, Math.ceil(end / barTicks)));
  const kitLanes = new Set(DRUM_KITS[0].kit.lanes.map(lane => lane.midi));
  const tracks: Track[] = [];
  const report: MidiImportReport = { tracks: [], droppedNotes: 0, key: `${key.tonic} ${key.scale}`, keySource, bars };
  const used = new Set<string>();
  for (const source of midi.tracks.slice(0, LIMITS.tracks)) {
    const drums = source.channel === 9;
    const base = (source.name || (drums ? 'drums' : 'track')).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'track';
    let id = base, n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    // Notes on the song grid; drum keys the kit lacks move to the lane with the same role, the rest are dropped.
    const notes: Note[] = [];
    for (const note of source.notes) {
      const start = Math.round(note.start * scale);
      if (start >= bars * barTicks) { report.droppedNotes++; continue; }
      let pitch = note.pitch;
      if (drums) { pitch = kitLanes.has(pitch) ? pitch : DRUM_ALIASES[pitch] ?? -1; if (pitch < 0) { report.droppedNotes++; continue; } }
      notes.push({ start, length: Math.max(1, Math.min(LIMITS.patternBars * barTicks, Math.round(note.length * scale))), pitch, velocity: Math.min(127, Math.max(1, note.velocity)) });
    }
    if (!notes.length) continue;
    // Cut into chunks; identical chunks share one pattern. Longer chunks when a track would need too many patterns.
    let chunkBars = options.patternBars ?? 4;
    let patterns: Pattern[] = [], clips: { bar: number; patternId: string }[] = [];
    for (;;) {
      const byContent = new Map<string, string>();
      patterns = []; clips = [];
      for (let first = 1; first <= bars; first += chunkBars) {
        const from = (first - 1) * barTicks, to = Math.min(bars, first + chunkBars - 1) * barTicks;
        const inChunk = new Map<string, Note>();
        for (const note of notes) {
          if (note.start < from || note.start >= to) continue;
          const local = { ...note, start: note.start - from };
          const keyOf = `${local.start}:${local.pitch}`;
          const existing = inChunk.get(keyOf);
          if (!existing || existing.length < local.length) inChunk.set(keyOf, local);
        }
        if (!inChunk.size) continue;
        const chunkNotes = [...inChunk.values()].sort((a, b) => a.start - b.start || a.pitch - b.pitch).slice(0, LIMITS.notesPerPattern);
        const length = Math.min(chunkBars, bars - first + 1);
        const content = `${length}|${chunkNotes.map(note => `${note.start}:${note.length}:${note.pitch}:${note.velocity}`).join(',')}`;
        let patternId = byContent.get(content);
        if (!patternId) {
          patternId = `P${patterns.length + 1}`;
          byContent.set(content, patternId);
          patterns.push({ id: patternId, name: patternId, bars: length, notes: chunkNotes });
        }
        clips.push({ bar: first, patternId });
      }
      if (patterns.length <= LIMITS.patternsPerTrack || chunkBars >= LIMITS.patternBars) break;
      chunkBars = Math.min(LIMITS.patternBars, chunkBars * 2);
    }
    if (patterns.length > LIMITS.patternsPerTrack) { report.droppedNotes += patterns.slice(LIMITS.patternsPerTrack).reduce((sum, pattern) => sum + pattern.notes.length, 0); patterns = patterns.slice(0, LIMITS.patternsPerTrack); clips = clips.filter(clip => patterns.some(pattern => pattern.id === clip.patternId)); }
    const common = { id, name: source.name || id, volume: -8, pan: 0, muted: false, locked: false, sends: { reverb: 0, delay: 0 }, patterns, clips };
    if (drums) {
      tracks.push({ ...common, kind: 'drums', kit: findKit('electro')! });
      report.tracks.push({ name: common.name, id, kind: 'drums', instrument: 'electro', notes: notes.length, patterns: patterns.length });
    } else {
      const program = source.program ?? 0;
      const instrument = PROGRAMS.find(([low, high]) => program >= low && program <= high)?.[2] ?? 'soft-lead';
      // Enough voices for the densest moment of the part.
      const edges = notes.flatMap(note => [[note.start, 1], [note.start + note.length, -1]] as [number, number][]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let current = 0, voices = 1;
      for (const [, change] of edges) { current += change; voices = Math.max(voices, current); }
      tracks.push({ ...common, kind: 'synth', patch: findInstrument(instrument)!, polyphony: Math.min(LIMITS.voicesPerTrack, Math.max(1, voices)) });
      report.tracks.push({ name: common.name, id, kind: 'synth', instrument, notes: notes.length, patterns: patterns.length });
    }
  }
  if (!tracks.length) throw new Error('MIDI_EMPTY: The file has no notes Sonator can use.');
  const document: MusicDocument = {
    kind: 'music', schemaVersion: 1, seed: options.seed ?? 1, bpm, timeSignature, key, swing: 0, bars, loop: null, tracks, master: structuredClone(DEFAULT_MASTER),
  };
  return { document, report };
}
