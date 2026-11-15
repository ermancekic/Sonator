import { describe, expect, it } from 'vitest';
import * as schema from '../src/contracts.js';
import { analyzeAudio, stemStats } from '../src/dsp/analyze.js';
import { createSongRenderer, renderAll, songBarSeconds } from '../src/dsp/render.js';
import { applyOperations, createDocument, describeDocument, fullScope, validateDocument } from '../src/engine.js';
import { encodeMidi } from '../src/midi.js';
import { barRanges, flattenTrack, sequenceOf } from '../src/music.js';
import { DRUM_KITS, PROFILE_PRESETS } from '../src/presets.js';
import { hasPitch, makePatch, patchProblems } from '../src/patch.js';
import { analyzeSong, chordsPerBar } from '../src/song-analysis.js';
import type { EditScope, MusicDocument, Operation, SoundProfile } from '../src/types.js';

const RATE = 44100;
const blank = (extra: Record<string, unknown> = {}) => createDocument({
  kind: 'music', bpm: 120, key: { tonic: 'A', scale: 'minor' }, bars: 8,
  tracks: [{ id: 'lead', preset: 'chip-lead' }, { id: 'bass', preset: 'square-bass' }, { id: 'drums', kind: 'drums', kit: 'electro' }], ...extra,
}) as MusicDocument;
const apply = (doc: MusicDocument, operations: Operation[], scope: EditScope = fullScope(), profile?: SoundProfile) => {
  const result = applyOperations(doc, operations, scope, { profile });
  return { ...result, document: result.document as MusicDocument };
};
/** Eight bars: a two-bar lead phrase used four times, a one-bar bass line, drums from bar 3. */
const song = () => apply(blank(), [
  { op: 'add_pattern', trackId: 'lead', id: 'A', bars: 2 },
  { op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['A4:4 C5:4 E5:4 C5:4 | D5:4 C5:4 B4:4 r:4'] },
  { op: 'add_pattern', trackId: 'bass', id: 'A' },
  { op: 'write_notes', trackId: 'bass', patternId: 'A', lines: ['A2:4 A2:4 E2:4 A2:4'] },
  { op: 'add_pattern', trackId: 'drums', id: 'A' },
  { op: 'write_drums', trackId: 'drums', patternId: 'A', lanes: { kick: 'x---x---x---x---', snare: '----x-------x---', hat: 'x-x-x-x-x-x-x-x-' } },
  { op: 'arrange', trackId: 'lead', sequence: 'A _ A _ | A _ A _' },
  { op: 'arrange', trackId: 'bass', sequence: 'A A A A | A A A A' },
  { op: 'arrange', trackId: 'drums', sequence: '. . A A | A A A A' },
]).document;
const renderSong = (doc: MusicDocument, options = {}) => renderAll(createSongRenderer(doc, RATE, options));
const level = (signal: Float32Array, from: number, to: number) => { let sum = 0; for (let i = Math.round(from * RATE); i < Math.round(to * RATE); i++) sum += signal[i] * signal[i]; return Math.sqrt(sum / ((to - from) * RATE)); };

describe('songs', () => {
  it('creates tracks from presets and kits with profile defaults', () => {
    const doc = blank();
    expect(doc).toMatchObject({ kind: 'music', bpm: 120, bars: 8, loop: null, timeSignature: [4, 4] });
    expect(doc.tracks.map(track => [track.id, track.kind, track.volume])).toEqual([['lead', 'synth', -6], ['bass', 'synth', -6], ['drums', 'drums', -6]]);
    expect(doc.tracks[2].kind === 'drums' && doc.tracks[2].kit.lanes.map(lane => lane.id)).toContain('openhat');
    const fromProfile = createDocument({ kind: 'music' }, { profile: PROFILE_PRESETS.lofi }) as MusicDocument;
    expect(fromProfile).toMatchObject({ bpm: 80, key: { tonic: 'D', scale: 'dorian' } });
    expect(() => createDocument({ kind: 'music', tracks: [{ id: 'x', kit: 'nope' }] })).toThrow(/UNKNOWN_PRESET/);
    expect(() => createDocument({ kind: 'music', tracks: [{ id: 'x', kind: 'drums', preset: 'bell' }] })).toThrow(/INVALID_INSTRUMENT/);
    expect(schema.documentSchema.safeParse(song()).success).toBe(true);
  });
  it('ships valid drum kits that share lanes and MIDI keys', () => {
    expect(DRUM_KITS.map(kit => kit.name).slice(0, 2)).toEqual(['electro', 'chip']);
    const [first, ...others] = DRUM_KITS;
    for (const kit of DRUM_KITS) for (const lane of kit.kit.lanes) expect(patchProblems(lane.patch), `${kit.name}/${lane.id}`).toEqual([]);
    for (const kit of others) expect(kit.kit.lanes.map(lane => [lane.id, lane.midi])).toEqual(first.kit.lanes.map(lane => [lane.id, lane.midi]));
  });
  it('describes a song and flattens it onto the timeline', () => {
    const doc = song();
    expect(describeDocument(doc)).toEqual({ durationSec: 16, tracks: 3, bars: 8, bpm: 120, key: 'A minor', notes: 28 + 32 + 84 });
    const lead = flattenTrack(doc, doc.tracks[0]);
    expect(lead).toHaveLength(28);
    expect(lead[7]).toMatchObject({ start: 2 * 384, pitch: 69, bar: 3, patternId: 'A' });
    expect(doc.tracks.map(track => sequenceOf(doc, track))).toEqual(['A _ A _ | A _ A _', 'A A A A | A A A A', '. . A A | A A A A']);
    expect(barRanges([5, 1, 2, 3, 9, 3])).toBe('1-3, 5, 9');
  });
  it('validates structure and explains what is wrong', () => {
    const cases: [(doc: MusicDocument) => void, string][] = [
      [doc => { doc.bpm = 500; }, 'INVALID_SONG'],
      [doc => { doc.key.scale = 'happy'; }, 'INVALID_SONG'],
      [doc => { doc.loop = { from: 5, to: 2 }; }, 'INVALID_LOOP'],
      [doc => { doc.bars = 4; }, 'CLIP_OUTSIDE'],
      [doc => { doc.tracks[0].clips.push({ bar: 2, patternId: 'A' }); }, 'CLIP_OVERLAP'],
      [doc => { doc.tracks[0].clips[0].patternId = 'Z'; }, 'UNKNOWN_PATTERN'],
      [doc => { doc.tracks[0].patterns[0].notes.push({ start: 9999, length: 24, pitch: 60, velocity: 100 }); }, 'NOTE_OUTSIDE'],
      [doc => { doc.tracks[0].patterns[0].notes.push({ ...doc.tracks[0].patterns[0].notes[0] }); }, 'DUPLICATE_NOTE'],
      [doc => { doc.tracks[0].patterns[0].notes[0].velocity = 0; }, 'INVALID_NOTE'],
      [doc => { doc.tracks[2].patterns[0].notes[0].pitch = 1; }, 'UNKNOWN_LANE'],
      [doc => { doc.tracks[1].id = 'lead'; }, 'DUPLICATE_ID'],
      [doc => { doc.tracks[0].patterns[0].id = '_'; }, 'INVALID_ID'],
      [doc => { doc.tracks[0].volume = 40; }, 'INVALID_TRACK'],
      [doc => { if (doc.tracks[2].kind === 'drums') doc.tracks[2].kit.lanes[1].midi = doc.tracks[2].kit.lanes[0].midi; }, 'INVALID_KIT'],
      [doc => { doc.bpm = 20; doc.bars = 256; }, 'SONG_LENGTH'],
    ];
    for (const [breakIt, code] of cases) {
      const doc = song(); breakIt(doc);
      const report = validateDocument(doc);
      expect(report.valid, code).toBe(false);
      expect(report.issues.map(issue => issue.code), code).toContain(code);
    }
    expect(validateDocument(blank()).issues.map(issue => issue.code)).toEqual(['EMPTY_TRACK', 'EMPTY_TRACK', 'EMPTY_TRACK', 'EMPTY_ASSET']);
    expect(validateDocument(song()).issues).toEqual([]);
    const profile = structuredClone(PROFILE_PRESETS['chiptune-8bit']);
    expect(validateDocument(song(), { profile }).issues.map(issue => issue.code)).not.toContain('PROFILE_TRACKS');
    profile.constraints.maxTracks = 2;
    expect(validateDocument(song(), { profile })).toMatchObject({ valid: true });
    expect(validateDocument(song(), { profile }).issues.map(issue => issue.code)).toContain('PROFILE_TRACKS');
    profile.constraints.locked = true;
    expect(validateDocument(song(), { profile }).valid).toBe(false);
  });
});

describe('music operations', () => {
  it('writes notes into part of a pattern and merges or replaces', () => {
    const doc = song();
    const replaced = apply(doc, [{ op: 'write_notes', trackId: 'lead', patternId: 'A', fromBar: 2, lines: ['E5:8 D5:8'] }]).document;
    expect(replaced.tracks[0].patterns[0].notes.map(note => note.pitch)).toEqual([69, 72, 76, 72, 76, 74]);
    const merged = apply(doc, [{ op: 'write_notes', trackId: 'lead', patternId: 'A', mode: 'merge', lines: ['A3:16 | r:16'], velocity: 60 }]).document;
    expect(merged.tracks[0].patterns[0].notes).toHaveLength(8);
    expect(merged.tracks[0].patterns[0].notes[0]).toEqual({ start: 0, length: 384, pitch: 57, velocity: 60 });
    expect(() => apply(doc, [{ op: 'write_notes', trackId: 'lead', patternId: 'A', fromBar: 2, lines: ['E5:16 | D5:16'] }])).toThrow(/PATTERN_LENGTH.*covers bars 2-3/);
    expect(() => apply(doc, [{ op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['E5:15'] }])).toThrow(/NOTATION_BAR_LENGTH/);
    expect(() => apply(doc, [{ op: 'write_notes', trackId: 'drums', patternId: 'A', lines: ['E5:16'] }])).toThrow(/WRONG_TRACK.*write_drums/);
    expect(() => apply(doc, [{ op: 'write_notes', trackId: 'lead', patternId: 'Q', lines: ['E5:16'] }])).toThrow(/UNKNOWN_PATTERN.*Patterns: A/);
    expect(() => apply(doc, [{ op: 'write_notes', trackId: 'solo', patternId: 'A', lines: ['E5:16'] }])).toThrow(/UNKNOWN_TRACK.*Tracks: lead, bass, drums/);
  });
  it('writes drum lanes without touching the lanes it is not given', () => {
    const doc = song();
    const edited = apply(doc, [{ op: 'write_drums', trackId: 'drums', patternId: 'A', lanes: { snare: '----x--x-x--x---', clap: '----X-------X---' } }]).document;
    const count = (midi: number) => edited.tracks[2].patterns[0].notes.filter(note => note.pitch === midi).length;
    expect([count(36), count(38), count(39), count(42)]).toEqual([4, 4, 2, 8]);
    expect(edited.tracks[2].patterns[0].notes.find(note => note.pitch === 39)!.velocity).toBe(127);
    expect(() => apply(doc, [{ op: 'write_drums', trackId: 'drums', patternId: 'A', lanes: { bongo: 'x---x---x---x---' } }])).toThrow(/UNKNOWN_LANE.*Lanes: kick, snare/);
    expect(() => apply(doc, [{ op: 'write_drums', trackId: 'lead', patternId: 'A', lanes: { kick: 'x---x---x---x---' } }])).toThrow(/WRONG_TRACK.*write_notes/);
  });
  it('arranges patterns as a whole or from a bar on', () => {
    const doc = apply(song(), [{ op: 'add_pattern', trackId: 'bass', id: 'B', copyFrom: 'A' }]).document;
    expect(apply(doc, [{ op: 'arrange', trackId: 'bass', sequence: 'A A' }]).document.tracks[1].clips).toEqual([{ bar: 1, patternId: 'A' }, { bar: 2, patternId: 'A' }]);
    const partial = apply(doc, [{ op: 'arrange', trackId: 'bass', sequence: 'B B', from: 5 }]).document;
    expect(sequenceOf(partial, partial.tracks[1])).toBe('A A A A | B B A A');
    expect(apply(doc, [{ op: 'arrange', trackId: 'bass', clips: [{ bar: 8, patternId: 'B' }, { bar: 1, patternId: 'A' }] }]).document.tracks[1].clips.map(clip => clip.bar)).toEqual([1, 8]);
    expect(() => apply(doc, [{ op: 'arrange', trackId: 'bass', sequence: 'A A A A A A A A A' }])).toThrow(/INVALID_DOCUMENT.*ends on bar 9.*song_settings bars/);
    expect(() => apply(doc, [{ op: 'arrange', trackId: 'lead', sequence: 'A A' }])).toThrow(/NOTATION_SEQUENCE.*2 bars long/);
    expect(() => apply(doc, [{ op: 'arrange', trackId: 'lead', sequence: 'A _', clips: [] }])).toThrow(/INVALID_INPUT/);
  });
  it('manages tracks and patterns', () => {
    const doc = song();
    const grown = apply(doc, [
      { op: 'add_track', id: 'pad', name: 'Pad', preset: 'warm-pad', index: 1 },
      { op: 'add_track', id: 'lead2', copyFrom: 'lead' },
      { op: 'update_track', trackId: 'pad', volume: -12, pan: 0.3, sends: { reverb: 0.5 }, polyphony: 4 },
      { op: 'update_pattern', trackId: 'bass', patternId: 'A', name: 'Root', bars: 2 },
      { op: 'arrange', trackId: 'bass', sequence: 'A _ A _ A _ A _' },
    ]).document;
    expect(grown.tracks.map(track => track.id)).toEqual(['lead', 'pad', 'bass', 'drums', 'lead2']);
    expect(grown.tracks[1]).toMatchObject({ name: 'Pad', volume: -12, pan: 0.3, sends: { reverb: 0.5, delay: 0 }, polyphony: 4 });
    expect(grown.tracks[4]).toMatchObject({ name: 'lead copy', clips: doc.tracks[0].clips });
    expect(grown.tracks[2].patterns[0]).toMatchObject({ name: 'Root', bars: 2 });
    const reordered = apply(grown, [{ op: 'reorder_tracks', trackIds: ['drums', 'bass', 'pad', 'lead', 'lead2'] }, { op: 'remove_track', trackId: 'lead2' }, { op: 'remove_pattern', trackId: 'lead', patternId: 'A' }]).document;
    expect(reordered.tracks.map(track => track.id)).toEqual(['drums', 'bass', 'pad', 'lead']);
    expect(reordered.tracks[3]).toMatchObject({ patterns: [], clips: [] });
    expect(() => apply(doc, [{ op: 'reorder_tracks', trackIds: ['lead', 'bass'] }])).toThrow(/INVALID_ORDER/);
    expect(() => apply(doc, [{ op: 'add_pattern', trackId: 'lead', id: 'A' }])).toThrow(/DUPLICATE_ID/);
    expect(() => apply(doc, [{ op: 'add_pattern', trackId: 'lead', id: '_' }])).toThrow(/INVALID_ID/);
    expect(() => apply(doc, [{ op: 'update_pattern', trackId: 'lead', patternId: 'A', bars: 1 }])).toThrow(/PATTERN_NOTES.*drop 3 note/);
    expect(() => apply(doc, [{ op: 'update_pattern', trackId: 'bass', patternId: 'A', bars: 2 }])).toThrow(/INVALID_DOCUMENT.*overlap on bar 2/);
    expect(() => apply(doc, [{ op: 'update_track', trackId: 'drums', polyphony: 2 }])).toThrow(/INVALID_TRACK/);
  });
  it('edits and transforms single notes', () => {
    const doc = song();
    const edited = apply(doc, [{ op: 'edit_notes', trackId: 'bass', patternId: 'A', remove: [{ start: 192, pitch: 40 }], add: [{ start: 192, length: 96, pitch: 43, velocity: 90 }, { start: 0, length: 48, pitch: 45, velocity: 110 }] }]).document;
    expect(edited.tracks[1].patterns[0].notes).toEqual([
      { start: 0, length: 48, pitch: 45, velocity: 110 }, { start: 96, length: 96, pitch: 45, velocity: 100 },
      { start: 192, length: 96, pitch: 43, velocity: 90 }, { start: 288, length: 96, pitch: 45, velocity: 100 },
    ]);
    expect(() => apply(doc, [{ op: 'edit_notes', trackId: 'bass', patternId: 'A', remove: [{ start: 1, pitch: 40 }] }])).toThrow(/NOTE_NOT_FOUND/);
    const moved = apply(doc, [{ op: 'transform_notes', trackId: 'lead', patternId: 'A', bars: { from: 2, to: 2 }, transpose: 12, velocityScale: 0.5, velocityAdd: 10 }]).document;
    expect(moved.tracks[0].patterns[0].notes.map(note => [note.pitch, note.velocity])).toEqual([[69, 100], [72, 100], [76, 100], [72, 100], [86, 60], [84, 60], [83, 60]]);
    expect(apply(doc, [{ op: 'transform_notes', trackId: 'bass', patternId: 'A', shift: 24 }]).document.tracks[1].patterns[0].notes.map(note => note.start)).toEqual([24, 120, 216, 312]);
    expect(() => apply(doc, [{ op: 'transform_notes', trackId: 'bass', patternId: 'A', shift: -24 }])).toThrow(/NOTE_OUTSIDE/);
    expect(() => apply(doc, [{ op: 'transform_notes', trackId: 'drums', patternId: 'A', transpose: 2 }])).toThrow(/WRONG_TRACK/);
    expect(() => apply(doc, [{ op: 'transform_notes', trackId: 'lead', patternId: 'A', transpose: 60 }])).toThrow(/INVALID_NOTE/);
  });
  it('changes instruments, drum sounds, settings and the master', () => {
    const doc = song();
    const edited = apply(doc, [
      { op: 'set_instrument', trackId: 'lead', preset: 'saw-lead' },
      { op: 'patch_params', trackId: 'bass', params: { 'filter.cutoff': 900 } },
      { op: 'set_instrument', trackId: 'drums', kit: 'chip' },
      { op: 'patch_params', trackId: 'drums', laneId: 'kick', params: { 'amp.decay': 0.2 } },
      { op: 'set_instrument', trackId: 'drums', laneId: 'snare', preset: 'bell' },
      { op: 'song_settings', bpm: 140, swing: 0.3, key: { tonic: 'C', scale: 'major' }, loop: { from: 1, to: 8 } },
      { op: 'set_master', gain: -3, reverb: { level: 0.5 } },
    ]);
    const [lead, bass, drums] = edited.document.tracks;
    expect(lead.kind === 'synth' && lead.patch.osc1.wave).toBe('saw');
    expect(bass.kind === 'synth' && bass.patch.filter.cutoff).toBe(900);
    expect(drums.kind === 'drums' && [drums.kit.lanes[0].patch.osc1.wave, drums.kit.lanes[0].patch.amp.decay, drums.kit.lanes[1].patch.fm]).toEqual(['triangle', 0.2, 2.4]);
    expect(edited.document).toMatchObject({ bpm: 140, swing: 0.3, loop: { from: 1, to: 8 }, master: { gain: -3 } });
    expect(edited.diff).toMatchObject({ content: [], instruments: ['lead', 'bass', 'drums'], mix: ['master'], settings: ['bpm', 'key', 'swing', 'loop'], structure: [] });
    expect(edited.validation.info).toMatchObject({ bpm: 140, key: 'C major' });
    expect(() => apply(doc, [{ op: 'set_instrument', trackId: 'drums', preset: 'bell' }])).toThrow(/INVALID_INSTRUMENT.*drum track/);
    expect(() => apply(doc, [{ op: 'patch_params', trackId: 'drums', params: { gain: 0 } }])).toThrow(/UNKNOWN_LANE.*needs laneId/);
    expect(() => apply(doc, [{ op: 'set_instrument', trackId: 'lead', kit: 'chip' }])).toThrow(/INVALID_INSTRUMENT/);
    expect(() => apply(doc, [{ op: 'sfx_generate', category: 'coin' }])).toThrow(/WRONG_KIND/);
  });
});

describe('music diff and edit scope', () => {
  it('reports the song bars that sound different, not the pattern that was touched', () => {
    const { diff } = apply(song(), [{ op: 'write_notes', trackId: 'lead', patternId: 'A', fromBar: 2, lines: ['E5:8 D5:8'] }]);
    expect(diff.content).toEqual([{ id: 'lead', bars: '2, 4, 6, 8', notesAdded: 8, notesRemoved: 12 }]);
    expect(diff.structure).toEqual([]);
    expect(apply(song(), [{ op: 'arrange', trackId: 'drums', sequence: 'A A', from: 1 }]).diff).toMatchObject({ content: [{ id: 'drums', bars: '1-2', notesAdded: 28, notesRemoved: 0 }], structure: ['track drums arranged'] });
  });
  it('rejects an edit that leaks out of the allowed bars and says how to keep it local', () => {
    const doc = song();
    const leak = () => apply(doc, [{ op: 'write_notes', trackId: 'lead', patternId: 'A', fromBar: 2, lines: ['E5:8 D5:8'] }], { trackIds: ['lead'], bars: { from: 8, to: 8 } });
    expect(leak).toThrow(/SCOPE_VIOLATION: Track lead would also change on bar\(s\) 2, 4, 6, outside editScope.bars 8-8/);
    expect(leak).toThrow(/A \(bars 1, 3, 5, 7\).*add_pattern copyFrom/);
    // The recommended way: copy the pattern, edit the copy and place it on the bars in question.
    const local = apply(doc, [
      { op: 'add_pattern', trackId: 'lead', id: 'A2', copyFrom: 'A' },
      { op: 'write_notes', trackId: 'lead', patternId: 'A2', fromBar: 2, lines: ['E5:8 D5:8'] },
      { op: 'arrange', trackId: 'lead', sequence: 'A2 _', from: 7 },
    ], { trackIds: ['lead'], bars: { from: 7, to: 8 }, allowStructureChanges: true });
    expect(local.diff.content).toEqual([{ id: 'lead', bars: '8', notesAdded: 2, notesRemoved: 3 }]);
    expect(sequenceOf(local.document, local.document.tracks[0])).toBe('A _ A _ | A _ A2 _');
  });
  it('needs the matching permission and respects track scope and locks', () => {
    const doc = song();
    const note: Operation = { op: 'write_notes', trackId: 'bass', patternId: 'A', lines: ['A2:8 E2:8'] };
    expect(apply(doc, [note], {}).diff.content[0].id).toBe('bass');
    expect(() => apply(doc, [note], { trackIds: ['lead'] })).toThrow(/Track bass is outside editScope.trackIds/);
    expect(() => apply(doc, [{ op: 'set_instrument', trackId: 'lead', preset: 'bell' }], {})).toThrow(/allowInstrumentChanges/);
    expect(() => apply(doc, [{ op: 'update_track', trackId: 'lead', volume: -9 }], {})).toThrow(/allowMixChanges/);
    expect(() => apply(doc, [{ op: 'song_settings', bpm: 90 }], {})).toThrow(/allowSongSettings/);
    expect(() => apply(doc, [{ op: 'add_pattern', trackId: 'lead', id: 'B' }], {})).toThrow(/allowStructureChanges/);
    expect(() => apply(doc, [{ op: 'arrange', trackId: 'bass', sequence: 'A', from: 1 }], { allowStructureChanges: true }).diff).not.toThrow();
    expect(() => apply(doc, [{ op: 'arrange', trackId: 'bass', sequence: '.', from: 1 }], {})).toThrow(/allowStructureChanges/);
    expect(() => apply(doc, [{ op: 'add_pattern', trackId: 'bass', id: 'B' }], { trackIds: ['lead'], allowStructureChanges: true })).toThrow(/Track bass is outside/);
    const locked = apply(doc, [{ op: 'update_track', trackId: 'bass', locked: true }]).document;
    expect(() => apply(locked, [note])).toThrow(/TRACK_LOCKED/);
    expect(() => apply(locked, [{ op: 'add_pattern', trackId: 'bass', id: 'B' }])).toThrow(/TRACK_LOCKED/);
    expect(() => apply(locked, [{ op: 'remove_track', trackId: 'bass' }])).toThrow(/TRACK_LOCKED/);
    expect(apply(locked, [{ op: 'update_track', trackId: 'bass', locked: false }]).document.tracks[1].locked).toBe(false);
  });
});

describe('song rendering', () => {
  it('plays every note at its place and rings out after the last bar', () => {
    const doc = song();
    const renderer = createSongRenderer(doc, RATE);
    const { left } = renderAll(renderer);
    expect(left.length / RATE).toBeGreaterThan(16);
    expect(left.length / RATE).toBeLessThan(18);
    // Drums start in bar 3 (4 s): the mix gets louder there.
    expect(level(left, 4, 8)).toBeGreaterThan(level(left, 0, 4) * 1.15);
    expect(level(left, 16.3, left.length / RATE)).toBeLessThan(level(left, 4, 8) * 0.2);
    expect(songBarSeconds(doc)).toBe(2);
    const levels = renderer.trackLevels(left.length);
    expect(levels.map(entry => entry.id)).toEqual(['lead', 'bass', 'drums']);
    expect(levels.every(entry => entry.peak > 0.05)).toBe(true);
  });
  it('is deterministic and independent of how the caller slices its requests', () => {
    const doc = apply(song(), [{ op: 'update_track', trackId: 'lead', sends: { reverb: 0.4, delay: 0.3 } }, { op: 'song_settings', swing: 0.4 }]).document;
    const whole = renderSong(doc);
    for (const sizes of [[128], [1000, 7, 4096, 33]]) {
      const renderer = createSongRenderer(doc, RATE);
      const left = new Float32Array(renderer.totalFrames!), right = new Float32Array(renderer.totalFrames!);
      let done = 0, turn = 0;
      while (done < left.length) {
        const size = Math.min(sizes[turn++ % sizes.length], left.length - done);
        const l = new Float32Array(size), r = new Float32Array(size);
        const written = renderer.process(l, r, size);
        left.set(l.subarray(0, written), done); right.set(r.subarray(0, written), done); done += written;
      }
      expect(whole.left.every((value, index) => value === left[index]), `chunks of ${sizes}`).toBe(true);
    }
  });
  it('mutes, solos and delays the off-beats with swing', () => {
    const doc = song();
    const muted = apply(doc, [{ op: 'update_track', trackId: 'drums', muted: true }, { op: 'update_track', trackId: 'lead', muted: true }]).document;
    const bassOnly = renderSong(muted), solo = renderSong(doc, { only: ['bass'] });
    expect(bassOnly.left.every((value, index) => value === solo.left[index])).toBe(true);
    // A muted track still sounds when it is asked for explicitly: that is how stems work.
    expect(level(renderSong(muted, { only: ['drums'] }).left, 4, 8)).toBeGreaterThan(0.01);
    const hats = apply(blank({ tracks: [{ id: 'drums', kind: 'drums', kit: 'electro' }] }), [
      { op: 'add_pattern', trackId: 'drums', id: 'A' }, { op: 'write_drums', trackId: 'drums', patternId: 'A', lanes: { rim: '-x--------------' } },
      { op: 'arrange', trackId: 'drums', sequence: 'A', from: 1 }, { op: 'set_master', limiter: false },
    ]).document;
    const onset = (document: MusicDocument) => renderSong(document).left.findIndex(value => Math.abs(value) > 0.01) / RATE;
    const straight = onset(hats), swung = onset(apply(hats, [{ op: 'song_settings', swing: 0.5 }]).document);
    expect(straight).toBeCloseTo(0.125, 2);
    expect(swung - straight).toBeCloseTo(0.0625, 2);
  });
  it('loops without a gap and carries the ring-out across the seam', () => {
    const doc = apply(song(), [{ op: 'song_settings', loop: { from: 3, to: 4 } }]).document;
    const renderer = createSongRenderer(doc, RATE, { loop: true });
    expect(renderer.totalFrames).toBeNull();
    const frames = RATE * 14;
    const left = new Float32Array(frames), right = new Float32Array(frames);
    expect(renderer.process(left, right, frames)).toBe(frames);
    // Bars 3-4 last from 4 s to 8 s; after that the same four seconds repeat.
    expect(level(left, 8, 12)).toBeCloseTo(level(left, 4, 8), 1);
    expect(level(left, 12, 14)).toBeGreaterThan(0.02);
    // The passes are not sample-identical (every drum hit gets fresh noise), but they carry the same music.
    expect(level(left, 13, 14)).toBeCloseTo(level(left, 9, 10), 1);
    // No gap at the seam: the first beat after it is as loud as the first beat of the region.
    expect(level(left, 8, 8.25)).toBeCloseTo(level(left, 4, 4.25), 1);
    expect(renderer.loopFrames).toEqual({ start: 4 * RATE, end: 8 * RATE });
  });
  it('seeks to a bar and restarts notes that are still held there', () => {
    const doc = apply(blank({ tracks: [{ id: 'pad', preset: 'organ' }] }), [
      { op: 'add_pattern', trackId: 'pad', id: 'A', bars: 4 }, { op: 'write_notes', trackId: 'pad', patternId: 'A', lines: ['[A3 C4 E4]:16 | _:16 | _:16 | _:16'] },
      { op: 'arrange', trackId: 'pad', sequence: 'A _ _ _', from: 1 },
    ]).document;
    const renderer = createSongRenderer(doc, RATE);
    renderer.seek(2 * 384);
    expect(Math.round(renderer.tick)).toBe(768);
    const left = new Float32Array(RATE), right = new Float32Array(RATE);
    renderer.process(left, right, RATE);
    expect(level(left, 0.2, 1)).toBeGreaterThan(0.01);
  });
});

describe('song analysis and MIDI', () => {
  it('names the harmony of every bar and finds notes outside the key', () => {
    const doc = apply(blank(), [
      { op: 'add_pattern', trackId: 'lead', id: 'A', bars: 4 },
      { op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['[A3 C4 E4]:16 | [F3 A3 C4]:8 [G3 B3 D4]:8 | [C4 E4 G4]:12 D#4:4 | [E3 G#3 B3]:16'] },
      { op: 'add_pattern', trackId: 'bass', id: 'A', bars: 4 },
      { op: 'write_notes', trackId: 'bass', patternId: 'A', lines: ['A2:12 E2:4 | F2:8 G2:8 | C2:16 | E2:16'] },
      { op: 'arrange', trackId: 'lead', sequence: 'A _ _ _', from: 1 }, { op: 'arrange', trackId: 'bass', sequence: 'A _ _ _', from: 1 },
    ]).document;
    expect(chordsPerBar(doc)).toEqual(['Am', 'F G', 'C', 'E', '-', '-', '-', '-']);
    const mix = renderSong(doc);
    const stems = doc.tracks.filter(track => track.clips.length).map(track => { const stem = renderSong(doc, { only: [track.id] }); return { id: track.id, ...stemStats(stem.left, stem.right, RATE) }; });
    const { music, issues } = analyzeSong(doc, { ...mix, sampleRate: RATE }, stems);
    expect(music.inKeyPct).toBe(95);
    expect(music.outOfKey).toEqual([{ trackId: 'lead', bar: 3, note: 'D#4' }]); // the leading tone G# of the V chord is in A minor
    expect(music.energyDb).toHaveLength(8);
    expect(music.energyDb[0]).toBeGreaterThan(-40);
    expect(music.energyDb[6]).toBeLessThan(-60);
    expect(music.tracks.map(track => [track.id, track.notes, track.range, track.maxPolyphony, track.activeBars])).toEqual([
      ['lead', 16, ['E3', 'G4'], 3, '1-4'], ['bass', 6, ['C2', 'A2'], 1, '1-4'], ['drums', 0, null, 0, ''],
    ]);
    expect(music.tracks[0].rmsDb).toBeGreaterThan(-40);
    expect(music.tracks[1].centroidHz).toBeLessThan(music.tracks[0].centroidHz);
    expect(issues.map(issue => issue.code)).toEqual(['SILENT_BARS']);
    // Bar 5 still carries the ring-out of bar 4.
    expect(issues[0].message).toContain('6-8');
  });
  it('names a bar whose bass walks between chord tones as one chord, and counts held notes as active', () => {
    const doc = apply(blank(), [
      { op: 'add_pattern', trackId: 'lead', id: 'A', bars: 2 },
      // Asus4 held over two bars; the bass walks from A to E inside the chord, then to G, which is not in it.
      { op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['[A3 D4 E4]:16 | _:16'] },
      { op: 'add_pattern', trackId: 'bass', id: 'A', bars: 2 },
      { op: 'write_notes', trackId: 'bass', patternId: 'A', lines: ['A2:8 E2:8 | A2:8 G2:8'] },
      { op: 'arrange', trackId: 'lead', sequence: 'A _', from: 1 }, { op: 'arrange', trackId: 'bass', sequence: 'A _', from: 1 },
    ]).document;
    const bars = chordsPerBar(doc);
    expect(bars[0]).not.toContain(' ');
    expect(bars[1]).toContain(' ');
    const silence = { left: new Float32Array(RATE), right: new Float32Array(RATE), sampleRate: RATE };
    const { music } = analyzeSong(doc, silence, []);
    expect(music.tracks.find(track => track.id === 'lead')!.activeBars).toBe('1-2');
  });
  it('leaves noise-only tracks out of the harmony, the key fit and the clashes', () => {
    expect(hasPitch(makePatch({ osc1: { wave: 'noise' } }))).toBe(false);
    expect(hasPitch(makePatch({ osc1: { wave: 'pink' }, osc2: { wave: 'lfsr', level: 0.5 } }))).toBe(false);
    expect(hasPitch(makePatch({ osc1: { wave: 'noise' }, osc2: { wave: 'sine', level: 0.3 } }))).toBe(true);
    expect(hasPitch(makePatch({ osc1: { wave: 'square', level: 0 }, osc2: { wave: 'noise', level: 0.5 } }))).toBe(false);
    const doc = apply(blank({ tracks: [{ id: 'keys', preset: 'e-piano' }, { id: 'rain', preset: 'noise-sweep' }] }), [
      { op: 'add_pattern', trackId: 'keys', id: 'A' }, { op: 'write_notes', trackId: 'keys', patternId: 'A', lines: ['[A3 C4 E4]:16'] },
      // Held a semitone above the root and outside A minor: harmless for a texture, a clash for a tone.
      { op: 'add_pattern', trackId: 'rain', id: 'A' }, { op: 'write_notes', trackId: 'rain', patternId: 'A', lines: ['A#3:16'] },
      { op: 'arrange', trackId: 'keys', sequence: 'A', from: 1 }, { op: 'arrange', trackId: 'rain', sequence: 'A', from: 1 },
    ]).document;
    const silence = { left: new Float32Array(RATE), right: new Float32Array(RATE), sampleRate: RATE };
    expect(chordsPerBar(doc)[0]).toBe('Am');
    const { music, issues } = analyzeSong(doc, silence, []);
    expect(music.inKeyPct).toBe(100);
    expect(music.clashes).toEqual([]);
    expect(issues.map(issue => issue.code)).not.toContain('CLASH');
    expect(music.tracks.find(track => track.id === 'rain')).toMatchObject({ unpitched: true, notes: 1, range: ['Bb3', 'Bb3'] }); // the flat second of A minor
    expect(music.tracks.find(track => track.id === 'keys')!.unpitched).toBeUndefined();
    // The same note on a tonal patch counts again.
    const tonal = apply(doc, [{ op: 'set_instrument', trackId: 'rain', preset: 'warm-pad' }]).document;
    const again = analyzeSong(tonal, silence, []).music;
    expect(again.inKeyPct).toBe(75);
    expect(again.clashes).toEqual([{ bar: 1, beat: 1, a: 'keys A3', b: 'rain Bb3', beats: 4 }]);
    expect(again.tracks.find(track => track.id === 'rain')!.unpitched).toBeUndefined();
  });
  it('flags sustained semitone clashes and a jump at the loop seam', () => {
    const doc = apply(blank(), [
      { op: 'add_pattern', trackId: 'lead', id: 'A' }, { op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['C5:16'] },
      { op: 'add_pattern', trackId: 'bass', id: 'A' }, { op: 'write_notes', trackId: 'bass', patternId: 'A', lines: ['B3:8 A3:8'] },
      { op: 'arrange', trackId: 'lead', sequence: '. A', from: 1 }, { op: 'arrange', trackId: 'bass', sequence: '. A', from: 1 },
      { op: 'song_settings', bars: 2, loop: { from: 1, to: 2 } },
    ]).document;
    const mix = renderSong(doc);
    const { music, issues } = analyzeSong(doc, { ...mix, sampleRate: RATE }, []);
    expect(music.clashes).toEqual([{ bar: 2, beat: 1, a: 'lead C5', b: 'bass B3', beats: 2 }]);
    // The loop ends at full level and restarts in silence.
    expect(music.loopSeam!.ok).toBe(false);
    expect(music.loopSeam!.jumpDb).toBeLessThan(-18);
    expect(issues.map(issue => issue.code)).toEqual(expect.arrayContaining(['CLASH', 'LOOP_SEAM', 'SILENT_BARS']));
    const report = analyzeAudio(mix.left, mix.right, RATE, { kind: 'music' });
    expect(report.level.lufs).toBeLessThan(-10);
  });
  it('writes a format 1 MIDI file with tempo, metre, key and one track per song track', () => {
    const doc = apply(blank({ tracks: [{ id: 'lead' }, { id: 'drums', kind: 'drums' }] }), [
      { op: 'add_pattern', trackId: 'lead', id: 'A' }, { op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['C4:4 C4:4 r:8'] },
      { op: 'add_pattern', trackId: 'drums', id: 'A' }, { op: 'write_drums', trackId: 'drums', patternId: 'A', lanes: { kick: 'x---------------' } },
      { op: 'arrange', trackId: 'lead', sequence: 'A', from: 1 }, { op: 'arrange', trackId: 'drums', sequence: 'A', from: 1 },
    ]).document;
    const bytes = Array.from(encodeMidi(doc));
    expect(bytes.slice(0, 14)).toEqual([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 3, 0, 96]);
    // Tempo track: 500000 µs per quarter (120 bpm), 4/4, A minor (no accidentals, minor), end of track.
    expect(bytes.slice(14, 14 + 8 + 25)).toEqual([0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 25, 0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0, 0xff, 0x58, 4, 4, 2, 24, 8, 0, 0xff, 0x59, 2, 0, 1, 0, 0xff, 0x2f, 0]);
    const lead = bytes.slice(47);
    expect(lead.slice(0, 8)).toEqual([0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 31]);
    // Name, program 80 (Lead 1, square) for chip-lead, then C4 on, off after 96 ticks, on again at once, off after 96 ticks, end.
    expect(lead.slice(8, 8 + 31)).toEqual([0, 0xff, 0x03, 4, 0x6c, 0x65, 0x61, 0x64, 0, 0xc0, 80, 0, 0x90, 60, 100, 96, 0x80, 60, 0, 0, 0x90, 60, 100, 96, 0x80, 60, 0, 0, 0xff, 0x2f, 0]);
    const drums = bytes.slice(47 + 8 + 31);
    expect(drums.slice(18, 21)).toEqual([0x99, 36, 100]);
  });
});
