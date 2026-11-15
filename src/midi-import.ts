// Browser-safe. Turns a parsed MIDI file into a Sonator song: tracks with instruments chosen from the General MIDI
// program, drums mapped onto the kit lanes, notes cut into reusable patterns (identical chunks become one pattern).
import { LIMITS } from './rules.js';
import { DEFAULT_MASTER, DRUM_KITS, findInstrument, findKit } from './presets.js';
import { SCALES } from './theory.js';
import { PPQ, type MusicDocument, type Note, type Pattern, type SongKey, type Track } from './types.js';
import { keySignature, type ParsedMidi } from './midi.js';

/** General MIDI program ranges and the built-in instrument that comes closest. */
const PROGRAMS: [number, number, string][] = [
  [0, 7, 'e-piano'], [8, 11, 'bell'], [12, 13, 'marimba'], [14, 15, 'bell'], [16, 23, 'organ'], [24, 31, 'pluck'],
  [32, 37, 'fm-bass'], [38, 39, 'acid-bass'], [40, 55, 'string-pad'], [56, 63, 'saw-lead'], [64, 79, 'soft-lead'],
  [80, 80, 'chip-lead'], [81, 87, 'saw-lead'], [88, 95, 'warm-pad'], [96, 103, 'glass-pad'], [104, 119, 'pluck'], [120, 127, 'noise-sweep'],
];
/**
 * Every General MIDI drum key from 27 to 87 on the kit lane that plays the same role: congas, bongos, timbales, cuicas
 * and surdos on the toms by register, agogos and the metronome bell on the cowbell, triangles and the bell tree on the
 * cymbals, scrapers, rattles and jingles on the shaker, slaps and scratches on the clap, clicks, sticks, wood and
 * whistles on the rim.
 */
const GM_DRUM_LANES: Record<string, number[]> = {
  kick: [35, 36], snare: [38, 40], clap: [28, 29, 30, 39], rim: [27, 31, 32, 33, 37, 71, 72, 75, 76, 77, 85], hat: [42, 44], openhat: [46],
  'tom-low': [41, 43, 45, 64, 86, 87], 'tom-mid': [47, 48, 61, 62, 63, 66, 79], 'tom-high': [50, 60, 65, 78],
  crash: [49, 52, 55, 57, 81, 84], ride: [51, 53, 59, 80], cowbell: [34, 56, 67, 68], shaker: [54, 58, 69, 70, 73, 74, 82, 83],
};
const LANE_KEYS = new Map(DRUM_KITS[0].kit.lanes.map(lane => [lane.id, lane.midi]));
const DRUM_KEYS = new Map(Object.entries(GM_DRUM_LANES).flatMap(([lane, keys]) => keys.map(key => [key, LANE_KEYS.get(lane)!] as const)));
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJOR_BY_FIFTHS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const MINOR_BY_FIFTHS = ['Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#', 'G#', 'D#', 'A#'];
/** Sixteenths and eighth triplets in ticks, and how near one of them a played note must lie to be moved onto it. */
const GRIDS = [PPQ / 4, PPQ / 3], SNAP_TICKS = 3;
/** The most tempo or time signature changes a report lists. */
const LISTED = 64;

/** A song position: bar and beat (of the time signature's unit) counted from 1, fractions allowed. */
interface Position { bar: number; beat: number }
export interface MidiImportReport {
  tracks: { name: string; id: string; kind: 'synth' | 'drums'; instrument: string; notes: number; patterns: number }[];
  /** Every note left out: drum keys no lane fits, notes past the song's length limit, patterns past the limit. */
  droppedNotes: number;
  key: string; keySource: 'file' | 'detected'; bars: number;
  /** The one tempo of the song: the file's tempo that lasts longest, kept within 20-300 bpm. */
  bpm: number;
  /** The file's tempos in order (at most 64), where they start in the song. */
  tempoChanges: (Position & { bpm: number })[];
  /** The one time signature of the song: the file's one that covers the most ticks, or the closest one Sonator allows. */
  timeSignature: [number, number];
  /** The file's time signatures in order (at most 64), where they start in the song. */
  meterChanges: (Position & { timeSignature: [number, number] })[];
  /** The file's time signature that Sonator does not allow, and the one the song uses instead. */
  meterSubstitution: { from: [number, number]; to: [number, number] } | null;
  /** Ticks (96 per quarter) the notes start later so the downbeats after a pickup land on bar lines; 0 without one. */
  pickupShift: number;
  /** Notes whose start or length moved by at most 3 ticks onto the sixteenth or eighth-triplet grid. */
  quantizedNotes: number;
  /** Drum notes moved to the kit lane with the same role, and those no lane fits (also counted in droppedNotes). */
  drumNotes: { remapped: number; dropped: number };
  /** What the import changed to fit one tempo, one time signature and the grid, in words. */
  adjustments: string[];
}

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

/** The key Sonator wrote with its mode, unless the key signature no longer matches it (the file was edited elsewhere). */
function textKey(midi: ParsedMidi): { key: SongKey; source: 'file' } | null {
  const key = midi.sonatorKey;
  if (!key || !Object.hasOwn(SCALES, key.scale)) return null;
  const signature = keySignature(key);
  if (midi.key && (midi.key.fifths !== signature.fifths || midi.key.minor !== signature.minor)) return null;
  return { key: { tonic: key.tonic, scale: key.scale }, source: 'file' };
}

interface Timed<T> { tick: number; value: T }
/**
 * The changes that take effect before end, from tick 0 on (the MIDI default until the first change): the last of
 * several at one tick, none that repeats the value before it.
 */
function effective<T>(changes: Timed<T>[], fallback: T, end: number, keyOf: (value: T) => string): Timed<T>[] {
  const all = changes[0]?.tick === 0 ? changes : [{ tick: 0, value: fallback }, ...changes];
  const result: Timed<T>[] = [];
  all.forEach((change, i) => {
    if (change.tick >= end || all[i + 1]?.tick === change.tick) return;
    if (!result.length || keyOf(change.value) !== keyOf(result[result.length - 1].value)) result.push(change);
  });
  return result;
}
/**
 * The value that covers the most up to end, each change lasting until the next and each tick counting weight(value);
 * a tie goes to the earlier value.
 */
function dominant<T>(changes: Timed<T>[], end: number, keyOf: (value: T) => string, weight: (value: T) => number): T {
  const sums = new Map<string, { value: T; sum: number }>();
  changes.forEach((change, i) => {
    const entry = sums.get(keyOf(change.value)) ?? { value: change.value, sum: 0 };
    entry.sum += Math.max(0, Math.min(end, changes[i + 1]?.tick ?? end) - change.tick) * weight(change.value);
    sums.set(keyOf(change.value), entry);
  });
  let best = { value: changes[0].value, sum: -1 };
  for (const entry of sums.values()) if (entry.sum > best.sum) best = entry;
  return best.value;
}
/**
 * The time signature Sonator allows (1-12 beats of halves, quarters, eighths or sixteenths) closest to a written one:
 * the nearest bar length, then the nearest beat unit, then more beats.
 */
function allowedMeter([beats, unit]: [number, number]): [number, number] {
  const units = [2, 4, 8, 16];
  if (beats >= 1 && beats <= 12 && units.includes(unit)) return [beats, unit];
  let best: [number, number] = [4, 4], score = [Infinity, Infinity];
  for (const candidate of units.flatMap(other => Array.from({ length: 12 }, (_, i) => [12 - i, other] as [number, number]))) {
    const next = [Math.abs(candidate[0] / candidate[1] - beats / unit), Math.abs(Math.log2(candidate[1] / unit))];
    if (next[0] < score[0] - 1e-9 || (next[0] < score[0] + 1e-9 && next[1] < score[1])) { best = candidate; score = next; }
  }
  return best;
}
/** The nearest sixteenth or eighth-triplet point when it lies at most SNAP_TICKS away, else the value; min keeps lengths above 0. */
function snap(value: number, min = 0): number {
  let best = value, distance = SNAP_TICKS + 1;
  for (const grid of GRIDS) {
    const point = Math.round(value / grid) * grid;
    if (point >= min && Math.abs(point - value) < distance) { best = point; distance = Math.abs(point - value); }
  }
  return best;
}
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * A song from a parsed MIDI file. A song has one tempo and one time signature: the tempo that lasts longest and the
 * time signature that covers the most ticks. A first time signature shorter than one bar of that one is a pickup, so
 * the notes start later and the downbeats after it land on bar lines. Note starts and lengths within 3 ticks of the
 * sixteenth or eighth-triplet grid are snapped to it. patternBars is the chunk length for patterns (it grows when a
 * track needs more than 64).
 */
export function songFromMidi(midi: ParsedMidi, options: { patternBars?: number; seed?: number } = {}): { document: MusicDocument; report: MidiImportReport } {
  const { key, source: keySource } = textKey(midi) ?? detectKey(midi);
  const scale = PPQ / midi.ppq;
  let last = 1; // the end of the music in the file's ticks
  for (const track of midi.tracks) for (const note of track.notes) last = Math.max(last, note.start + note.length);
  const bpmKey = (bpm: number) => String(Math.round(bpm * 100) / 100), meterKey = ([beats, unit]: [number, number]) => `${beats}/${unit}`;
  const tempos = effective(midi.tempoChanges.map(({ tick, bpm }) => ({ tick, value: bpm })), 120, last, bpmKey);
  const meters = effective(midi.meterChanges.map(({ tick, timeSignature }) => ({ tick, value: timeSignature })), [4, 4] as [number, number], last, meterKey);
  // How long a tempo lasts is time: ticks divided by the tempo.
  const fileBpm = Math.round(dominant(tempos, last, bpmKey, bpm => 1 / bpm) * 100) / 100;
  const bpm = Math.min(300, Math.max(20, fileBpm));
  const fileMeter = dominant(meters, last, meterKey, () => 1);
  const timeSignature = allowedMeter(fileMeter);
  const barTicks = PPQ * 4 * timeSignature[0] / timeSignature[1];
  // A first time signature shorter than one bar of the song's is a pickup: it becomes the end of bar 1.
  const pickup = Math.round((meters[1]?.tick ?? 0) * scale);
  const shift = pickup > 0 && pickup < barTicks ? barTicks - pickup : 0;
  // Notes on the song grid, snapped where they lie close to it; drum keys move to the lane that plays the same role.
  // A note stays put where its grid point already holds a note of the same pitch (a flam's grace note, a fast roll),
  // because the two would merge into one.
  let unplayable = 0;
  const converted = midi.tracks.slice(0, LIMITS.tracks).map(source => {
    const drums = source.channel === 9;
    const pitchOf = (pitch: number) => drums ? DRUM_KEYS.get(pitch) : pitch;
    const taken = new Set(source.notes.map(played => `${Math.round(played.start * scale) + shift}:${pitchOf(played.pitch)}`));
    const notes: { note: Note; moved: boolean; remapped: boolean }[] = [];
    for (const played of source.notes) {
      const pitch = pitchOf(played.pitch);
      if (pitch === undefined) { unplayable++; continue; }
      const start = Math.round(played.start * scale) + shift, length = Math.max(1, Math.round(played.length * scale));
      const bar = start - start % barTicks, grid = bar + snap(start - bar);
      const snapped = { start: grid !== start && taken.has(`${grid}:${pitch}`) ? start : grid, length: snap(length, 1) };
      taken.add(`${snapped.start}:${pitch}`);
      notes.push({
        note: { start: snapped.start, length: Math.min(LIMITS.patternBars * barTicks, snapped.length), pitch, velocity: Math.min(127, Math.max(1, played.velocity)) },
        moved: snapped.start !== start || snapped.length !== length, remapped: pitch !== played.pitch,
      });
    }
    return { source, drums, notes };
  });
  let end = 1;
  for (const track of converted) for (const { note } of track.notes) end = Math.max(end, note.start + note.length);
  const maxBarsByTime = Math.floor(LIMITS.songMinutes * 60 / (60 / bpm * 4 * timeSignature[0] / timeSignature[1]));
  const bars = Math.max(1, Math.min(LIMITS.songBars, maxBarsByTime, Math.ceil(end / barTicks)));
  const beatTicks = PPQ * 4 / timeSignature[1];
  const position = (tick: number): Position => {
    const at = Math.round(tick * scale) + shift;
    return { bar: Math.floor(at / barTicks) + 1, beat: Math.round(((at % barTicks) / beatTicks + 1) * 100) / 100 };
  };
  const tracks: Track[] = [];
  const report: MidiImportReport = {
    tracks: [], droppedNotes: unplayable, key: `${key.tonic} ${key.scale}`, keySource, bars,
    bpm, tempoChanges: tempos.slice(0, LISTED).map(change => ({ ...position(change.tick), bpm: Math.round(change.value * 100) / 100 })),
    timeSignature, meterChanges: meters.slice(0, LISTED).map(change => ({ ...position(change.tick), timeSignature: change.value })),
    meterSubstitution: meterKey(fileMeter) === meterKey(timeSignature) ? null : { from: fileMeter, to: timeSignature },
    pickupShift: shift, quantizedNotes: 0, drumNotes: { remapped: 0, dropped: unplayable }, adjustments: [],
  };
  const used = new Set<string>();
  for (const { source, drums, notes: candidates } of converted) {
    const base = (source.name || (drums ? 'drums' : 'track')).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'track';
    let id = base, n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    const notes: Note[] = [];
    for (const { note, moved, remapped } of candidates) {
      if (note.start >= bars * barTicks) { report.droppedNotes++; continue; }
      notes.push(note);
      if (moved) report.quantizedNotes++;
      if (remapped) report.drumNotes.remapped++;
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
  const said = report.adjustments;
  if (tempos.length > 1) said.push(`The file has ${tempos.length} tempos; the song keeps ${fileBpm} bpm throughout, the one that lasts longest.`);
  if (bpm !== fileBpm) said.push(`Sonator plays 20 to 300 bpm, so the song uses ${bpm} bpm instead of ${fileBpm}.`);
  if (meters.length > 1) said.push(`The file has ${meters.length} time signatures; the song keeps ${meterKey(fileMeter)} throughout, the one that covers the most of the music.`);
  if (report.meterSubstitution) said.push(`Sonator has no ${meterKey(fileMeter)} time signature; the song uses ${meterKey(timeSignature)}, the closest one it allows.`);
  if (shift) said.push(`The music before the first full bar (${plural(pickup, 'tick')}, 96 per quarter) is a pickup: the notes start ${shift} ticks later, so bar 1 begins with a rest and the downbeats after the pickup land on bar lines.`);
  if (report.quantizedNotes) said.push(`${plural(report.quantizedNotes, 'note')} moved by at most ${SNAP_TICKS} ticks onto the sixteenth or eighth-triplet grid.`);
  if (report.drumNotes.remapped) said.push(`${plural(report.drumNotes.remapped, 'drum note')} moved to the kit lane that plays the same role.`);
  if (unplayable) said.push(`Left out ${plural(unplayable, 'drum note')} on keys no kit lane fits.`);
  const document: MusicDocument = {
    kind: 'music', schemaVersion: 1, seed: options.seed ?? 1, bpm, timeSignature, key, swing: 0, bars, loop: null, tracks, master: structuredClone(DEFAULT_MASTER),
  };
  return { document, report };
}
