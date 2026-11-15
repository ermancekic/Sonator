// Browser-safe music half of the document engine: songs made of tracks, reusable patterns and clips on a bar grid,
// with a chord track that following patterns play along with, a plan, automation and insert effects.
import { PPQ } from './types.js';
import { createRng, mixSeed } from './dsp/math.js';
import { DEFAULT_VELOCITY, formatProgression, formatSequence, parseDrums, parseLines, parseProgression, parseSequence } from './notation.js';
import { patchProblems, withPatchParams } from './patch.js';
import { DEFAULT_MASTER, findInstrument, findKit } from './presets.js';
import {
  applyMasterChange, assign, emptyDiff, fail, inRange, isIdentifier, isName, LIMITS, masterProblems, merged, profileIssues, requireValue, resolvePatch, same,
  type EngineContext,
} from './rules.js';
import { SCALES, degreePitch, parseChord, parseNote, pitchClass, scaleStep, voiceChord } from './theory.js';
import { chordTimeline, flattenTrack, referenceChord, sortSlots, ticksPerBar } from './timeline.js';
import type {
  AssetInfo, AudioDiff, AutomationParam, AutomationPoint, Clip, CompInsert, CreateAssetInput, DrumKit, DuckInsert, EditScope, EqInsert,
  Issue, MusicDocument, Note, Operation, Patch, Pattern, PlanRole, PlanSection, Track,
} from './types.js';

export { ticksPerBar };
export const barSeconds = (doc: Pick<MusicDocument, 'timeSignature' | 'bpm'>) => 60 / doc.bpm * 4 * doc.timeSignature[0] / doc.timeSignature[1];
/** Pattern IDs double as sequence tokens, so they must not look like "_", "-" or ".". */
export const isPatternId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(value);
const DEFAULT_INSTRUMENT = 'chip-lead';
const DEFAULT_KIT = 'electro';
export const DEFAULT_TRACK_VOLUME = -6;
export const FOLLOW_MODES = ['chord', 'scale', 'root'] as const;
export const AUTOMATION_RANGES: Record<AutomationParam, [number, number]> = { volume: [-60, 12], pan: [-1, 1], cutoff: [-48, 48], pitch: [-24, 24], reverb: [0, 1], delay: [0, 1] };
export const DEFAULT_EQ: EqInsert = { lowGain: 0, lowFreq: 200, midGain: 0, midFreq: 1000, midQ: 1, highGain: 0, highFreq: 6000 };
export const DEFAULT_COMP: CompInsert = { threshold: -18, ratio: 4, attack: 0.01, release: 0.15, makeup: 0 };
export const DEFAULT_DUCK: Omit<DuckInsert, 'source'> = { amount: 6, release: 0.15 };

/** FNV-1a, for seeds derived from IDs. */
const textSeed = (text: string) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; };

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
  const spans = chordTimeline(doc);
  const notes = doc.tracks.reduce((count, track) => count + flattenTrack(doc, track, spans).length, 0);
  return {
    durationSec: Math.round(doc.bars * barSeconds(doc) * 1000) / 1000, tracks: doc.tracks.length, bars: doc.bars, bpm: doc.bpm,
    key: `${doc.key.tonic} ${doc.key.scale}`, notes,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Chord track and timeline (the timeline itself lives in src/timeline.ts so the renderer can use it)
// ---------------------------------------------------------------------------------------------------------------------

export { automationValue, chordAt, chordTimeline, flattenTrack, referenceChord, type ChordSpan, type TimelineNote } from './timeline.js';

/** The chord track as progression text, one bar per | (the form set_chords takes). */
export const progressionOf = (doc: MusicDocument) => formatProgression(doc.chords ?? [], doc.timeSignature, doc.bars);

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

/** Why a note's articulation is invalid, or null. */
function articulationProblem(note: Note): string | null {
  if (note.glide !== undefined && typeof note.glide !== 'boolean') return 'glide must be true or false';
  if (note.flam !== undefined && typeof note.flam !== 'boolean') return 'flam must be true or false';
  if (note.vib !== undefined && !(inRange(note.vib, 0, 2) && note.vib > 0)) return 'vib must be above 0 and at most 2 semitones';
  if (note.bend !== undefined && !inRange(note.bend, -24, 24)) return 'bend must be between -24 and 24 semitones';
  if (note.ret !== undefined && (!Number.isInteger(note.ret) || note.ret < 2 || note.ret > 16)) return 'ret must be a whole number from 2 to 16';
  return null;
}

function insertProblems(track: Track, trackIds: Set<string>): string[] {
  const problems: string[] = [];
  const { eq, comp, duck } = track.inserts ?? {};
  if (eq) {
    if (![eq.lowGain, eq.midGain, eq.highGain].every(gain => inRange(gain, -24, 24))) problems.push('EQ gains lie between -24 and 24 dB.');
    if (!inRange(eq.lowFreq, 20, 1000) || !inRange(eq.midFreq, 100, 10000) || !inRange(eq.highFreq, 1000, 18000) || !inRange(eq.midQ, 0.3, 8)) problems.push('EQ: lowFreq 20-1000 Hz, midFreq 100-10000 Hz, highFreq 1000-18000 Hz, midQ 0.3-8.');
  }
  if (comp && (!inRange(comp.threshold, -60, 0) || !inRange(comp.ratio, 1, 20) || !inRange(comp.attack, 0.0005, 0.5) || !inRange(comp.release, 0.01, 2) || !inRange(comp.makeup, 0, 24))) {
    problems.push('Compressor: threshold -60..0 dB, ratio 1..20, attack 0.0005..0.5 s, release 0.01..2 s, makeup 0..24 dB.');
  }
  if (duck) {
    if (!trackIds.has(duck.source) || duck.source === track.id) problems.push(`Ducking needs another track of the song as source; ${duck.source} is none.`);
    if (!inRange(duck.amount, 0, 36) || !inRange(duck.release, 0.01, 2)) problems.push('Ducking: amount 0..36 dB, release 0.01..2 s.');
  }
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
  const keyValid = pitchClass(doc.key?.tonic ?? '') !== null && !!SCALES[doc.key?.scale ?? ''];
  if (!keyValid) error('INVALID_SONG', `key needs a tonic such as C, F# or Bb and a scale out of ${Object.keys(SCALES).join(', ')}.`);
  if (!inRange(doc.swing, 0, 0.6)) error('INVALID_SONG', 'swing must be between 0 and 0.6.');
  if (doc.swingUnit !== undefined && doc.swingUnit !== 8 && doc.swingUnit !== 16) error('INVALID_SONG', 'swingUnit must be 8 (eighths) or 16 (sixteenths).');
  if (!Number.isInteger(doc.bars) || doc.bars < 1 || doc.bars > LIMITS.songBars) { error('INVALID_SONG', `A song has 1 to ${LIMITS.songBars} bars.`); return issues; }
  if (inRange(doc.bpm, 20, 300) && doc.bars * barSeconds(doc) > LIMITS.songMinutes * 60) error('SONG_LENGTH', `A song may last at most ${LIMITS.songMinutes} minutes; ${doc.bars} bars at ${doc.bpm} bpm are longer.`);
  if (doc.loop !== null && (!Number.isInteger(doc.loop?.from) || !Number.isInteger(doc.loop?.to) || doc.loop.from < 1 || doc.loop.to > doc.bars || doc.loop.from > doc.loop.to)) {
    error('INVALID_LOOP', `loop needs from <= to within bars 1-${doc.bars}, or null for no loop.`);
  }
  for (const problem of masterProblems(doc.master)) error('INVALID_MASTER', problem);
  if (doc.chords !== undefined) {
    if (!Array.isArray(doc.chords) || doc.chords.length > 1024) error('INVALID_CHORDS', 'chords is a list of at most 1024 chord slots.');
    else for (const slot of doc.chords) {
      if (!Number.isInteger(slot.bar) || slot.bar < 1 || slot.bar > doc.bars || !inRange(slot.beat, 1, numerator + 0.999)) { error('INVALID_CHORDS', `A chord sits on bar ${slot.bar}, beat ${slot.beat}, outside the song (bars 1-${doc.bars}, beats 1-${numerator}).`); break; }
      if (keyValid && slot.symbol !== '.' && !parseChord(String(slot.symbol), doc.key)) { error('INVALID_CHORDS', `Bar ${slot.bar}: "${slot.symbol}" is not a chord symbol or a Roman numeral of ${doc.key.tonic} ${doc.key.scale}.`, { bar: slot.bar }); break; }
    }
  }
  if (!Array.isArray(doc.tracks) || doc.tracks.length > LIMITS.tracks) { error('TRACK_COUNT', `A song has at most ${LIMITS.tracks} tracks.`); return issues; }
  const maxTracks = context.profile?.constraints.maxTracks;
  if (maxTracks && doc.tracks.length > maxTracks) {
    (context.profile!.constraints.locked ? error : warning)('PROFILE_TRACKS', `The song has ${doc.tracks.length} tracks, but the project profile allows ${maxTracks}.`);
  }
  const allTrackIds = new Set(doc.tracks.map(track => track.id));
  if (doc.plan !== undefined) {
    const plan = doc.plan;
    if (!plan || !Array.isArray(plan.sections) || !Array.isArray(plan.roles)) error('INVALID_PLAN', 'plan needs sections and roles lists.');
    else {
      for (const section of plan.sections) {
        if (!Number.isInteger(section.from) || !Number.isInteger(section.to) || section.from < 1 || section.to > doc.bars || section.from > section.to) error('INVALID_PLAN', `Section ${section.name} must cover bars within 1-${doc.bars} with from <= to.`);
        if (section.energy !== undefined && (!Number.isInteger(section.energy) || section.energy < 1 || section.energy > 5)) error('INVALID_PLAN', `Section ${section.name}: energy is a whole number from 1 to 5.`);
      }
      for (const role of plan.roles) {
        if (!allTrackIds.has(role.trackId)) warning('PLAN_TRACK', `The plan gives track ${role.trackId} the role ${role.role}, but the song has no such track.`);
        for (const note of [role.low, role.high]) if (note !== undefined && parseNote(note) === null) error('INVALID_PLAN', `Role of ${role.trackId}: "${note}" is not a note name such as C3.`);
      }
    }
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
    if (track.intensity !== undefined && (!Number.isInteger(track.intensity) || track.intensity < 1 || track.intensity > 4)) error('INVALID_TRACK', `Track ${track.id}: intensity is a layer from 1 to 4.`, where);
    if (track.automation !== undefined) {
      const params = new Set<string>();
      for (const lane of track.automation) {
        const range = AUTOMATION_RANGES[lane.param];
        if (!range) { error('INVALID_AUTOMATION', `Track ${track.id}: ${lane.param} cannot be automated. Use volume, pan, cutoff, pitch, reverb or delay.`, where); continue; }
        if (params.has(lane.param)) error('INVALID_AUTOMATION', `Track ${track.id} automates ${lane.param} twice.`, where);
        params.add(lane.param);
        if (!Array.isArray(lane.points) || !lane.points.length || lane.points.some((point, index) => !inRange(point.bar, 1, doc.bars + 1) || !inRange(point.value, range[0], range[1]) || (index > 0 && point.bar < lane.points[index - 1].bar))) {
          error('INVALID_AUTOMATION', `Track ${track.id}, ${lane.param}: points need rising positions within bars 1-${doc.bars + 1} and values ${range[0]}..${range[1]}.`, where);
        }
        if (lane.curve !== 'linear' && lane.curve !== 'step') error('INVALID_AUTOMATION', `Track ${track.id}, ${lane.param}: curve is linear or step.`, where);
      }
    }
    for (const problem of insertProblems(track, allTrackIds)) error('INVALID_INSERTS', `Track ${track.id}: ${problem}`, where);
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
      if (pattern.follow !== undefined) {
        if (!(FOLLOW_MODES as readonly string[]).includes(pattern.follow)) error('INVALID_PATTERN', `Pattern ${track.id}/${pattern.id}: follow is chord, scale or root.`, at);
        if (track.kind === 'drums') error('INVALID_PATTERN', `Pattern ${track.id}/${pattern.id} is on a drum track; only synth patterns follow chords.`, at);
      }
      if (pattern.chordRef !== undefined && keyValid && !parseChord(String(pattern.chordRef), doc.key)) error('INVALID_PATTERN', `Pattern ${track.id}/${pattern.id}: chordRef "${pattern.chordRef}" is not a chord symbol or Roman numeral.`, at);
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
        const articulation = articulationProblem(note);
        if (articulation) { error('INVALID_NOTE', `Pattern ${track.id}/${pattern.id}, note at tick ${note.start}: ${articulation}.`, at); break; }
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
      if (clip.transpose !== undefined && (!Number.isInteger(clip.transpose) || Math.abs(clip.transpose) > 24)) error('INVALID_ARRANGEMENT', `Track ${track.id}: a clip transposes by a whole number of semitones between -24 and 24.`, { ...where, bar: clip.bar });
      if (clip.transpose && track.kind === 'drums') error('INVALID_ARRANGEMENT', `Track ${track.id} is a drum track; transposing a clip would move its hits to other drums.`, { ...where, bar: clip.bar });
      const end = clip.bar + pattern.bars - 1;
      if (end > doc.bars) { error('CLIP_OUTSIDE', `Track ${track.id}: pattern ${pattern.id} on bar ${clip.bar} ends on bar ${end}, but the song has ${doc.bars} bars. Lengthen the song with song_settings bars first.`, { ...where, bar: clip.bar }); continue; }
      for (let bar = clip.bar; bar <= end; bar++) {
        if (taken.has(bar)) { error('CLIP_OVERLAP', `Track ${track.id}: patterns ${taken.get(bar)} and ${pattern.id} overlap on bar ${bar}.`, { ...where, bar }); break; }
        taken.set(bar, pattern.id);
      }
    }
    if (!track.clips.length) warning('EMPTY_TRACK', `Track ${track.id} has no clips, so it stays silent. Place a pattern with arrange.`, where);
    if (track.kind === 'synth' && track.patterns.some(pattern => pattern.follow) && !(doc.chords ?? []).length) {
      warning('NO_CHORDS', `Track ${track.id} has patterns that follow the chord track, but the song has no chords yet; they play as written. Set them with set_chords.`, where);
    }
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
/** A note with only the fields a pattern keeps. */
const cleanNote = (note: Note): Note => ({
  start: note.start, length: note.length, pitch: note.pitch, velocity: note.velocity,
  ...(note.glide ? { glide: true } : {}), ...(note.vib !== undefined ? { vib: note.vib } : {}), ...(note.bend !== undefined ? { bend: note.bend } : {}),
  ...(note.ret !== undefined ? { ret: note.ret } : {}), ...(note.flam ? { flam: true } : {}),
});
/** Adds notes, replacing any existing note with the same start and pitch. */
function putNotes(pattern: Pattern, notes: Note[]) {
  const byKey = new Map(pattern.notes.map(note => [`${note.start}:${note.pitch}`, note]));
  for (const note of notes) byKey.set(`${note.start}:${note.pitch}`, cleanNote(note));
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
function requireChordSymbol(doc: MusicDocument, symbol: string, what: string) {
  if (!parseChord(symbol, doc.key)) fail('INVALID_CHORD', `${what}: "${symbol}" is not a chord symbol or a Roman numeral of ${doc.key.tonic} ${doc.key.scale}. Write for example Am, C/E, Bbmaj7, i or V7.`);
}
function setProgression(doc: MusicDocument, text: string, from?: number) {
  const start = from ?? 1;
  const parsed = parseProgression(text, doc.timeSignature, symbol => parseChord(symbol, doc.key) !== null, start);
  if (start + parsed.bars - 1 > doc.bars) fail('CHORDS_OUTSIDE', `The progression covers bars ${start}-${start + parsed.bars - 1}, but the song has ${doc.bars} bars. Lengthen the song with song_settings bars first.`);
  const kept = from === undefined ? [] : (doc.chords ?? []).filter(slot => slot.bar < start || slot.bar >= start + parsed.bars);
  const chords = sortSlots([...kept, ...parsed.slots]);
  if (chords.length) doc.chords = chords; else delete doc.chords;
}
/** Automation points from text such as "1:0 5:-6 9.5:0" or a list, sorted by position. */
function parsePoints(points: string | AutomationPoint[], param: AutomationParam, bars: number): AutomationPoint[] {
  const list = typeof points === 'string'
    ? points.split(/[\s,]+/).filter(Boolean).map(token => {
      const match = /^(\d+(?:\.\d+)?):([+-]?\d+(?:\.\d+)?)$/.exec(token);
      if (!match) return fail('INVALID_AUTOMATION', `"${token}" is not a point. Write bar:value, for example "1:0 5:-6 9:0"; 2.5 is the middle of bar 2.`);
      return { bar: Number(match[1]), value: Number(match[2]) };
    })
    : points.map(point => ({ bar: point.bar, value: point.value }));
  const [min, max] = AUTOMATION_RANGES[param];
  for (const point of list) {
    if (!inRange(point.bar, 1, bars + 1)) fail('INVALID_AUTOMATION', `Point at bar ${point.bar} lies outside the song (1-${bars + 1}).`);
    if (!inRange(point.value, min, max)) fail('INVALID_AUTOMATION', `${param} takes values from ${min} to ${max}; ${point.value} is outside.`);
  }
  requireValue(list.length > 0 && list.length <= 256, 'INVALID_AUTOMATION', 'Give 1 to 256 points.');
  return list.sort((a, b) => a.bar - b.bar);
}
const sectionsCheck = (doc: MusicDocument, sections: PlanSection[]) => {
  for (const section of sections) {
    requireValue(section.from >= 1 && section.to <= doc.bars && section.from <= section.to, 'INVALID_PLAN', `Section ${section.name} must cover bars within 1-${doc.bars} with from <= to.`);
  }
  return sections.map(section => ({ ...section })).sort((a, b) => a.from - b.from);
};
const rolesCheck = (doc: MusicDocument, roles: PlanRole[]) => {
  for (const role of roles) {
    requireValue(doc.tracks.some(track => track.id === role.trackId), 'UNKNOWN_TRACK', `The plan names track ${role.trackId}, which does not exist. Tracks: ${doc.tracks.map(track => track.id).join(', ') || 'none'}.`);
    for (const note of [role.low, role.high]) requireValue(note === undefined || parseNote(note) !== null, 'INVALID_PLAN', `"${note}" is not a note name such as C3.`);
  }
  return roles.map(role => ({ ...role }));
};

export function applyMusicOperation(doc: MusicDocument, operation: Operation, context: EngineContext): void {
  switch (operation.op) {
    case 'set_master': applyMasterChange(doc.master, operation); return;
    case 'song_settings': {
      const beatsBefore = doc.timeSignature[0];
      assign(doc, operation, ['bpm', 'timeSignature', 'key', 'swing', 'swingUnit', 'bars']);
      // Chords keep their place in the bar when the metre changes, so none lies beyond the bar: halfway through a 4/4 bar
      // is halfway through a 3/4 or 6/8 bar (beat 3 becomes 2.5 or 4).
      const beats = doc.timeSignature[0];
      if (beats !== beatsBefore) for (const slot of doc.chords ?? []) slot.beat = Math.round((1 + (slot.beat - 1) * beats / beatsBefore) * 1000) / 1000;
      if (operation.loop !== undefined) doc.loop = operation.loop;
      return;
    }
    case 'set_chords': setProgression(doc, operation.progression, operation.from); return;
    case 'set_plan': {
      const plan = doc.plan ?? { sections: [], roles: [] };
      if (operation.sections !== undefined) plan.sections = sectionsCheck(doc, operation.sections);
      if (operation.roles !== undefined) plan.roles = rolesCheck(doc, operation.roles);
      if (operation.notes !== undefined) { if (operation.notes) plan.notes = operation.notes; else delete plan.notes; }
      doc.plan = plan;
      if (operation.chords !== undefined) setProgression(doc, operation.chords);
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
        // A copied duck would duck the copy against the source; keep it, it still names another track.
      } else track = newTrack(operation, context);
      doc.tracks.splice(Math.min(operation.index ?? doc.tracks.length, doc.tracks.length), 0, track);
      return;
    }
    case 'update_track': {
      const track = requireTrack(doc, operation.trackId);
      const { sends, polyphony, intensity, ...fields } = operation;
      assign(track, fields, ['name', 'volume', 'pan', 'muted', 'locked']);
      track.sends = merged(track.sends, sends);
      if (polyphony !== undefined) {
        requireValue(track.kind === 'synth', 'INVALID_TRACK', `Track ${track.id} is a drum track; polyphony applies to synth tracks.`);
        (track as Extract<Track, { kind: 'synth' }>).polyphony = polyphony;
      }
      if (intensity === null) delete track.intensity;
      else if (intensity !== undefined) track.intensity = intensity;
      return;
    }
    case 'remove_track': {
      requireTrack(doc, operation.trackId);
      doc.tracks = doc.tracks.filter(track => track.id !== operation.trackId);
      for (const track of doc.tracks) if (track.inserts?.duck?.source === operation.trackId) { delete track.inserts.duck; if (!Object.keys(track.inserts).length) delete track.inserts; }
      if (doc.plan) doc.plan.roles = doc.plan.roles.filter(role => role.trackId !== operation.trackId);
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
      let pattern: Pattern;
      if (operation.copyFrom !== undefined) {
        const source = requirePattern(track, operation.copyFrom);
        const bars = operation.bars ?? source.bars;
        const window = bars * ticksPerBar(doc);
        pattern = { ...structuredClone(source), id: operation.id, name: operation.name ?? `${source.name} copy`, bars, notes: structuredClone(source.notes).filter(note => note.start < window) };
      } else pattern = { id: operation.id, name: operation.name ?? operation.id, bars: operation.bars ?? 1, notes: [] };
      applyFollow(doc, track, pattern, operation.follow, operation.chordRef);
      track.patterns.push(pattern);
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
      applyFollow(doc, track, pattern, operation.follow, operation.chordRef);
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
        track.clips = operation.clips.map(clip => (clip.transpose ? { bar: clip.bar, patternId: clip.patternId, transpose: clip.transpose } : { bar: clip.bar, patternId: clip.patternId })).sort((a, b) => a.bar - b.bar);
        return;
      }
      const patternBars = new Map(track.patterns.map(pattern => [pattern.id, pattern.bars]));
      const from = operation.from ?? 1;
      const parsed = parseSequence(operation.sequence!, patternBars, from);
      requireValue(track.kind === 'synth' || parsed.clips.every(clip => !clip.transpose), 'WRONG_TRACK', `Track ${track.id} is a drum track; transposing a clip would move its hits to other drums.`);
      // Without from the sequence is the whole arrangement of the track; with from it replaces just the bars it covers.
      const kept = operation.from === undefined ? [] : track.clips.filter(clip => clip.bar < from || clip.bar >= from + parsed.bars);
      track.clips = [...kept, ...parsed.clips].sort((a, b) => a.bar - b.bar);
      return;
    }
    case 'set_automation': {
      const track = requireTrack(doc, operation.trackId);
      requireValue(AUTOMATION_RANGES[operation.param] !== undefined, 'INVALID_AUTOMATION', 'param is volume, pan, cutoff, pitch, reverb or delay.');
      const lanes = (track.automation ?? []).filter(lane => lane.param !== operation.param);
      // clear removes the lane; with points as well it is unclear which one is meant, so neither happens silently.
      requireValue(!(operation.clear && operation.points !== undefined), 'INVALID_INPUT', 'set_automation takes points or clear: true, not both. To replace a lane, just send the new points.');
      if (!operation.clear) {
        requireValue(operation.points !== undefined, 'INVALID_INPUT', 'set_automation needs points, or clear: true to remove the lane.');
        const previous = track.automation?.find(lane => lane.param === operation.param);
        lanes.push({ param: operation.param, points: parsePoints(operation.points!, operation.param, doc.bars), curve: operation.curve ?? previous?.curve ?? 'linear' });
      }
      if (lanes.length) track.automation = lanes; else delete track.automation;
      return;
    }
    case 'set_inserts': {
      const track = requireTrack(doc, operation.trackId);
      const inserts = { ...(track.inserts ?? {}) };
      if (operation.eq === null) delete inserts.eq;
      else if (operation.eq !== undefined) inserts.eq = { ...DEFAULT_EQ, ...(inserts.eq ?? {}), ...operation.eq };
      if (operation.comp === null) delete inserts.comp;
      else if (operation.comp !== undefined) inserts.comp = { ...DEFAULT_COMP, ...(inserts.comp ?? {}), ...operation.comp };
      if (operation.duck === null) delete inserts.duck;
      else if (operation.duck !== undefined) {
        const duck = { ...DEFAULT_DUCK, ...(inserts.duck ?? {}), ...operation.duck } as DuckInsert;
        requireValue(typeof duck.source === 'string' && duck.source !== track.id && doc.tracks.some(other => other.id === duck.source), 'INVALID_INSERTS', `duck needs source, another track of the song (for example the drums). Tracks: ${doc.tracks.filter(other => other.id !== track.id).map(other => other.id).join(', ') || 'none'}.`);
        inserts.duck = duck;
      }
      if (Object.keys(inserts).length) track.inserts = inserts; else delete track.inserts;
      return;
    }
    case 'write_notes': {
      const track = requireTrack(doc, operation.trackId);
      requireValue(track.kind === 'synth', 'WRONG_TRACK', `Track ${track.id} is a drum track; write its patterns with write_drums.`);
      const pattern = requirePattern(track, operation.patternId);
      const reference = referenceChord(doc, pattern);
      const low = operation.voicing?.low !== undefined ? parseNote(operation.voicing.low) : 48;
      const high = operation.voicing?.high !== undefined ? parseNote(operation.voicing.high) : 72;
      requireValue(low !== null && high !== null && low < high, 'INVALID_INPUT', 'voicing needs low below high, both note names such as C3 and C5.');
      const braces = operation.lines.some(line => /\{[^}]*\}/.test(line));
      requireValue(!braces || !pattern.follow, 'FOLLOW_CONFLICT', `Pattern ${track.id}/${pattern.id} follows the chord track, so chords in braces would be moved twice. Write them in a pattern that does not follow (update_pattern follow "off"), or write the chord tones as degrees.`);
      const parsed = parseLines(operation.lines, {
        grid: operation.grid, timeSignature: doc.timeSignature, velocity: operation.velocity ?? DEFAULT_VELOCITY,
        seed: mixSeed(doc.seed, textSeed(track.id), textSeed(pattern.id), operation.fromBar ?? 1),
        ...(operation.relativeTo ? { degree: (degree: number, accidental: number) => degreePitch(degree, accidental, operation.octave ?? 4, operation.relativeTo!, doc.key, reference) } : {}),
        chord: (symbol, previous) => { const chord = parseChord(symbol, doc.key); return chord ? voiceChord(chord, previous, { low: low!, high: high!, voices: operation.voicing?.voices ?? 4 }) : null; },
      });
      const range = coveredRange(doc, pattern, track, operation.fromBar ?? 1, parsed.bars);
      if ((operation.mode ?? 'replace') === 'replace') pattern.notes = pattern.notes.filter(note => note.start < range.from || note.start >= range.to);
      putNotes(pattern, parsed.notes.map(note => ({ ...note, start: note.start + range.from })));
      // Chord tones are meant to move with the chords: such a pattern follows them unless told otherwise.
      if (operation.relativeTo === 'chord' && !pattern.follow) pattern.follow = 'chord';
      return;
    }
    case 'write_drums': {
      const track = requireTrack(doc, operation.trackId);
      if (track.kind !== 'drums') return fail('WRONG_TRACK', `Track ${track.id} is a synth track; write its patterns with write_notes.`);
      const pattern = requirePattern(track, operation.patternId);
      const lanes = new Map(track.kit.lanes.map(lane => [lane.id, lane]));
      for (const lane of Object.keys(operation.lanes)) if (!lanes.has(lane)) fail('UNKNOWN_LANE', `Track ${track.id} has no lane ${lane}. Lanes: ${[...lanes.keys()].join(', ')}.`);
      const parsed = parseDrums(operation.lanes, { grid: operation.grid, timeSignature: doc.timeSignature, seed: mixSeed(doc.seed, textSeed(track.id), textSeed(pattern.id), operation.fromBar ?? 1) });
      const range = coveredRange(doc, pattern, track, operation.fromBar ?? 1, parsed.bars);
      if ((operation.mode ?? 'replace') === 'replace') {
        const written = new Set(Object.keys(operation.lanes).map(lane => lanes.get(lane)!.midi));
        pattern.notes = pattern.notes.filter(note => !written.has(note.pitch) || note.start < range.from || note.start >= range.to);
      }
      putNotes(pattern, parsed.hits.map(hit => ({
        start: range.from + hit.step * parsed.ticksPerStep, length: parsed.ticksPerStep, pitch: lanes.get(hit.lane)!.midi, velocity: hit.velocity,
        ...(hit.flam ? { flam: true } : {}), ...(hit.ret ? { ret: hit.ret } : {}),
      })));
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
    case 'transform_notes': transformNotes(doc, operation); return;
    default: fail('WRONG_KIND', `${operation.op} edits sound effects; this asset is music.`);
  }
}

function applyFollow(doc: MusicDocument, track: Track, pattern: Pattern, follow: string | undefined, chordRef: string | null | undefined) {
  if (follow !== undefined) {
    if (follow === 'off') delete pattern.follow;
    else {
      requireValue(track.kind === 'synth', 'WRONG_TRACK', `Track ${track.id} is a drum track; only synth patterns follow chords.`);
      requireValue((FOLLOW_MODES as readonly string[]).includes(follow), 'INVALID_INPUT', 'follow is chord, scale, root or off.');
      pattern.follow = follow as Pattern['follow'];
    }
  }
  if (chordRef === null) delete pattern.chordRef;
  else if (chordRef !== undefined) { requireChordSymbol(doc, chordRef, `Pattern ${track.id}/${pattern.id} chordRef`); pattern.chordRef = chordRef; }
}

/** transform_notes: pitch changes first, then timing (reverse, shift, strum, arpeggio), gate, echoes, humanizing and velocity. */
function transformNotes(doc: MusicDocument, operation: Extract<Operation, { op: 'transform_notes' }>) {
  const track = requireTrack(doc, operation.trackId);
  const pattern = requirePattern(track, operation.patternId);
  const barTicks = ticksPerBar(doc), window = pattern.bars * barTicks;
  const from = operation.bars ? (operation.bars.from - 1) * barTicks : 0, to = operation.bars ? operation.bars.to * barTicks : window;
  requireValue(from < to && to <= window, 'INVALID_INPUT', `bars must lie within the pattern (1-${pattern.bars}).`);
  const pitchChange = operation.transpose || operation.scaleSteps || operation.invert !== undefined || operation.rotate || operation.arpeggiate;
  requireValue(!pitchChange || track.kind === 'synth', 'WRONG_TRACK', `Track ${track.id} is a drum track; changing pitches would move hits to other drums.`);
  let notes = pattern.notes.filter(note => note.start >= from && note.start < to).map(note => ({ ...note }));
  const checkPitch = (pitch: number, what: string) => { if (pitch < 0 || pitch > 127) fail('INVALID_NOTE', `${what} would move a note to pitch ${pitch}, outside 0-127.`); return pitch; };

  if (operation.transpose) for (const note of notes) note.pitch = checkPitch(note.pitch + operation.transpose, 'transpose');
  if (operation.scaleSteps) for (const note of notes) note.pitch = checkPitch(scaleStep(note.pitch, operation.scaleSteps, doc.key), 'scaleSteps');
  if (operation.invert !== undefined) {
    const pivot = parseNote(operation.invert)!;
    for (const note of notes) {
      // Count scale steps from the pivot and go as many the other way.
      let steps = 0, probe = pivot;
      const up = note.pitch >= pivot;
      while ((up ? probe < note.pitch : probe > note.pitch) && Math.abs(steps) < 64) { probe = scaleStep(probe, up ? 1 : -1, doc.key); steps += up ? 1 : -1; }
      note.pitch = checkPitch(probe === note.pitch ? scaleStep(pivot, -steps, doc.key) : 2 * pivot - note.pitch, 'invert');
    }
  }
  if (operation.rotate) {
    const order = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    const pitches = order.map(note => note.pitch);
    order.forEach((note, index) => { note.pitch = pitches[(((index + operation.rotate!) % pitches.length) + pitches.length) % pitches.length]; });
  }
  if (operation.reverse) for (const note of notes) note.start = Math.max(from, from + to - (note.start + Math.min(note.length, to - note.start)));
  if (operation.shift) for (const note of notes) {
    note.start += operation.shift;
    if (note.start < 0 || note.start >= window) fail('NOTE_OUTSIDE', `shift would move a note to tick ${note.start}, outside the pattern (0-${window - 1}).`);
  }
  if (operation.arpeggiate) {
    const { rate, style = 'up' } = operation.arpeggiate;
    const random = createRng(operation.arpeggiate.seed ?? mixSeed(doc.seed, 0xa7));
    const chords = new Map<number, Note[]>();
    for (const note of notes) (chords.get(note.start) ?? chords.set(note.start, []).get(note.start)!).push(note);
    const result: Note[] = [];
    for (const [start, chord] of chords) {
      if (chord.length < 2) { result.push(...chord); continue; }
      const upward = [...chord].sort((a, b) => a.pitch - b.pitch).map(note => note.pitch);
      const order = style === 'down' ? [...upward].reverse() : style === 'updown' ? [...upward, ...upward.slice(1, -1).reverse()] : upward;
      const length = Math.max(...chord.map(note => note.length));
      const count = Math.max(1, Math.floor(length / rate));
      for (let i = 0; i < count; i++) {
        const pitch = style === 'random' ? upward[Math.floor(random() * upward.length)] : order[i % order.length];
        const at = start + i * rate;
        if (at < window) result.push({ ...chord[0], start: at, length: Math.min(rate, length - i * rate), pitch });
      }
    }
    notes = result;
  }
  if (operation.strum) {
    const chords = new Map<number, Note[]>();
    for (const note of notes) (chords.get(note.start) ?? chords.set(note.start, []).get(note.start)!).push(note);
    for (const chord of chords.values()) {
      const ordered = [...chord].sort((a, b) => operation.strum! > 0 ? a.pitch - b.pitch : b.pitch - a.pitch);
      ordered.forEach((note, index) => {
        const delay = Math.min(index * Math.abs(operation.strum!), note.length - 1);
        if (note.start + delay < window) { note.start += delay; note.length -= delay; }
      });
    }
  }
  if (operation.legato !== undefined) {
    const onsets = [...new Set(pattern.notes.map(note => note.start).concat(notes.map(note => note.start)))].sort((a, b) => a - b);
    for (const note of notes) {
      const next = onsets.find(onset => onset > note.start) ?? window;
      note.length = Math.max(1, Math.round((next - note.start) * operation.legato));
    }
  }
  if (operation.echo) {
    const { count, delay, decay = 0.6 } = operation.echo;
    const echoes: Note[] = [];
    for (const note of notes) {
      for (let i = 1; i <= count; i++) {
        const start = note.start + i * delay;
        const velocity = Math.round(note.velocity * decay ** i);
        if (start < window && velocity >= 1) echoes.push({ ...note, start, velocity });
      }
    }
    notes = [...notes, ...echoes];
  }
  if (operation.humanize) {
    const random = createRng(operation.humanize.seed ?? mixSeed(doc.seed, textSeed(track.id), textSeed(pattern.id), 0x4d));
    const timing = operation.humanize.timing ?? 0, amount = operation.humanize.velocity ?? 0;
    for (const note of notes) {
      const shift = Math.round((random() * 2 - 1) * timing);
      note.start = Math.min(window - 1, Math.max(0, note.start + shift));
      note.velocity = Math.min(127, Math.max(1, Math.round(note.velocity + (random() * 2 - 1) * amount)));
    }
  }
  if (operation.velocityScale !== undefined || operation.velocityAdd !== undefined) {
    for (const note of notes) note.velocity = Math.min(127, Math.max(1, Math.round(note.velocity * (operation.velocityScale ?? 1) + (operation.velocityAdd ?? 0))));
  }
  pattern.notes = pattern.notes.filter(note => note.start < from || note.start >= to);
  putNotes(pattern, notes);
}

// ---------------------------------------------------------------------------------------------------------------------
// Diff and scope
// ---------------------------------------------------------------------------------------------------------------------

const noteKey = (note: Note) => `${note.start}:${note.length}:${note.pitch}:${note.velocity}:${note.glide ? 'g' : ''}${note.vib ?? ''}:${note.bend ?? ''}:${note.ret ?? ''}:${note.flam ? 'f' : ''}`;
const instrumentOf = (track: Track) => track.kind === 'synth' ? { patch: track.patch, polyphony: track.polyphony } : { kit: track.kit };
const mixOf = (track: Track) => ({ volume: track.volume, pan: track.pan, muted: track.muted, sends: track.sends, automation: track.automation ?? null, inserts: track.inserts ?? null, intensity: track.intensity ?? null });

/**
 * What changed between two versions of a song, and whether the edit scope allows it. Content is compared on the
 * flattened timeline, bar by bar, so editing a pattern that is placed several times counts on every bar it sounds,
 * and a new chord counts on every bar a following pattern now plays differently.
 */
export function diffMusic(before: MusicDocument, after: MusicDocument, scope: EditScope): AudioDiff {
  const diff = emptyDiff();
  const changedBars = new Map<string, number[]>();
  const old = new Map(before.tracks.map(track => [track.id, track]));
  const now = new Map(after.tracks.map(track => [track.id, track]));
  const spansBefore = chordTimeline(before), spansAfter = chordTimeline(after);
  for (const track of after.tracks) {
    const previous = old.get(track.id);
    if (!previous) { diff.structure.push(`track ${track.id} added`); continue; }
    const a = flattenTrack(before, previous, spansBefore), b = flattenTrack(after, track, spansAfter);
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
      else if (earlier.bars !== pattern.bars || earlier.name !== pattern.name || earlier.follow !== pattern.follow || earlier.chordRef !== pattern.chordRef) diff.structure.push(`pattern ${track.id}/${pattern.id} changed`);
      oldPatterns.delete(pattern.id);
    }
    for (const id of oldPatterns.keys()) diff.structure.push(`pattern ${track.id}/${id} removed`);
  }
  for (const track of before.tracks) if (!now.has(track.id)) diff.structure.push(`track ${track.id} removed`);
  if (before.tracks.length === after.tracks.length && before.tracks.every(track => now.has(track.id)) && before.tracks.some((track, index) => after.tracks[index].id !== track.id)) diff.structure.push('tracks reordered');
  for (const key of ['bpm', 'timeSignature', 'key', 'swing', 'swingUnit', 'bars', 'loop', 'seed', 'chords', 'plan'] as const) if (!same(before[key] ?? null, after[key] ?? null)) diff.settings.push(key);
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
      // A following pattern keeps its line close to the chord before, so a changed chord can move the bars after it.
      const followed = diff.settings.includes('chords') && track.patterns.some(pattern => pattern.follow);
      const reason = followed
        ? ' Its patterns follow the chord track and stay close to the chord before, so a changed chord can move the next bars too; widen editScope.bars to include them.'
        : shared.length ? ` Patterns placed more than once sound on every bar they are placed: ${shared.join(', ')}. To change only some bars, copy the pattern with add_pattern copyFrom, edit the copy and arrange it there.` : '';
      fail('SCOPE_VIOLATION', `Track ${trackId} would also change on bar(s) ${barRanges(outside)}, outside editScope.bars ${scope.bars.from}-${scope.bars.to}.${reason}`);
    }
  }
  if (diff.instruments.length && !scope.allowInstrumentChanges) fail('SCOPE_VIOLATION', 'Changing a patch or kit needs editScope.allowInstrumentChanges.');
  if (diff.mix.length && !scope.allowMixChanges) fail('SCOPE_VIOLATION', 'Changing volume, pan, sends, mute, automation, inserts or the master needs editScope.allowMixChanges.');
  if (diff.structure.length && !scope.allowStructureChanges) fail('SCOPE_VIOLATION', 'Adding, removing, renaming or reordering tracks and patterns, and changing the arrangement, needs editScope.allowStructureChanges.');
  if (diff.settings.length && !scope.allowSongSettings) fail('SCOPE_VIOLATION', 'Changing tempo, time signature, key, swing, length, loop, chords or the plan needs editScope.allowSongSettings.');
  return diff;
}

/** The arrangement of a track as sequence text, e.g. "A A B _ | . . C C". */
export function sequenceOf(doc: MusicDocument, track: Track): string {
  return formatSequence(track.clips as Clip[], new Map(track.patterns.map(pattern => [pattern.id, pattern.bars])), doc.bars);
}
