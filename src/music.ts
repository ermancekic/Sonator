// Browser-safe music half of the document engine: songs made of tracks, reusable patterns and clips on a bar grid.
import { PPQ } from './types.js';
import { DEFAULT_VELOCITY, formatSequence, gridOf, parseDrums, parseLines, parseSequence } from './notation.js';
import { patchProblems, withPatchParams } from './patch.js';
import { DEFAULT_MASTER, findInstrument, findKit } from './presets.js';
import {
  applyMasterChange, assign, emptyDiff, fail, inRange, isIdentifier, isName, LIMITS, masterProblems, merged, profileIssues, requireValue, resolvePatch, same,
  type EngineContext,
} from './rules.js';
import { SCALES, pitchClass } from './theory.js';
import type {
  AssetInfo, AudioDiff, Clip, CreateAssetInput, DrumKit, EditScope, Issue, MusicDocument, Note, Operation, Patch, Pattern, Track,
} from './types.js';

export const ticksPerBar = (doc: Pick<MusicDocument, 'timeSignature'>) => PPQ * 4 * doc.timeSignature[0] / doc.timeSignature[1];
export const barSeconds = (doc: Pick<MusicDocument, 'timeSignature' | 'bpm'>) => 60 / doc.bpm * 4 * doc.timeSignature[0] / doc.timeSignature[1];
/** Pattern IDs double as sequence tokens, so they must not look like "_", "-" or ".". */
export const isPatternId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(value);
const DEFAULT_INSTRUMENT = 'chip-lead';
const DEFAULT_KIT = 'electro';
export const DEFAULT_TRACK_VOLUME = -6;

// ---------------------------------------------------------------------------------------------------------------------
// Create and describe
// ---------------------------------------------------------------------------------------------------------------------

function newTrack(input: { id: string; name?: string; kind?: 'synth' | 'drums'; preset?: string; patch?: Patch; kit?: string }, context: EngineContext): Track {
  requireValue(isIdentifier(input.id), 'INVALID_ID', 'Track IDs use 1-100 letters, digits, _ or -.');
  const kind = input.kind ?? (input.kit !== undefined ? 'drums' : 'synth');
  // Several tracks add up: starting each a little below full level leaves the master bus room.
  const base = { id: input.id, name: input.name ?? input.id, volume: DEFAULT_TRACK_VOLUME, pan: 0, muted: false, locked: false, sends: { reverb: 0, delay: 0 }, patterns: [], clips: [] };
  if (kind === 'drums') {
    requireValue(input.preset === undefined && input.patch === undefined, 'INVALID_INSTRUMENT', 'A drum track takes a kit, not an instrument preset or patch.');
    const kit = findKit(input.kit ?? DEFAULT_KIT);
    if (!kit) fail('UNKNOWN_PRESET', `There is no drum kit named ${input.kit}. Use list_presets to see the names.`);
    return { ...base, kind: 'drums', kit };
  }
  requireValue(input.kit === undefined, 'INVALID_INSTRUMENT', 'A synth track takes an instrument preset or patch, not a kit.');
  const patch = resolvePatch(input, context) ?? findInstrument(DEFAULT_INSTRUMENT)!;
  return { ...base, kind: 'synth', patch, polyphony: 8 };
}

export function createMusicDocument(input: Pick<CreateAssetInput, 'seed' | 'bpm' | 'key' | 'timeSignature' | 'bars' | 'tracks'>, context: EngineContext): MusicDocument {
  const defaults = context.profile?.defaults;
  const doc: MusicDocument = {
    kind: 'music', schemaVersion: 1, seed: input.seed ?? 1,
    bpm: input.bpm ?? defaults?.bpm ?? 120,
    timeSignature: input.timeSignature ?? defaults?.timeSignature ?? [4, 4],
    key: input.key ?? defaults?.key ?? { tonic: 'C', scale: 'major' },
    swing: 0, bars: input.bars ?? 8, loop: null,
    tracks: (input.tracks ?? []).map(track => newTrack(track, context)),
    master: structuredClone(DEFAULT_MASTER),
  };
  const errors = validateMusic(doc, context).filter(issue => issue.severity === 'error');
  if (errors.length) fail('INVALID_DOCUMENT', errors.map(issue => issue.message).join(' '));
  return doc;
}

export function describeMusic(doc: MusicDocument): AssetInfo {
  const notes = doc.tracks.reduce((count, track) => count + flattenTrack(doc, track).length, 0);
  return {
    durationSec: Math.round(doc.bars * barSeconds(doc) * 1000) / 1000, tracks: doc.tracks.length, bars: doc.bars, bpm: doc.bpm,
    key: `${doc.key.tonic} ${doc.key.scale}`, notes,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------------------------------------------------

export interface TimelineNote extends Note { bar: number; patternId: string }

/** Every note of a track at its absolute tick on the song timeline, in playing order. bar is 1-based. */
export function flattenTrack(doc: Pick<MusicDocument, 'timeSignature' | 'bars'>, track: Track): TimelineNote[] {
  const barTicks = ticksPerBar(doc);
  const patterns = new Map(track.patterns.map(pattern => [pattern.id, pattern]));
  const notes: TimelineNote[] = [];
  for (const clip of track.clips) {
    const pattern = patterns.get(clip.patternId);
    if (!pattern) continue;
    const offset = (clip.bar - 1) * barTicks, window = pattern.bars * barTicks;
    for (const note of pattern.notes) {
      if (note.start >= window) continue;
      const start = offset + note.start;
      notes.push({ ...note, start, bar: Math.floor(start / barTicks) + 1, patternId: pattern.id });
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/** Compresses bar numbers into "1-4, 9". */
export function barRanges(bars: number[]): string {
  const sorted = [...new Set(bars)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let end = i;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end++;
    parts.push(end > i ? `${sorted[i]}-${sorted[end]}` : `${sorted[i]}`);
    i = end;
  }
  return parts.join(', ');
}

// ---------------------------------------------------------------------------------------------------------------------
// Validate
// ---------------------------------------------------------------------------------------------------------------------

function kitProblems(kit: DrumKit): string[] {
  if (!kit || !Array.isArray(kit.lanes) || kit.lanes.length < 1 || kit.lanes.length > 24) return ['A drum kit has 1 to 24 lanes.'];
  const problems: string[] = [];
  const ids = new Set<string>(), keys = new Set<number>();
  for (const lane of kit.lanes) {
    if (!isIdentifier(lane.id)) { problems.push('Lane IDs use 1-100 letters, digits, _ or -.'); continue; }
    if (ids.has(lane.id)) problems.push(`Lane ${lane.id} exists twice.`);
    if (keys.has(lane.midi)) problems.push(`MIDI key ${lane.midi} is used by two lanes.`);
    ids.add(lane.id); keys.add(lane.midi);
    if (!isName(lane.name)) problems.push(`Lane ${lane.id} needs a name.`);
    if (!Number.isInteger(lane.midi) || !inRange(lane.midi, 0, 127)) problems.push(`Lane ${lane.id}: midi must be a whole number between 0 and 127.`);
    if (!inRange(lane.pitch, 0, 127)) problems.push(`Lane ${lane.id}: pitch must be between 0 and 127.`);
    if (!inRange(lane.length, 0.001, 10)) problems.push(`Lane ${lane.id}: length must be between 0.001 and 10 seconds.`);
    if (!inRange(lane.gain, -60, 12) || !inRange(lane.pan, -1, 1)) problems.push(`Lane ${lane.id}: gain must be between -60 and 12 dB and pan between -1 and 1.`);
    const patch = patchProblems(lane.patch);
    if (patch.length) problems.push(`Lane ${lane.id}: ${patch.slice(0, 3).join(' ')}`);
  }
  for (const lane of kit.lanes) if (lane.choke !== undefined && !ids.has(lane.choke)) problems.push(`Lane ${lane.id} chokes ${lane.choke}, which does not exist.`);
  return problems;
}

export function validateMusic(doc: MusicDocument, context: EngineContext): Issue[] {
  const issues: Issue[] = [];
  const error = (code: string, message: string, where: Partial<Issue> = {}) => issues.push({ code, severity: 'error', message, ...where });
  const warning = (code: string, message: string, where: Partial<Issue> = {}) => issues.push({ code, severity: 'warning', message, ...where });
  if (!Number.isInteger(doc.seed) || doc.seed < 0 || doc.seed > 0xffffffff) error('INVALID_SEED', 'seed must be a whole number between 0 and 4294967295.');
  if (!inRange(doc.bpm, 20, 300)) error('INVALID_SONG', 'bpm must be between 20 and 300.');
  const [numerator, denominator] = Array.isArray(doc.timeSignature) ? doc.timeSignature : [0, 0];
  if (!Number.isInteger(numerator) || numerator < 1 || numerator > 12 || ![2, 4, 8, 16].includes(denominator)) {
    error('INVALID_SONG', 'timeSignature must be [beats, unit] with 1-12 beats and a unit of 2, 4, 8 or 16.');
    return issues;
  }
  if (pitchClass(doc.key?.tonic ?? '') === null || !SCALES[doc.key?.scale ?? '']) error('INVALID_SONG', `key needs a tonic such as C, F# or Bb and a scale out of ${Object.keys(SCALES).join(', ')}.`);
  if (!inRange(doc.swing, 0, 0.6)) error('INVALID_SONG', 'swing must be between 0 and 0.6.');
  if (!Number.isInteger(doc.bars) || doc.bars < 1 || doc.bars > LIMITS.songBars) { error('INVALID_SONG', `A song has 1 to ${LIMITS.songBars} bars.`); return issues; }
  if (inRange(doc.bpm, 20, 300) && doc.bars * barSeconds(doc) > LIMITS.songMinutes * 60) error('SONG_LENGTH', `A song may last at most ${LIMITS.songMinutes} minutes; ${doc.bars} bars at ${doc.bpm} bpm are longer.`);
  if (doc.loop !== null && (!Number.isInteger(doc.loop?.from) || !Number.isInteger(doc.loop?.to) || doc.loop.from < 1 || doc.loop.to > doc.bars || doc.loop.from > doc.loop.to)) {
    error('INVALID_LOOP', `loop needs from <= to within bars 1-${doc.bars}, or null for no loop.`);
  }
  for (const problem of masterProblems(doc.master)) error('INVALID_MASTER', problem);
  if (!Array.isArray(doc.tracks) || doc.tracks.length > LIMITS.tracks) { error('TRACK_COUNT', `A song has at most ${LIMITS.tracks} tracks.`); return issues; }
  const maxTracks = context.profile?.constraints.maxTracks;
  if (maxTracks && doc.tracks.length > maxTracks) {
    (context.profile!.constraints.locked ? error : warning)('PROFILE_TRACKS', `The song has ${doc.tracks.length} tracks, but the project profile allows ${maxTracks}.`);
  }

  const barTicks = ticksPerBar(doc);
  const trackIds = new Set<string>();
  let totalNotes = 0;
  for (const track of doc.tracks) {
    if (!isIdentifier(track.id)) { error('INVALID_ID', 'Track IDs use 1-100 letters, digits, _ or -.'); continue; }
    const where = { trackId: track.id };
    if (trackIds.has(track.id)) error('DUPLICATE_ID', `Track ${track.id} exists twice.`, where);
    trackIds.add(track.id);
    if (!isName(track.name)) error('INVALID_NAME', `Track ${track.id} needs a name of at most 160 characters.`, where);
    if (!inRange(track.volume, -60, 12)) error('INVALID_TRACK', `Track ${track.id}: volume must be between -60 and 12 dB.`, where);
    if (!inRange(track.pan, -1, 1)) error('INVALID_TRACK', `Track ${track.id}: pan must be between -1 (left) and 1 (right).`, where);
    if (!inRange(track.sends?.reverb, 0, 1) || !inRange(track.sends?.delay, 0, 1)) error('INVALID_TRACK', `Track ${track.id}: sends must be between 0 and 1.`, where);
    if (typeof track.muted !== 'boolean' || typeof track.locked !== 'boolean') error('INVALID_TRACK', `Track ${track.id}: muted and locked must be true or false.`, where);
    const lanes = new Set<number>();
    if (track.kind === 'synth') {
      if (!Number.isInteger(track.polyphony) || !inRange(track.polyphony, 1, LIMITS.voicesPerTrack)) error('INVALID_TRACK', `Track ${track.id}: polyphony must be a whole number between 1 and ${LIMITS.voicesPerTrack}.`, where);
      const problems = patchProblems(track.patch);
      if (problems.length) error('INVALID_PATCH', `Track ${track.id}: ${problems.slice(0, 4).join(' ')}`, where);
      else issues.push(...profileIssues(track.patch, context, where, `Track ${track.id}`));
    } else if (track.kind === 'drums') {
      const problems = kitProblems(track.kit);
      if (problems.length) { error('INVALID_KIT', `Track ${track.id}: ${problems.slice(0, 4).join(' ')}`, where); continue; }
      for (const lane of track.kit.lanes) lanes.add(lane.midi);
    } else { error('INVALID_TRACK', `Track ${(track as Track).id}: kind must be synth or drums.`, where); continue; }

    if (!Array.isArray(track.patterns) || track.patterns.length > LIMITS.patternsPerTrack) { error('PATTERN_COUNT', `Track ${track.id} has more than ${LIMITS.patternsPerTrack} patterns.`, where); continue; }
    const patterns = new Map<string, Pattern>();
    for (const pattern of track.patterns) {
      if (!isPatternId(pattern.id)) { error('INVALID_ID', `Track ${track.id}: pattern IDs use 1-32 letters, digits, _ or - and start with a letter or digit.`, where); continue; }
      const at = { ...where, patternId: pattern.id };
      if (patterns.has(pattern.id)) error('DUPLICATE_ID', `Track ${track.id} has pattern ${pattern.id} twice.`, at);
      patterns.set(pattern.id, pattern);
      if (!isName(pattern.name)) error('INVALID_NAME', `Pattern ${track.id}/${pattern.id} needs a name.`, at);
      if (!Number.isInteger(pattern.bars) || pattern.bars < 1 || pattern.bars > LIMITS.patternBars) { error('INVALID_PATTERN', `Pattern ${track.id}/${pattern.id}: bars must be a whole number between 1 and ${LIMITS.patternBars}.`, at); continue; }
      if (!Array.isArray(pattern.notes) || pattern.notes.length > LIMITS.notesPerPattern) { error('NOTE_COUNT', `Pattern ${track.id}/${pattern.id} has more than ${LIMITS.notesPerPattern} notes.`, at); continue; }
      const window = pattern.bars * barTicks;
      const seen = new Set<string>();
      for (const note of pattern.notes) {
        const key = `${note.start}:${note.pitch}`;
        if (!Number.isInteger(note.start) || !Number.isInteger(note.length) || !Number.isInteger(note.pitch) || !Number.isInteger(note.velocity) ||
          note.start < 0 || note.length < 1 || note.length > LIMITS.patternBars * barTicks || note.pitch < 0 || note.pitch > 127 || note.velocity < 1 || note.velocity > 127) {
          error('INVALID_NOTE', `Pattern ${track.id}/${pattern.id}: a note needs whole-number start >= 0, length >= 1 (ticks, 96 per quarter), pitch 0-127 and velocity 1-127.`, at); break;
        }
        if (note.start >= window) { error('NOTE_OUTSIDE', `Pattern ${track.id}/${pattern.id} is ${pattern.bars} bar(s) long, but a note starts at tick ${note.start}, after its end. Lengthen the pattern with update_pattern or remove the note.`, at); break; }
        if (seen.has(key)) { error('DUPLICATE_NOTE', `Pattern ${track.id}/${pattern.id} has two notes with pitch ${note.pitch} starting at tick ${note.start}.`, at); break; }
        if (track.kind === 'drums' && !lanes.has(note.pitch)) { error('UNKNOWN_LANE', `Pattern ${track.id}/${pattern.id} plays MIDI key ${note.pitch}, which is no lane of the kit.`, at); break; }
        seen.add(key);
      }
      totalNotes += pattern.notes.length;
    }
    if (!Array.isArray(track.clips) || track.clips.length > LIMITS.songBars) { error('INVALID_ARRANGEMENT', `Track ${track.id} has too many clips.`, where); continue; }
    const taken = new Map<number, string>();
    for (const clip of track.clips) {
      const pattern = patterns.get(clip.patternId);
      if (!pattern) { error('UNKNOWN_PATTERN', `Track ${track.id} places pattern ${clip.patternId}, which does not exist.`, where); continue; }
      if (!Number.isInteger(clip.bar) || clip.bar < 1) { error('INVALID_ARRANGEMENT', `Track ${track.id}: clips start on a whole bar from 1.`, where); continue; }
      const end = clip.bar + pattern.bars - 1;
      if (end > doc.bars) { error('CLIP_OUTSIDE', `Track ${track.id}: pattern ${pattern.id} on bar ${clip.bar} ends on bar ${end}, but the song has ${doc.bars} bars. Lengthen the song with song_settings bars first.`, { ...where, bar: clip.bar }); continue; }
      for (let bar = clip.bar; bar <= end; bar++) {
        if (taken.has(bar)) { error('CLIP_OVERLAP', `Track ${track.id}: patterns ${taken.get(bar)} and ${pattern.id} overlap on bar ${bar}.`, { ...where, bar }); break; }
        taken.set(bar, pattern.id);
      }
    }
    if (!track.clips.length) warning('EMPTY_TRACK', `Track ${track.id} has no clips, so it stays silent. Place a pattern with arrange.`, where);
  }
  if (doc.tracks.length === 0 || totalNotes === 0) warning('EMPTY_ASSET', 'The song has no notes yet.');
  return issues;
}

// ---------------------------------------------------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------------------------------------------------

function requireTrack(doc: MusicDocument, trackId: unknown): Track {
  const track = doc.tracks.find(entry => entry.id === trackId);
  if (!track) fail('UNKNOWN_TRACK', `Track ${String(trackId)} does not exist. Tracks: ${doc.tracks.map(entry => entry.id).join(', ') || 'none'}.`);
  return track!;
}
function requirePattern(track: Track, patternId: unknown): Pattern {
  const pattern = track.patterns.find(entry => entry.id === patternId);
  if (!pattern) fail('UNKNOWN_PATTERN', `Track ${track.id} has no pattern ${String(patternId)}. Patterns: ${track.patterns.map(entry => entry.id).join(', ') || 'none'}. Create one with add_pattern.`);
  return pattern!;
}
const sortNotes = (notes: Note[]) => notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
/** Adds notes, replacing any existing note with the same start and pitch. */
function putNotes(pattern: Pattern, notes: Note[]) {
  const byKey = new Map(pattern.notes.map(note => [`${note.start}:${note.pitch}`, note]));
  for (const note of notes) byKey.set(`${note.start}:${note.pitch}`, { start: note.start, length: note.length, pitch: note.pitch, velocity: note.velocity });
  pattern.notes = sortNotes([...byKey.values()]);
}
function coveredRange(doc: MusicDocument, pattern: Pattern, track: Track, fromBar: number, bars: number) {
  const barTicks = ticksPerBar(doc);
  requireValue(Number.isInteger(fromBar) && fromBar >= 1, 'INVALID_INPUT', 'fromBar counts bars inside the pattern from 1.');
  if (fromBar + bars - 1 > pattern.bars) {
    fail('PATTERN_LENGTH', `Pattern ${track.id}/${pattern.id} is ${pattern.bars} bar(s) long, but the notation covers bars ${fromBar}-${fromBar + bars - 1}. Lengthen it with update_pattern or write fewer bars.`);
  }
  return { from: (fromBar - 1) * barTicks, to: (fromBar - 1 + bars) * barTicks };
}

export function applyMusicOperation(doc: MusicDocument, operation: Operation, context: EngineContext): void {
  switch (operation.op) {
    case 'set_master': applyMasterChange(doc.master, operation); return;
    case 'song_settings': {
      assign(doc, operation, ['bpm', 'timeSignature', 'key', 'swing', 'bars']);
      if (operation.loop !== undefined) doc.loop = operation.loop;
      return;
    }
    case 'set_instrument': {
      const track = requireTrack(doc, operation.trackId);
      if (track.kind === 'synth') {
        requireValue(operation.laneId === undefined && operation.kit === undefined, 'INVALID_INSTRUMENT', `Track ${track.id} is a synth track: give preset or patch, no kit or laneId.`);
        const patch = resolvePatch(operation, context);
        requireValue(patch, 'INVALID_INSTRUMENT', 'set_instrument needs a preset name or a complete patch.');
        track.patch = patch;
      } else if (operation.laneId !== undefined) {
        const lane = track.kit.lanes.find(entry => entry.id === operation.laneId);
        if (!lane) fail('UNKNOWN_LANE', `Track ${track.id} has no lane ${operation.laneId}. Lanes: ${track.kit.lanes.map(entry => entry.id).join(', ')}.`);
        const patch = resolvePatch(operation, context);
        requireValue(patch, 'INVALID_INSTRUMENT', 'Give a preset name or a complete patch for the lane.');
        lane!.patch = patch;
      } else {
        requireValue(operation.kit !== undefined && operation.preset === undefined && operation.patch === undefined, 'INVALID_INSTRUMENT', `Track ${track.id} is a drum track: give kit for the whole kit, or laneId with preset or patch for one sound.`);
        const kit = findKit(operation.kit!);
        if (!kit) fail('UNKNOWN_PRESET', `There is no drum kit named ${operation.kit}. Use list_presets to see the names.`);
        track.kit = kit!;
      }
      return;
    }
    case 'patch_params': {
      const track = requireTrack(doc, operation.trackId);
      if (track.kind === 'synth') {
        requireValue(operation.laneId === undefined, 'INVALID_INSTRUMENT', `Track ${track.id} is a synth track and has no lanes.`);
        track.patch = withPatchParams(track.patch, operation.params);
      } else {
        const lane = track.kit.lanes.find(entry => entry.id === operation.laneId);
        if (!lane) fail('UNKNOWN_LANE', `patch_params on drum track ${track.id} needs laneId. Lanes: ${track.kit.lanes.map(entry => entry.id).join(', ')}.`);
        lane!.patch = withPatchParams(lane!.patch, operation.params);
      }
      return;
    }
    case 'add_track': {
      requireValue(!doc.tracks.some(track => track.id === operation.id), 'DUPLICATE_ID', `Track ${operation.id} already exists.`);
      requireValue(doc.tracks.length < LIMITS.tracks, 'TRACK_COUNT', `A song has at most ${LIMITS.tracks} tracks.`);
      let track: Track;
      if (operation.copyFrom !== undefined) {
        requireValue(operation.kind === undefined && operation.preset === undefined && operation.patch === undefined && operation.kit === undefined, 'INVALID_INPUT', 'copyFrom copies the whole track; change its instrument afterwards with set_instrument.');
        requireValue(isIdentifier(operation.id), 'INVALID_ID', 'Track IDs use 1-100 letters, digits, _ or -.');
        const source = requireTrack(doc, operation.copyFrom);
        track = { ...structuredClone(source), id: operation.id, name: operation.name ?? `${source.name} copy`, locked: false };
      } else track = newTrack(operation, context);
      doc.tracks.splice(Math.min(operation.index ?? doc.tracks.length, doc.tracks.length), 0, track);
      return;
    }
    case 'update_track': {
      const track = requireTrack(doc, operation.trackId);
      const { sends, polyphony, ...fields } = operation;
      assign(track, fields, ['name', 'volume', 'pan', 'muted', 'locked']);
      track.sends = merged(track.sends, sends);
      if (polyphony !== undefined) {
        requireValue(track.kind === 'synth', 'INVALID_TRACK', `Track ${track.id} is a drum track; polyphony applies to synth tracks.`);
        (track as Extract<Track, { kind: 'synth' }>).polyphony = polyphony;
      }
      return;
    }
    case 'remove_track': {
      requireTrack(doc, operation.trackId);
      doc.tracks = doc.tracks.filter(track => track.id !== operation.trackId);
      return;
    }
    case 'reorder_tracks': {
      const ids = operation.trackIds;
      requireValue(ids.length === doc.tracks.length && new Set(ids).size === ids.length && ids.every(id => doc.tracks.some(track => track.id === id)), 'INVALID_ORDER', `reorder_tracks needs every track exactly once: ${doc.tracks.map(track => track.id).join(', ')}.`);
      doc.tracks = ids.map(id => doc.tracks.find(track => track.id === id)!);
      return;
    }
    case 'add_pattern': {
      const track = requireTrack(doc, operation.trackId);
      requireValue(isPatternId(operation.id), 'INVALID_ID', 'Pattern IDs use 1-32 letters, digits, _ or - and start with a letter or digit; short ones such as A, B, verse read best in sequences.');
      requireValue(!track.patterns.some(pattern => pattern.id === operation.id), 'DUPLICATE_ID', `Track ${track.id} already has pattern ${operation.id}.`);
      requireValue(track.patterns.length < LIMITS.patternsPerTrack, 'PATTERN_COUNT', `A track has at most ${LIMITS.patternsPerTrack} patterns.`);
      if (operation.copyFrom !== undefined) {
        const source = requirePattern(track, operation.copyFrom);
        const bars = operation.bars ?? source.bars;
        const window = bars * ticksPerBar(doc);
        track.patterns.push({ id: operation.id, name: operation.name ?? `${source.name} copy`, bars, notes: structuredClone(source.notes).filter(note => note.start < window) });
      } else track.patterns.push({ id: operation.id, name: operation.name ?? operation.id, bars: operation.bars ?? 1, notes: [] });
      return;
    }
    case 'update_pattern': {
      const track = requireTrack(doc, operation.trackId);
      const pattern = requirePattern(track, operation.patternId);
      if (operation.name !== undefined) pattern.name = operation.name;
      if (operation.bars !== undefined) {
        const lost = pattern.notes.filter(note => note.start >= operation.bars! * ticksPerBar(doc)).length;
        if (lost) fail('PATTERN_NOTES', `Shortening ${track.id}/${pattern.id} to ${operation.bars} bar(s) would drop ${lost} note(s). Remove them first or keep the length.`);
        pattern.bars = operation.bars;
      }
      return;
    }
    case 'remove_pattern': {
      const track = requireTrack(doc, operation.trackId);
      requirePattern(track, operation.patternId);
      track.patterns = track.patterns.filter(pattern => pattern.id !== operation.patternId);
      track.clips = track.clips.filter(clip => clip.patternId !== operation.patternId);
      return;
    }
    case 'arrange': {
      const track = requireTrack(doc, operation.trackId);
      requireValue((operation.sequence === undefined) !== (operation.clips === undefined), 'INVALID_INPUT', 'arrange needs either sequence (text, one token per bar) or clips.');
      if (operation.clips) {
        requireValue(operation.from === undefined, 'INVALID_INPUT', 'from belongs to sequence; clips carry their own bars.');
        track.clips = operation.clips.map(clip => ({ bar: clip.bar, patternId: clip.patternId })).sort((a, b) => a.bar - b.bar);
        return;
      }
      const patternBars = new Map(track.patterns.map(pattern => [pattern.id, pattern.bars]));
      const from = operation.from ?? 1;
      const parsed = parseSequence(operation.sequence!, patternBars, from);
      // Without from the sequence is the whole arrangement of the track; with from it replaces just the bars it covers.
      const kept = operation.from === undefined ? [] : track.clips.filter(clip => clip.bar < from || clip.bar >= from + parsed.bars);
      track.clips = [...kept, ...parsed.clips].sort((a, b) => a.bar - b.bar);
      return;
    }
    case 'write_notes': {
      const track = requireTrack(doc, operation.trackId);
      requireValue(track.kind === 'synth', 'WRONG_TRACK', `Track ${track.id} is a drum track; write its patterns with write_drums.`);
      const pattern = requirePattern(track, operation.patternId);
      const parsed = parseLines(operation.lines, { grid: operation.grid, timeSignature: doc.timeSignature, velocity: operation.velocity ?? DEFAULT_VELOCITY });
      const range = coveredRange(doc, pattern, track, operation.fromBar ?? 1, parsed.bars);
      if ((operation.mode ?? 'replace') === 'replace') pattern.notes = pattern.notes.filter(note => note.start < range.from || note.start >= range.to);
      putNotes(pattern, parsed.notes.map(note => ({ ...note, start: note.start + range.from })));
      return;
    }
    case 'write_drums': {
      const track = requireTrack(doc, operation.trackId);
      if (track.kind !== 'drums') return fail('WRONG_TRACK', `Track ${track.id} is a synth track; write its patterns with write_notes.`);
      const pattern = requirePattern(track, operation.patternId);
      const lanes = new Map(track.kit.lanes.map(lane => [lane.id, lane]));
      for (const lane of Object.keys(operation.lanes)) if (!lanes.has(lane)) fail('UNKNOWN_LANE', `Track ${track.id} has no lane ${lane}. Lanes: ${[...lanes.keys()].join(', ')}.`);
      const parsed = parseDrums(operation.lanes, { grid: operation.grid, timeSignature: doc.timeSignature });
      const range = coveredRange(doc, pattern, track, operation.fromBar ?? 1, parsed.bars);
      if ((operation.mode ?? 'replace') === 'replace') {
        const written = new Set(Object.keys(operation.lanes).map(lane => lanes.get(lane)!.midi));
        pattern.notes = pattern.notes.filter(note => !written.has(note.pitch) || note.start < range.from || note.start >= range.to);
      }
      putNotes(pattern, parsed.hits.map(hit => ({ start: range.from + hit.step * parsed.ticksPerStep, length: parsed.ticksPerStep, pitch: lanes.get(hit.lane)!.midi, velocity: hit.velocity })));
      return;
    }
    case 'edit_notes': {
      const track = requireTrack(doc, operation.trackId);
      const pattern = requirePattern(track, operation.patternId);
      for (const target of operation.remove ?? []) {
        const index = pattern.notes.findIndex(note => note.start === target.start && note.pitch === target.pitch);
        if (index < 0) fail('NOTE_NOT_FOUND', `Pattern ${track.id}/${pattern.id} has no note with pitch ${target.pitch} at tick ${target.start}. Read the current notes first.`);
        pattern.notes.splice(index, 1);
      }
      putNotes(pattern, operation.add ?? []);
      return;
    }
    case 'transform_notes': {
      const track = requireTrack(doc, operation.trackId);
      const pattern = requirePattern(track, operation.patternId);
      const barTicks = ticksPerBar(doc), window = pattern.bars * barTicks;
      const from = operation.bars ? (operation.bars.from - 1) * barTicks : 0, to = operation.bars ? operation.bars.to * barTicks : window;
      requireValue(from < to && to <= window, 'INVALID_INPUT', `bars must lie within the pattern (1-${pattern.bars}).`);
      requireValue(!operation.transpose || track.kind === 'synth', 'WRONG_TRACK', `Track ${track.id} is a drum track; transposing would move hits to other drums.`);
      const selected = pattern.notes.filter(note => note.start >= from && note.start < to);
      const moved = selected.map(note => {
        const start = note.start + (operation.shift ?? 0), pitch = note.pitch + (operation.transpose ?? 0);
        if (start < 0 || start >= window) fail('NOTE_OUTSIDE', `shift would move a note to tick ${start}, outside the pattern (0-${window - 1}).`);
        if (pitch < 0 || pitch > 127) fail('INVALID_NOTE', `transpose would move a note to pitch ${pitch}, outside 0-127.`);
        const velocity = Math.min(127, Math.max(1, Math.round(note.velocity * (operation.velocityScale ?? 1) + (operation.velocityAdd ?? 0))));
        return { start, length: note.length, pitch, velocity };
      });
      pattern.notes = pattern.notes.filter(note => note.start < from || note.start >= to);
      putNotes(pattern, moved);
      return;
    }
    default: fail('WRONG_KIND', `${operation.op} edits sound effects; this asset is music.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Diff and scope
// ---------------------------------------------------------------------------------------------------------------------

const noteKey = (note: Note) => `${note.start}:${note.length}:${note.pitch}:${note.velocity}`;
const instrumentOf = (track: Track) => track.kind === 'synth' ? { patch: track.patch, polyphony: track.polyphony } : { kit: track.kit };
const mixOf = (track: Track) => ({ volume: track.volume, pan: track.pan, muted: track.muted, sends: track.sends });

/**
 * What changed between two versions of a song, and whether the edit scope allows it. Content is compared on the
 * flattened timeline, bar by bar, so editing a pattern that is placed several times counts on every bar it sounds.
 */
export function diffMusic(before: MusicDocument, after: MusicDocument, scope: EditScope): AudioDiff {
  const diff = emptyDiff();
  const changedBars = new Map<string, number[]>();
  const old = new Map(before.tracks.map(track => [track.id, track]));
  const now = new Map(after.tracks.map(track => [track.id, track]));
  for (const track of after.tracks) {
    const previous = old.get(track.id);
    if (!previous) { diff.structure.push(`track ${track.id} added`); continue; }
    const a = flattenTrack(before, previous), b = flattenTrack(after, track);
    const beforeKeys = new Map<string, number>(), afterKeys = new Map<string, number>();
    const perBar = (notes: typeof a, into: Map<number, string[]>, keys: Map<string, number>) => {
      for (const note of notes) {
        const key = noteKey(note);
        keys.set(key, (keys.get(key) ?? 0) + 1);
        (into.get(note.bar) ?? into.set(note.bar, []).get(note.bar)!).push(key);
      }
    };
    const barsA = new Map<number, string[]>(), barsB = new Map<number, string[]>();
    perBar(a, barsA, beforeKeys); perBar(b, barsB, afterKeys);
    const bars: number[] = [];
    for (const bar of new Set([...barsA.keys(), ...barsB.keys()])) if ((barsA.get(bar) ?? []).join() !== (barsB.get(bar) ?? []).join()) bars.push(bar);
    if (bars.length) {
      let added = 0, removed = 0;
      for (const [key, count] of afterKeys) added += Math.max(0, count - (beforeKeys.get(key) ?? 0));
      for (const [key, count] of beforeKeys) removed += Math.max(0, count - (afterKeys.get(key) ?? 0));
      diff.content.push({ id: track.id, bars: barRanges(bars), notesAdded: added, notesRemoved: removed });
      changedBars.set(track.id, bars.sort((x, y) => x - y));
    }
    if (previous.kind !== track.kind || !same(instrumentOf(previous), instrumentOf(track))) diff.instruments.push(track.id);
    if (!same(mixOf(previous), mixOf(track))) diff.mix.push(track.id);
    if (previous.name !== track.name) diff.structure.push(`track ${track.id} renamed`);
    if (previous.locked !== track.locked) diff.structure.push(`track ${track.id} ${track.locked ? 'locked' : 'unlocked'}`);
    if (!same(previous.clips, track.clips)) diff.structure.push(`track ${track.id} arranged`);
    const oldPatterns = new Map(previous.patterns.map(pattern => [pattern.id, pattern]));
    for (const pattern of track.patterns) {
      const earlier = oldPatterns.get(pattern.id);
      if (!earlier) diff.structure.push(`pattern ${track.id}/${pattern.id} added`);
      else if (earlier.bars !== pattern.bars || earlier.name !== pattern.name) diff.structure.push(`pattern ${track.id}/${pattern.id} changed`);
      oldPatterns.delete(pattern.id);
    }
    for (const id of oldPatterns.keys()) diff.structure.push(`pattern ${track.id}/${id} removed`);
  }
  for (const track of before.tracks) if (!now.has(track.id)) diff.structure.push(`track ${track.id} removed`);
  if (before.tracks.length === after.tracks.length && before.tracks.every(track => now.has(track.id)) && before.tracks.some((track, index) => after.tracks[index].id !== track.id)) diff.structure.push('tracks reordered');
  for (const key of ['bpm', 'timeSignature', 'key', 'swing', 'bars', 'loop', 'seed'] as const) if (!same(before[key], after[key])) diff.settings.push(key);
  if (!same(before.master, after.master)) diff.mix.push('master');

  // Scope
  const writable = scope.trackIds ? new Set(scope.trackIds) : null;
  const locked = new Set(before.tracks.filter(track => track.locked).map(track => track.id));
  const touched = new Set([...diff.content.map(entry => entry.id), ...diff.instruments, ...diff.mix.filter(id => id !== 'master')]);
  for (const id of touched) {
    if (locked.has(id)) fail('TRACK_LOCKED', `Track ${id} is locked. Unlock it in its own batch first, or leave it out of the edit.`);
    if (writable && !writable.has(id)) fail('SCOPE_VIOLATION', `Track ${id} is outside editScope.trackIds.`);
  }
  for (const entry of diff.structure) {
    const [what, id, action] = entry.split(' ');
    const trackId = what === 'pattern' ? id.split('/')[0] : id;
    if (locked.has(trackId) && !(what === 'track' && (action === 'unlocked' || action === 'renamed'))) fail('TRACK_LOCKED', `Track ${trackId} is locked; its patterns and arrangement cannot change.`);
    if (writable && what !== 'tracks' && !writable.has(trackId) && before.tracks.some(track => track.id === trackId)) fail('SCOPE_VIOLATION', `Track ${trackId} is outside editScope.trackIds.`);
  }
  if (scope.bars) {
    for (const [trackId, bars] of changedBars) {
      const outside = bars.filter(bar => bar < scope.bars!.from || bar > scope.bars!.to);
      if (!outside.length) continue;
      const track = now.get(trackId)!;
      const shared = track.patterns.filter(pattern => track.clips.filter(clip => clip.patternId === pattern.id).length > 1).map(pattern => `${pattern.id} (bars ${barRanges(track.clips.filter(clip => clip.patternId === pattern.id).map(clip => clip.bar))})`);
      fail('SCOPE_VIOLATION', `Track ${trackId} would also change on bar(s) ${barRanges(outside)}, outside editScope.bars ${scope.bars.from}-${scope.bars.to}.${shared.length ? ` Patterns placed more than once sound on every bar they are placed: ${shared.join(', ')}. To change only some bars, copy the pattern with add_pattern copyFrom, edit the copy and arrange it there.` : ''}`);
    }
  }
  if (diff.instruments.length && !scope.allowInstrumentChanges) fail('SCOPE_VIOLATION', 'Changing a patch or kit needs editScope.allowInstrumentChanges.');
  if (diff.mix.length && !scope.allowMixChanges) fail('SCOPE_VIOLATION', 'Changing volume, pan, sends, mute or the master needs editScope.allowMixChanges.');
  if (diff.structure.length && !scope.allowStructureChanges) fail('SCOPE_VIOLATION', 'Adding, removing, renaming or reordering tracks and patterns, and changing the arrangement, needs editScope.allowStructureChanges.');
  if (diff.settings.length && !scope.allowSongSettings) fail('SCOPE_VIOLATION', 'Changing tempo, time signature, key, swing, length or loop needs editScope.allowSongSettings.');
  return diff;
}

/** The arrangement of a track as sequence text, e.g. "A A B _ | . . C C". */
export function sequenceOf(doc: MusicDocument, track: Track): string {
  return formatSequence(track.clips as Clip[], new Map(track.patterns.map(pattern => [pattern.id, pattern.bars])), doc.bars);
}
