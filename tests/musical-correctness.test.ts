// Regression tests for the music theory the analysis and the notation rely on: spelling in the key, Roman numerals,
// degrees, chord symbols, progressions, MIDI key signatures and overlapping notes, held notes in read_score.
import { describe, expect, it } from 'vitest';
import { applyOperations, createDocument, fullScope } from '../src/engine.js';
import { encodeMidi, keyFifths, parseMidi } from '../src/midi.js';
import { formatProgression, parseProgression } from '../src/notation.js';
import { swungTick } from '../src/dsp/render.js';
import { readScore } from '../src/score-text.js';
import { degreePitch, keySpelling, nameChord, noteName, parseChord, romanNumeral, tonicChord, voiceChord } from '../src/theory.js';
import type { MusicDocument, Operation, SongKey } from '../src/types.js';

const key = (tonic: string, scale: string): SongKey => ({ tonic, scale } as SongKey);
const weights = (...classes: number[]) => Array.from({ length: 12 }, (_, pc) => classes.includes(pc) ? 1 : 0);
/** The chord heard from pitch classes over a bass, spelt in the key, with its Roman numeral. */
const heard = (k: SongKey, classes: number[], bass: number) => {
  const name = nameChord(weights(...classes), bass, keySpelling(k.tonic, k.scale));
  return `${name} ${romanNumeral(name, k)}`;
};

describe('spelling in the key', () => {
  it('names borrowed chords, leading tones and modal tones with the letters of the key', () => {
    expect(heard(key('C', 'major'), [10, 2, 5], 46)).toBe('Bb bVII');
    expect(heard(key('C', 'major'), [8, 0, 3], 44)).toBe('Ab bVI');
    expect(heard(key('G', 'major'), [10, 2, 5], 46)).toBe('Bb bIII');
    expect(heard(key('D', 'minor'), [1, 4, 7], 49)).toBe('C#dim vii°');
    expect(heard(key('C', 'mixolydian'), [10, 2, 5], 46)).toBe('Bb VII');
    expect(heard(key('Gb', 'major'), [11, 3, 6], 47)).toBe('Cb IV');
    expect(heard(key('F#', 'major'), [5, 8, 11], 53)).toBe('E#dim vii°');
    expect(noteName(61, keySpelling('D', 'minor'))).toBe('C#4');
    expect(noteName(59, keySpelling('Gb', 'major'))).toBe('Cb4');
    expect(noteName(60, keySpelling('C#', 'harmonic-minor'))).toBe('B#3');
  });
  it('writes chromatic diminished chords as leading-tone chords and slash basses by their interval', () => {
    expect(heard(key('C', 'major'), [1, 4, 7, 10], 49)).toBe('C#dim7 vii°7/ii');
    expect(heard(key('C', 'major'), [6, 9, 0, 4], 54)).toBe('F#m7b5 viiø7/V');
    expect(nameChord(weights(4, 8, 11), 56, keySpelling('C', 'major'))).toBe('E/G#');
    expect(nameChord(weights(9, 0, 4, 7), 43, keySpelling('A', 'minor'))).toBe('Am7/G');
    expect(nameChord(weights(0, 4, 7, 6), 54, keySpelling('C', 'major'))).toBe('C/F#');
  });
  it('reports a lone note as a note, not as a major chord', () => {
    expect(heard(key('A', 'minor'), [9], 45)).toBe('(A) (1)');
  });
});

describe('chord symbols and Roman numerals', () => {
  it('reads every suffix it writes and keeps the spelling it was given', () => {
    expect(parseChord('C6/9')?.intervals).toEqual([0, 4, 7, 9, 14]);
    expect(parseChord('C6/9/E')?.name).toBe('C6/9/E');
    expect(parseChord('E/G#', key('F', 'major'))?.name).toBe('E/G#');
  });
  it('reads diminished vi and vii in minor as the raised sixth and leading tone', () => {
    const aMinor = key('A', 'minor');
    expect(['vii°', 'vii°7', 'viiø7', 'vi°', 'ii7b5', 'VII', 'VI'].map(symbol => parseChord(symbol, aMinor)?.name)).toEqual(['G#dim', 'G#dim7', 'G#m7b5', 'F#dim', 'Bm7b5', 'G', 'F']);
  });
  it('names inversions by their bass degree and chromatic dominants by the chord they lead to', () => {
    const cMajor = key('C', 'major'), aMinor = key('A', 'minor');
    const romans = (k: SongKey, names: string[]) => names.map(name => romanNumeral(name, k));
    expect(romans(cMajor, ['C/E', 'G/B', 'D7', 'D/F#', 'E', 'A7', 'C7', 'Bb', 'G7'])).toEqual(['I/3', 'V/7', 'V7/V', 'V/V/#4', 'V/vi', 'V7/ii', 'I7', 'bVII', 'V7']);
    expect(romans(aMinor, ['E7', 'G#dim7', 'B7', 'A7', 'D', 'Am/C'])).toEqual(['V7', 'vii°7', 'V7/v', 'V7/iv', 'IV', 'i/3']);
    for (const name of ['C/E', 'D7', 'D/F#', 'F#m7b5', 'Am7/G']) expect(parseChord(romanNumeral(name, cMajor), cMajor)?.name).toBe(name);
  });
  it('gives locrian a diminished tonic', () => {
    expect(tonicChord(key('B', 'locrian')).name).toBe('Bdim');
  });
  it('keeps the tone that names an extended chord in a four-voice voicing', () => {
    expect(voiceChord(parseChord('C13')!, null).map(pitch => pitch % 12).sort((a, b) => a - b)).toEqual([0, 4, 9, 10]);
    expect(voiceChord(parseChord('Cm11')!, null).map(pitch => pitch % 12).sort((a, b) => a - b)).toEqual([0, 3, 5, 10]);
  });
});

describe('degrees', () => {
  it('reads b and # against the major scale, as Roman numerals do', () => {
    const aMinor = key('A', 'minor'), am = parseChord('Am')!;
    const scale = (degree: number, accidental: number) => noteName(degreePitch(degree, accidental, 4, 'scale', aMinor, am), keySpelling('A', 'minor'));
    expect([scale(3, -1), scale(7, -1), scale(7, 1), scale(2, -1), scale(4, 1)]).toEqual(['C5', 'G5', 'G#5', 'Bb4', 'D#5']);
    expect(noteName(degreePitch(3, -1, 4, 'chord', aMinor, am))).toBe('C5');
    expect(noteName(degreePitch(7, -1, 3, 'chord', key('C', 'major'), parseChord('G')!))).toBe('F4');
  });
  it('counts pentatonic keys on their major or minor scale', () => {
    const pentatonic = key('A', 'minor-pentatonic'), am = parseChord('Am')!;
    expect([3, 5, 8].map(degree => noteName(degreePitch(degree, 0, 4, 'scale', pentatonic, am)))).toEqual(['C5', 'E5', 'A5']);
  });
});

describe('progressions', () => {
  it('writes back what it reads in odd meters', () => {
    for (const [text, meter] of [['C _ _ _ G _ _', [7, 8]], ['C _ _ G _', [5, 4]], ['C _ G', [3, 4]], ['Am _ _ _ _ _ F', [7, 4]]] as const) {
      const { slots } = parseProgression(text, [...meter], () => true);
      expect(formatProgression(slots, [...meter], 1)).toBe(text);
    }
  });
});

describe('MIDI', () => {
  it('writes key signatures from the spelt tonic', () => {
    expect([keyFifths('Gb', false), keyFifths('Eb', true), keyFifths('C#', false), keyFifths('A#', true), keyFifths('A', true), keyFifths('F', false)]).toEqual([-6, -6, 7, 7, 0, -1]);
  });
  it('lets an overlapping note of the same pitch end the one before it', () => {
    const doc = applyOperations(createDocument({ kind: 'music', bpm: 120, key: { tonic: 'C', scale: 'major' }, bars: 1, tracks: [{ id: 'keys', preset: 'e-piano' }] }), [
      { op: 'add_pattern', trackId: 'keys', id: 'A' }, { op: 'write_notes', trackId: 'keys', patternId: 'A', lines: ['C4:12 r:4', 'r:4 C4:4 r:8'] },
      { op: 'arrange', trackId: 'keys', sequence: 'A', from: 1 },
    ] as Operation[], fullScope(), {}).document as MusicDocument;
    const notes = parseMidi(encodeMidi(doc)).tracks.flatMap(track => track.notes).map(note => [note.start, note.length]);
    expect(notes).toEqual([[0, 96], [96, 192]]);
  });
});

describe('swing and metre', () => {
  it('swings sixteenths or eighths from the bar line and leaves triplets alone', () => {
    const sixteenths = { swing: 0.5, timeSignature: [4, 4] as [number, number] }, eighths = { ...sixteenths, swingUnit: 8 as const };
    expect([0, 24, 48, 72, 26, 32].map(tick => swungTick(sixteenths, tick))).toEqual([0, 36, 48, 84, 38, 32]);
    expect([0, 24, 48, 64, 144].map(tick => swungTick(eighths, tick))).toEqual([0, 24, 72, 64, 168]);
    expect([0, 72, 144].map(tick => swungTick({ swing: 0.5, timeSignature: [3, 16] }, tick))).toEqual([0, 72, 144]);
  });
  it('keeps chords at their place in the bar when the time signature changes', () => {
    const doc = applyOperations(createDocument({ kind: 'music', bpm: 120, key: { tonic: 'C', scale: 'major' }, bars: 2, tracks: [] }), [
      { op: 'set_chords', progression: 'C _ G _ | F' }, { op: 'song_settings', timeSignature: [6, 8], swingUnit: 8 },
    ] as Operation[], fullScope(), {}).document as MusicDocument;
    expect(doc.chords?.map(slot => [slot.bar, slot.beat, slot.symbol])).toEqual([[1, 1, 'C'], [1, 4, 'G'], [2, 1, 'F']]);
    expect(doc.swingUnit).toBe(8);
  });
});

describe('read_score', () => {
  it('shows a note held from before the excerpt', () => {
    const doc = applyOperations(createDocument({ kind: 'music', bpm: 120, key: { tonic: 'C', scale: 'major' }, bars: 3, tracks: [{ id: 'pad', preset: 'warm-pad' }] }), [
      { op: 'add_pattern', trackId: 'pad', id: 'A', bars: 3 }, { op: 'write_notes', trackId: 'pad', patternId: 'A', lines: ['[C4 E4 G4]:16 | _:16 | _:16'] },
      { op: 'arrange', trackId: 'pad', sequence: 'A _ _', from: 1 },
    ] as Operation[], fullScope(), {}).document as MusicDocument;
    expect(JSON.stringify(readScore(doc, { from: 2, to: 3 }))).toContain('C4');
  });
});
