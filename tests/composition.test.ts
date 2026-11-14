import { describe, expect, it } from 'vitest';
import { createSongRenderer, createSfxRenderer, renderAll } from '../src/dsp/render.js';
import { applyOperations, createDocument, fullScope, migrateDocument, validateDocument } from '../src/engine.js';
import { chordTimeline, flattenTrack, progressionOf, sequenceOf } from '../src/music.js';
import { euclid, formatDrums, formatLines, formatProgression, formatSequence, parseDrums, parseLines, parseProgression, parseSequence } from '../src/notation.js';
import { PATCH_PARAMS, defaultPatch, makePatch, normalizePatch, patchProblems } from '../src/patch.js';
import { degreePitch, followPitch, noteName, parseChord, romanNumeral, scaleStep, tonicChord, voiceChord } from '../src/theory.js';
import type { MusicDocument, Operation, SampleData, SongKey } from '../src/types.js';
import { testLayer, testSound } from './helpers.js';

const RATE = 44100;
const four: [number, number] = [4, 4];
const aMinor: SongKey = { tonic: 'A', scale: 'minor' };
const cMajor: SongKey = { tonic: 'C', scale: 'major' };
const names = (pitches: number[]) => pitches.map(pitch => noteName(pitch));
const song = (extra: Record<string, unknown> = {}) => createDocument({
  kind: 'music', bpm: 120, key: aMinor, bars: 4,
  tracks: [{ id: 'arp', preset: 'pluck' }, { id: 'bass', preset: 'sub-bass' }, { id: 'drums', kind: 'drums', kit: 'electro' }], ...extra,
}) as MusicDocument;
const apply = (doc: MusicDocument, operations: Operation[]) => applyOperations(doc, operations, fullScope()).document as MusicDocument;
const rms = (signal: Float32Array, from: number, to: number) => { let sum = 0; for (let i = from; i < to; i++) sum += signal[i] * signal[i]; return Math.sqrt(sum / Math.max(1, to - from)); };

describe('chord symbols and Roman numerals', () => {
  it('reads symbols with their functions and slash basses', () => {
    expect(parseChord('Am7')).toMatchObject({ root: 9, third: 3, fifth: 7, seventh: 10, name: 'Am7' });
    expect(parseChord('F#m7b5')).toMatchObject({ root: 6, third: 3, fifth: 6, seventh: 10, suffix: 'm7b5' });
    expect(parseChord('C/E')).toMatchObject({ root: 0, bass: 4, name: 'C/E' });
    expect(parseChord('Bbmaj9')).toMatchObject({ root: 10, seventh: 11, extensions: [14], name: 'Bbmaj9' });
    expect(parseChord('Gsus4')).toMatchObject({ third: 5 });
    expect(parseChord('Cdim7')).toMatchObject({ seventh: 9, sixth: null });
    expect(parseChord('C6')).toMatchObject({ sixth: 9, seventh: null });
    for (const bad of ['H', 'Cxyz', '', '.', 'N.C.']) expect(parseChord(bad), bad).toBeNull();
  });
  it('counts Roman numerals on the key scale, with case for quality and secondary dominants', () => {
    expect(['i', 'VI', 'III', 'VII', 'V7', 'iv'].map(symbol => parseChord(symbol, aMinor)!.name)).toEqual(['Am', 'F', 'C', 'G', 'E7', 'Dm']);
    expect(['I', 'V', 'vi', 'IV', 'ii7', 'IVmaj7', 'vii°', 'bVII', 'V/V'].map(symbol => parseChord(symbol, cMajor)!.name)).toEqual(['C', 'G', 'Am', 'F', 'Dm7', 'Fmaj7', 'Bdim', 'Bb', 'D']);
    expect(parseChord('VI')).toBeNull(); // no key: no Roman numerals
  });
  it('reads flats and sharps against the major scale unless the key already alters the step', () => {
    const dMixolydian: SongKey = { tonic: 'D', scale: 'mixolydian' };
    expect(['I', 'bVII', 'VII', 'IV'].map(symbol => parseChord(symbol, dMixolydian)!.name)).toEqual(['D', 'C', 'C', 'G']);
    expect(parseChord('bVII', { tonic: 'D', scale: 'major' })!.name).toBe('C');
    expect(['bVI', 'bIII', '#vii°', 'bII'].map(symbol => parseChord(symbol, aMinor)!.name)).toEqual(['F', 'C', 'G#dim', 'Bb']);
    expect(parseChord('#IV', { tonic: 'C', scale: 'lydian' })!.name).toBe('F#');
    // Naming and reading agree: every chord comes back to its own root.
    for (const key of [aMinor, cMajor, dMixolydian, { tonic: 'E', scale: 'phrygian' }, { tonic: 'D', scale: 'dorian' }]) {
      for (let root = 0; root < 12; root++) {
        const name = `${['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'][root]}m`;
        const roman = romanNumeral(name, key);
        expect(parseChord(roman, key)?.root, `${name} in ${key.tonic} ${key.scale} as ${roman}`).toBe(root);
      }
    }
  });
  it('names heard chords as Roman numerals', () => {
    expect(['Am', 'F', 'C', 'G', 'E7', 'Bdim', 'Bb'].map(name => romanNumeral(name, aMinor))).toEqual(['i', 'VI', 'III', 'VII', 'V7', 'ii°', 'bII']);
    expect(romanNumeral('Dm7 G7', cMajor)).toBe('ii7');
    expect(romanNumeral('-', cMajor)).toBe('-');
    expect(romanNumeral('?', cMajor)).toBe('?');
  });
  it('voices chords in range and leads voices smoothly', () => {
    const first = voiceChord(parseChord('C')!, null, { low: 48, high: 72, voices: 3 });
    expect(first.every(note => note >= 48 && note <= 72)).toBe(true);
    expect(new Set(first.map(note => note % 12))).toEqual(new Set([0, 4, 7]));
    const next = voiceChord(parseChord('F')!, first, { low: 48, high: 72, voices: 3 });
    // C E G to F A C keeps the common tone and moves the others by a step or two.
    const movement = next.reduce((sum, note, index) => sum + Math.abs(note - first[index]), 0);
    expect(movement).toBeLessThanOrEqual(4);
    expect(voiceChord(parseChord('C/E')!, null, { low: 48, high: 72 })[0] % 12).toBe(4);
  });
  it('resolves degrees against a chord or the key', () => {
    const am = parseChord('Am')!;
    expect(names([1, 3, 5, 8, -5].map(degree => degreePitch(degree, 0, 3, 'chord', aMinor, am)))).toEqual(['A3', 'C4', 'E4', 'A4', 'E3']);
    expect(names([1, 2, 3, 7].map(degree => degreePitch(degree, 0, 4, 'scale', cMajor, tonicChord(cMajor))))).toEqual(['C4', 'D4', 'E4', 'B4']);
    expect(noteName(degreePitch(7, 0, 3, 'chord', aMinor, am))).toBe('G4'); // the diatonic seventh of A in A minor
    expect(noteName(degreePitch(3, -1, 4, 'scale', cMajor, tonicChord(cMajor)))).toBe('D#4');
  });
  it('moves pitches by scale steps', () => {
    expect(names([60, 64, 71].map(pitch => scaleStep(pitch, 1, cMajor)))).toEqual(['D4', 'F4', 'C5']);
    expect(noteName(scaleStep(60, -1, cMajor))).toBe('B3');
    expect(noteName(scaleStep(61, 1, cMajor))).toBe('D#4'); // out of key: keeps its offset to the scale note below
  });
  it('maps a figure onto other chords: chord tones, scale steps or in parallel', () => {
    const am = parseChord('Am')!, f = parseChord('F')!, g = parseChord('G')!, e7 = parseChord('E7')!;
    const figure = [57, 60, 64, 69]; // A3 C4 E4 A4
    expect(names(figure.map(pitch => followPitch(pitch, am, f, 'chord', aMinor)))).toEqual(['F3', 'A3', 'C4', 'F4']);
    expect(names(figure.map(pitch => followPitch(pitch, am, g, 'chord', aMinor)))).toEqual(['G3', 'B3', 'D4', 'G4']);
    expect(names(figure.map(pitch => followPitch(pitch, am, e7, 'chord', aMinor)))).toEqual(['E3', 'G#3', 'B3', 'E4']);
    // A passing B between A and C stays a scale step above the root.
    expect(noteName(followPitch(59, am, f, 'chord', aMinor))).toBe('G3');
    expect(names(figure.map(pitch => followPitch(pitch, am, g, 'root', aMinor)))).toEqual(['G3', 'A#3', 'D4', 'G4']);
    expect(names(figure.map(pitch => followPitch(pitch, am, g, 'scale', aMinor)))).toEqual(['G3', 'B3', 'D4', 'G4']);
  });
  it('keeps a seventh the reference takes from its scale the seventh of every chord', () => {
    const fMajor: SongKey = { tonic: 'F', scale: 'major' };
    const f = parseChord('F', fMajor)!;
    const figure = [65, 72, 76]; // F4 C5 E5: the E is the major seventh F major adds to a plain F
    // Under a minor iv the seventh is the chord's own minor seventh (Ab), not the key's A.
    expect(names(figure.map(pitch => followPitch(pitch, f, parseChord('Bbm7', fMajor)!, 'chord', fMajor)))).toEqual(['A#4', 'F5', 'G#5']);
    expect(names(figure.map(pitch => followPitch(pitch, f, parseChord('Bbm', fMajor)!, 'chord', fMajor)))).toEqual(['A#4', 'F5', 'G#5']);
    expect(names(figure.map(pitch => followPitch(pitch, f, parseChord('Bb', fMajor)!, 'chord', fMajor)))).toEqual(['A#4', 'F5', 'A5']);
    expect(names(figure.map(pitch => followPitch(pitch, f, parseChord('C', fMajor)!, 'chord', fMajor)))).toEqual(['C4', 'G4', 'A#4']);
    // Written as chord tones: a borrowed chord takes its sevenths from the scale it comes from.
    expect(noteName(degreePitch(7, 0, 4, 'chord', fMajor, parseChord('Bbm', fMajor)!))).toBe('G#5');
    expect(noteName(degreePitch(7, 0, 3, 'chord', aMinor, parseChord('E', aMinor)!))).toBe('D4');
    expect(noteName(degreePitch(7, 0, 4, 'chord', fMajor, parseChord('Db', fMajor)!))).toBe('C5');
  });
});

describe('notation macros and articulation', () => {
  const lines = (text: string | string[], options: Partial<Parameters<typeof parseLines>[1]> = {}) => parseLines([text].flat(), { timeSignature: four, ...options });
  it('repeats events and groups, alternates per repetition and splits tuplets', () => {
    expect(lines('C4:4!4').notes.map(note => note.start)).toEqual([0, 96, 192, 288]);
    expect(names(lines('(A4:2 <C5 D5>:2)!4').notes.map(note => note.pitch))).toEqual(['A4', 'C5', 'A4', 'D5', 'A4', 'C5', 'A4', 'D5']);
    const triplet = lines('(C5 D5 E5):4 r:12').notes;
    expect(triplet.map(note => [note.start, note.length])).toEqual([[0, 32], [32, 32], [64, 32]]);
    expect(lines('(C5:2 D5):3 r:13').notes.map(note => note.length)).toEqual([48, 24]);
    expect(() => lines('(C5 D5 E5 F5 G5):4 r:12')).toThrow(/NOTATION_TUPLET/);
    expect(() => lines('C4:4!4 D4:1')).toThrow(/has 17 steps, expected 16/);
  });
  it('reads glides, staccato, vibrato, bends and retriggers and writes them back', () => {
    const parsed = lines("C4:4 ~E4:4v0.4 G4:4' C5:4^-2*3");
    expect(parsed.notes).toEqual([
      { start: 0, length: 96, pitch: 60, velocity: 100 },
      { start: 96, length: 96, pitch: 64, velocity: 100, glide: true, vib: 0.4 },
      { start: 192, length: 48, pitch: 67, velocity: 100 },
      { start: 288, length: 96, pitch: 72, velocity: 100, bend: -2, ret: 3 },
    ]);
    expect(formatLines(parsed.notes, { bars: 1, timeSignature: four }).lines).toEqual(['C4:4 ~E4:4v0.4 G4:2 r:2 C5:4^-2*3']);
    expect(() => lines("r:4' C4:12")).toThrow(/rest or hold/);
    expect(() => lines('C4:16*1')).toThrow(/retriggers a note 2 to 16 times/);
  });
  it('drops chance events the same way every time', () => {
    const first = lines('C4:1?0.5!16', { seed: 7 }).notes.map(note => note.start);
    expect(first.length).toBeGreaterThan(2);
    expect(first.length).toBeLessThan(14);
    expect(lines('C4:1?0.5!16', { seed: 7 }).notes.map(note => note.start)).toEqual(first);
    expect(lines('C4:1?0.5!16', { seed: 8 }).notes.map(note => note.start)).not.toEqual(first);
  });
  it('reads degrees and chord symbols when given resolvers', () => {
    const am = parseChord('Am')!;
    const parsed = lines('1:4 3:4 5:4 8:4', { degree: (degree, accidental) => degreePitch(degree, accidental, 3, 'chord', aMinor, am) });
    expect(names(parsed.notes.map(note => note.pitch))).toEqual(['A3', 'C4', 'E4', 'A4']);
    expect(() => lines('1:16')).toThrow(/"1" is not a note/);
    // With degrees on, b3 is a flat third, not the note B3; capital note names still work.
    const c = parseChord('C')!;
    const flats = lines('1:4 b3:4 b7:4 B3:4', { degree: (degree, accidental) => degreePitch(degree, accidental, 4, 'chord', cMajor, c) });
    expect(names(flats.notes.map(note => note.pitch))).toEqual(['C4', 'D#4', 'A#4', 'B3']);
    const voiced = lines('{Am}:8 {F}:8', { chord: (symbol, previous) => { const chord = parseChord(symbol, aMinor); return chord ? voiceChord(chord, previous, { voices: 3 }) : null; } });
    expect(voiced.notes).toHaveLength(6);
    expect(() => lines('{Xyz}:16', { chord: symbol => (parseChord(symbol) ? [60] : null) })).toThrow(/NOTATION_CHORD/);
  });
  it('expands Euclidean drum rhythms, groups, flams, rolls and chances', () => {
    expect(euclid(3, 8).map(hit => (hit ? 'x' : '.')).join('')).toBe('x..x..x.');
    expect(euclid(5, 8).map(hit => (hit ? 'x' : '.')).join('')).toBe('x.xx.xx.');
    expect(euclid(3, 8, 1).map(hit => (hit ? 'x' : '.')).join('')).toBe('..x..x.x');
    const parsed = parseDrums({ kick: 'x(3,8)x(3,8)', snare: '[----x---]!2', hat: 'f-r-x-x-x-x-x-x-' }, { timeSignature: four });
    expect(parsed.bars).toBe(1);
    expect(parsed.hits.filter(hit => hit.lane === 'kick').map(hit => hit.step)).toEqual([0, 3, 6, 8, 11, 14]);
    expect(parsed.hits.filter(hit => hit.lane === 'snare').map(hit => hit.step)).toEqual([4, 12]);
    expect(parsed.hits.find(hit => hit.lane === 'hat' && hit.step === 0)).toMatchObject({ flam: true });
    expect(parsed.hits.find(hit => hit.lane === 'hat' && hit.step === 2)).toMatchObject({ ret: 2 });
    const chance = parseDrums({ hat: 'x?x?x?x?x?x?x?x?x?x?x?x?x?x?x?x?' }, { timeSignature: four, seed: 3 });
    expect(chance.hits.length).toBeGreaterThan(2);
    expect(chance.hits.length).toBeLessThan(14);
    const written = formatDrums([{ start: 0, length: 24, pitch: 42, velocity: 100, flam: true }, { start: 48, length: 24, pitch: 42, velocity: 100, ret: 2 }], new Map([[42, 'hat']]), { bars: 1, timeSignature: four });
    expect(written.lanes.hat).toBe('f-r-------------');
    expect(() => parseDrums({ kick: 'x(9,8)' }, { timeSignature: four })).toThrow(/at most as many hits as steps/);
  });
  it('transposes clips in sequences', () => {
    const bars = new Map([['A', 1], ['B', 2], ['A-2', 1]]);
    expect(parseSequence('A A+5 A(-3) B _', bars).clips).toEqual([{ bar: 1, patternId: 'A' }, { bar: 2, patternId: 'A', transpose: 5 }, { bar: 3, patternId: 'A', transpose: -3 }, { bar: 4, patternId: 'B' }]);
    expect(parseSequence('A-2', bars).clips).toEqual([{ bar: 1, patternId: 'A-2' }]); // an existing pattern of that name wins
    expect(formatSequence([{ bar: 1, patternId: 'A', transpose: 5 }, { bar: 2, patternId: 'A', transpose: -2 }], bars, 2)).toBe('A+5 A(-2)');
  });
  it('reads and writes chord progressions', () => {
    const isChord = (symbol: string) => parseChord(symbol, aMinor) !== null;
    const parsed = parseProgression('i | VI | III VII | V7 _ _ .', four, isChord);
    expect(parsed.bars).toBe(4);
    expect(parsed.slots).toEqual([
      { bar: 1, beat: 1, symbol: 'i' }, { bar: 2, beat: 1, symbol: 'VI' }, { bar: 3, beat: 1, symbol: 'III' }, { bar: 3, beat: 3, symbol: 'VII' },
      { bar: 4, beat: 1, symbol: 'V7' }, { bar: 4, beat: 4, symbol: '.' },
    ]);
    expect(formatProgression(parsed.slots, four, 5)).toBe('i | VI | III VII | V7 _ _ . | _');
    expect(parseProgression('Am | %', four, isChord).slots).toHaveLength(2);
    expect(() => parseProgression('Am | Xq', four, isChord)).toThrow(/bar 2: "Xq" is not a chord symbol/);
  });
});

describe('songs that follow a chord track', () => {
  const withArp = () => apply(song(), [
    { op: 'set_chords', progression: 'Am | F | C | G' },
    { op: 'add_pattern', trackId: 'arp', id: 'A', follow: 'chord' },
    { op: 'write_notes', trackId: 'arp', patternId: 'A', lines: ['A3:4 C4:4 E4:4 A4:4'] },
    { op: 'arrange', trackId: 'arp', sequence: 'A A A A' },
  ]);
  it('plays one pattern along with every chord', () => {
    const doc = withArp();
    expect(progressionOf(doc)).toBe('Am | F | C | G');
    const bars = [1, 2, 3, 4].map(bar => names(flattenTrack(doc, doc.tracks[0]).filter(note => note.bar === bar).map(note => note.pitch)));
    expect(bars).toEqual([['A3', 'C4', 'E4', 'A4'], ['F3', 'A3', 'C4', 'F4'], ['C4', 'E4', 'G4', 'C5'], ['G3', 'B3', 'D4', 'G4']]);
    // Changing one chord changes only the bar it covers.
    const changed = applyOperations(doc, [{ op: 'set_chords', progression: 'Dm', from: 2 }], { allowSongSettings: true, bars: { from: 2, to: 2 } });
    expect(changed.diff.content).toEqual([{ id: 'arp', bars: '2', notesAdded: 4, notesRemoved: 4 }]);
    expect(changed.diff.settings).toEqual(['chords']);
  });
  it('writes chord tones as numbers and makes the pattern follow', () => {
    const doc = apply(song(), [
      { op: 'set_chords', progression: 'i | VI | III | VII' },
      { op: 'add_pattern', trackId: 'bass', id: 'R' },
      { op: 'write_notes', trackId: 'bass', patternId: 'R', relativeTo: 'chord', octave: 2, lines: ['1:4 5:4 8:4 5:4'] },
      { op: 'arrange', trackId: 'bass', sequence: 'R R R R' },
    ]);
    expect(doc.tracks[1].patterns[0].follow).toBe('chord');
    expect(names(flattenTrack(doc, doc.tracks[1]).filter(note => note.bar === 2).map(note => note.pitch))).toEqual(['F2', 'C3', 'F3', 'C3']);
  });
  it('transposes single clips and rejects that on drums', () => {
    const doc = apply(song(), [
      { op: 'add_pattern', trackId: 'arp', id: 'M' },
      { op: 'write_notes', trackId: 'arp', patternId: 'M', lines: ['A4:16'] },
      { op: 'arrange', trackId: 'arp', sequence: 'M M+2 M-2 .' },
    ]);
    expect(names(flattenTrack(doc, doc.tracks[0]).map(note => note.pitch))).toEqual(['A4', 'B4', 'G4']);
    expect(sequenceOf(doc, doc.tracks[0])).toBe('M M+2 M-2 .');
    expect(() => apply(doc, [{ op: 'add_pattern', trackId: 'drums', id: 'D' }, { op: 'arrange', trackId: 'drums', sequence: 'D+2' }])).toThrow(/drum track/);
  });
  it('voices chord symbols, refuses them in following patterns, and checks the chord track', () => {
    const doc = apply(song(), [
      { op: 'add_pattern', trackId: 'arp', id: 'P', bars: 2 },
      { op: 'write_notes', trackId: 'arp', patternId: 'P', voicing: { low: 'C3', high: 'C5', voices: 3 }, lines: ['{Am}:16 | {F}:16'] },
    ]);
    expect(doc.tracks[0].patterns[0].notes).toHaveLength(6);
    expect(() => apply(withArp(), [{ op: 'write_notes', trackId: 'arp', patternId: 'A', lines: ['{Am}:16'] }])).toThrow(/FOLLOW_CONFLICT/);
    expect(() => apply(song(), [{ op: 'set_chords', progression: 'Am | F | C | G | Am' }])).toThrow(/CHORDS_OUTSIDE/);
    const broken = structuredClone(song());
    broken.chords = [{ bar: 1, beat: 1, symbol: 'Hm' }];
    expect(validateDocument(broken).issues.map(issue => issue.code)).toContain('INVALID_CHORDS');
    expect(chordTimeline(withArp()).map(span => span.chord?.name)).toEqual(['Am', 'F', 'C', 'G']);
  });
  it('keeps a plan with sections and roles', () => {
    const doc = apply(song(), [{ op: 'set_plan', sections: [{ name: 'A', from: 1, to: 2, energy: 2 }, { name: 'B', from: 3, to: 4, energy: 4 }], roles: [{ trackId: 'arp', role: 'arp', low: 'C3', high: 'C5' }], chords: 'Am | F | C | G' }]);
    expect(doc.plan?.sections.map(section => section.name)).toEqual(['A', 'B']);
    expect(doc.chords).toHaveLength(4);
    expect(() => apply(song(), [{ op: 'set_plan', roles: [{ trackId: 'nope', role: 'bass' }] }])).toThrow(/UNKNOWN_TRACK/);
    expect(() => apply(song(), [{ op: 'set_plan', sections: [{ name: 'X', from: 3, to: 9 }] }])).toThrow(/INVALID_PLAN/);
  });
});

describe('note transformations', () => {
  const base = () => apply(song(), [{ op: 'add_pattern', trackId: 'arp', id: 'A' }, { op: 'write_notes', trackId: 'arp', patternId: 'A', lines: ['A4:4 B4:4 C5:4 E5:4'] }]);
  const transform = (extra: Partial<Extract<Operation, { op: 'transform_notes' }>>) => apply(base(), [{ op: 'transform_notes', trackId: 'arp', patternId: 'A', ...extra }]).tracks[0].patterns[0].notes;
  it('moves by scale steps, inverts, rotates and reverses', () => {
    expect(names(transform({ scaleSteps: 2 }).map(note => note.pitch))).toEqual(['C5', 'D5', 'E5', 'G5']);
    expect(names(transform({ invert: 'A4' }).sort((a, b) => a.start - b.start).map(note => note.pitch))).toEqual(['A4', 'G4', 'F4', 'D4']);
    expect(names(transform({ rotate: 1 }).map(note => note.pitch))).toEqual(['B4', 'C5', 'E5', 'A4']);
    expect(transform({ reverse: true }).map(note => [note.start, noteName(note.pitch)])).toEqual([[0, 'E5'], [96, 'C5'], [192, 'B4'], [288, 'A4']]);
  });
  it('shapes gates, strums, echoes, arpeggiates and humanizes', () => {
    expect(transform({ legato: 0.5 }).map(note => note.length)).toEqual([48, 48, 48, 48]);
    const chord = apply(song(), [{ op: 'add_pattern', trackId: 'arp', id: 'C' }, { op: 'write_notes', trackId: 'arp', patternId: 'C', lines: ['[A3 C4 E4]:16'] }]);
    const strummed = apply(chord, [{ op: 'transform_notes', trackId: 'arp', patternId: 'C', strum: 12 }]).tracks[0].patterns[0].notes;
    expect(strummed.map(note => note.start)).toEqual([0, 12, 24]);
    const arpeggio = apply(chord, [{ op: 'transform_notes', trackId: 'arp', patternId: 'C', arpeggiate: { rate: 48, style: 'updown' } }]).tracks[0].patterns[0].notes;
    expect(names(arpeggio.map(note => note.pitch))).toEqual(['A3', 'C4', 'E4', 'C4', 'A3', 'C4', 'E4', 'C4']);
    const echoed = transform({ echo: { count: 2, delay: 24, decay: 0.5 } });
    expect(echoed).toHaveLength(12);
    expect(echoed.find(note => note.start === 24)!.velocity).toBe(50);
    const human = transform({ humanize: { timing: 6, velocity: 10, seed: 1 } });
    expect(human.some(note => note.velocity !== 100)).toBe(true);
    expect(transform({ humanize: { timing: 6, velocity: 10, seed: 1 } })).toEqual(human);
  });
});

describe('automation and inserts', () => {
  const loud = () => apply(song(), [
    { op: 'add_pattern', trackId: 'arp', id: 'A' },
    { op: 'write_notes', trackId: 'arp', patternId: 'A', lines: ['[A3 C4 E4]:16'] },
    { op: 'arrange', trackId: 'arp', sequence: 'A A A A' },
  ]);
  const barFrames = 2 * RATE;
  it('fades a track with volume automation and checks points', () => {
    const doc = apply(loud(), [{ op: 'set_automation', trackId: 'arp', param: 'volume', points: '1:0 3:0 4:-30' }]);
    expect(doc.tracks[0].automation).toEqual([{ param: 'volume', points: [{ bar: 1, value: 0 }, { bar: 3, value: 0 }, { bar: 4, value: -30 }], curve: 'linear' }]);
    const { left } = renderAll(createSongRenderer(doc, RATE));
    const early = rms(left, barFrames * 0.5, barFrames * 1.5), late = rms(left, barFrames * 3.2, barFrames * 3.9);
    expect(20 * Math.log10(late / early)).toBeLessThan(-20);
    expect(() => apply(loud(), [{ op: 'set_automation', trackId: 'arp', param: 'pan', points: '1:2' }])).toThrow(/pan takes values from -1 to 1/);
    expect(() => apply(loud(), [{ op: 'set_automation', trackId: 'arp', param: 'volume', points: 'nonsense' }])).toThrow(/is not a point/);
    expect(apply(doc, [{ op: 'set_automation', trackId: 'arp', param: 'volume', clear: true }]).tracks[0].automation).toBeUndefined();
    // clear with points is ambiguous: rejected instead of silently dropping the points.
    expect(() => apply(doc, [{ op: 'set_automation', trackId: 'arp', param: 'volume', clear: true, points: '1:-6' }])).toThrow(/points or clear: true, not both/);
  });
  it('ducks a track under another and applies EQ and compression', () => {
    const doc = apply(loud(), [
      { op: 'add_pattern', trackId: 'drums', id: 'K' },
      { op: 'write_drums', trackId: 'drums', patternId: 'K', lanes: { kick: 'x---x---x---x---' } },
      { op: 'arrange', trackId: 'drums', sequence: 'K K K K' },
    ]);
    const plain = renderAll(createSongRenderer(doc, RATE, { only: ['arp', 'drums'] })).left;
    const ducked = renderAll(createSongRenderer(apply(doc, [{ op: 'set_inserts', trackId: 'arp', duck: { source: 'drums', amount: 18, release: 0.1 } }]), RATE, { only: ['arp', 'drums'] })).left;
    expect(rms(ducked, barFrames, barFrames * 2)).toBeLessThan(rms(plain, barFrames, barFrames * 2));
    const dark = renderAll(createSongRenderer(apply(loud(), [{ op: 'set_inserts', trackId: 'arp', eq: { highGain: -24, highFreq: 1000 } }]), RATE)).left;
    expect(rms(dark, barFrames, barFrames * 2)).toBeLessThan(rms(renderAll(createSongRenderer(loud(), RATE)).left, barFrames, barFrames * 2));
    const squeezed = apply(loud(), [{ op: 'set_inserts', trackId: 'arp', comp: { threshold: -40, ratio: 10 } }]);
    expect(squeezed.tracks[0].inserts?.comp).toMatchObject({ threshold: -40, ratio: 10, attack: 0.01 });
    expect(() => apply(loud(), [{ op: 'set_inserts', trackId: 'arp', duck: { source: 'arp' } }])).toThrow(/INVALID_INSERTS/);
    expect(apply(squeezed, [{ op: 'set_inserts', trackId: 'arp', comp: null }]).tracks[0].inserts).toBeUndefined();
  });
});

describe('synth additions', () => {
  const renderLayer = (patch: Parameters<typeof makePatch>[0], length = 0.4, samples?: Map<string, SampleData>) => {
    const doc = testSound([testLayer(patch, { length })]);
    return renderAll(createSfxRenderer(doc, RATE, { samples })).left;
  };
  it('migrates patches saved before the new parameters', () => {
    const old = defaultPatch() as unknown as Record<string, Record<string, unknown>>;
    delete old.glide; delete old.seq; delete old.pitchEnv.target; delete old.osc1.table;
    expect(patchProblems(old)).not.toEqual([]);
    expect(patchProblems(normalizePatch(old))).toEqual([]);
    const doc = testSound();
    (doc.layers[0] as { patch: unknown }).patch = old;
    expect(patchProblems(migrateDocument(doc).layers[0].patch)).toEqual([]);
    expect(migrateDocument(testSound())).toEqual(testSound());
    expect(PATCH_PARAMS.filter(spec => spec.kind === 'steps').map(spec => spec.path)).toEqual(['osc1.table', 'osc2.table', 'arp.steps', 'seq.volume', 'seq.pitch', 'seq.duty']);
  });
  it('plays wavetables, macros, phasers and pitch envelopes with targets', () => {
    const table = renderLayer({ osc1: { wave: 'table', level: 1, table: [1, 1, -1, -1, 0.5, -0.5] } });
    expect(rms(table, 0, table.length)).toBeGreaterThan(0.1);
    const stepped = renderLayer({ seq: { volume: [1, 0], rate: 10, loop: 0 } });
    expect(rms(stepped, Math.round(0.12 * RATE), Math.round(0.18 * RATE))).toBeLessThan(rms(stepped, Math.round(0.02 * RATE), Math.round(0.08 * RATE)) * 0.2);
    const phased = renderLayer({ osc1: { wave: 'saw', level: 1 }, fx: { phaser: 1, phaserRate: 2 } });
    expect(phased.every(Number.isFinite)).toBe(true);
    const sweep = renderLayer({ pitchEnv: { amount: 0, target: 12, time: 0.2, curve: 1 } });
    expect(sweep.every(Number.isFinite)).toBe(true);
  });
  it('plays project samples at the note pitch', () => {
    const data = new Float32Array(RATE);
    for (let i = 0; i < data.length; i++) data[i] = Math.sin(2 * Math.PI * 440 * i / RATE);
    const samples = new Map<string, SampleData>([['s1', { data, sampleRate: RATE, root: 69, loopStart: 0, loopEnd: 0 }]]);
    const played = renderLayer({ osc1: { wave: 'sample', level: 1, sample: 's1' } }, 0.4, samples);
    expect(rms(played, 1000, 10000)).toBeGreaterThan(0.2);
    const missing = renderLayer({ osc1: { wave: 'sample', level: 1, sample: 'gone' } }, 0.4);
    expect(rms(missing, 0, missing.length)).toBe(0);
  });
  it('slides glides and retriggers notes in songs', () => {
    const doc = apply(song(), [
      { op: 'set_instrument', trackId: 'arp', preset: 'saw-lead' },
      { op: 'update_track', trackId: 'arp', polyphony: 1 },
      { op: 'patch_params', trackId: 'arp', params: { glide: 0.2 } },
      { op: 'add_pattern', trackId: 'arp', id: 'G' },
      { op: 'write_notes', trackId: 'arp', patternId: 'G', lines: ['A3:8 ~A4:8'] },
      { op: 'arrange', trackId: 'arp', sequence: 'G . . .' },
      { op: 'add_pattern', trackId: 'drums', id: 'R' },
      { op: 'write_drums', trackId: 'drums', patternId: 'R', lanes: { snare: 'r---------------' } },
      { op: 'arrange', trackId: 'drums', sequence: '. R . .' },
    ]);
    expect(doc.tracks[0].patterns[0].notes[1]).toMatchObject({ glide: true });
    const { left } = renderAll(createSongRenderer(doc, RATE));
    expect(left.every(Number.isFinite)).toBe(true);
    // The roll is two hits within one sixteenth: the second starts 62.5 ms after the first.
    const start = 2 * RATE * 1;
    const envelope = (from: number) => rms(left, start + from, start + from + 200);
    expect(envelope(Math.round(0.0625 * RATE) + 50)).toBeGreaterThan(envelope(Math.round(0.0625 * RATE) - 300) * 0.8);
  });
});
