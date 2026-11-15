import { describe, expect, it } from 'vitest';
import { formatDrums, formatLines, formatSequence, gridOf, parseDrums, parseLines, parseSequence } from '../src/notation.js';
import { SCALES, nameChord, noteName, parseNote, pitchClass, scalePitchClasses, usesFlats } from '../src/theory.js';
import type { Note } from '../src/types.js';

const four: [number, number] = [4, 4];
const lines = (text: string | string[], grid?: number, timeSignature = four) => parseLines([text].flat(), { grid, timeSignature });
const weights = (...pitches: number[]) => { const w = new Float64Array(12); for (const pitch of pitches) w[pitch % 12] += 1; return w; };

describe('theory', () => {
  it('names and parses notes', () => {
    expect(parseNote('C4')).toBe(60); expect(parseNote('A4')).toBe(69); expect(parseNote('F#3')).toBe(54); expect(parseNote('Bb5')).toBe(82);
    expect(parseNote('c-1')).toBe(0); expect(parseNote('G9')).toBe(127);
    for (const bad of ['H4', 'C', '4', 'C##4', 'A9', 'C10']) expect(parseNote(bad), bad).toBeNull();
    expect(noteName(60)).toBe('C4'); expect(noteName(61)).toBe('C#4'); expect(noteName(61, true)).toBe('Db4'); expect(noteName(0)).toBe('C-1');
    for (let midi = 0; midi <= 127; midi++) { expect(parseNote(noteName(midi))).toBe(midi); expect(parseNote(noteName(midi, true))).toBe(midi); }
    expect(pitchClass('Bb')).toBe(10); expect(pitchClass('Cb')).toBe(11); expect(pitchClass('X')).toBeNull();
  });
  it('knows scales and which keys read better with flats', () => {
    expect([...scalePitchClasses('A', 'minor')!].sort((a, b) => a - b)).toEqual([0, 2, 4, 5, 7, 9, 11]);
    expect([...scalePitchClasses('C', 'major')!].sort((a, b) => a - b)).toEqual([0, 2, 4, 5, 7, 9, 11]);
    expect(scalePitchClasses('C', 'nope')).toBeNull();
    expect(Object.keys(SCALES)).toContain('dorian');
    expect(usesFlats('F', 'major')).toBe(true); expect(usesFlats('D', 'minor')).toBe(true); expect(usesFlats('G', 'major')).toBe(false); expect(usesFlats('Eb', 'major')).toBe(true);
  });
  it('names chords from what sounds, rooted on the bass', () => {
    expect(nameChord(weights(60, 64, 67), 48)).toBe('C');
    expect(nameChord(weights(57, 60, 64), 45)).toBe('Am');
    expect(nameChord(weights(60, 64, 67), 52)).toBe('C/E');
    expect(nameChord(weights(55, 59, 62, 65), 43)).toBe('G7');
    expect(nameChord(weights(60, 64, 67, 71), 48)).toBe('Cmaj7');
    expect(nameChord(weights(62, 65, 69, 72), 50)).toBe('Dm7');
    expect(nameChord(weights(60, 67), 48)).toBe('C5');
    expect(nameChord(weights(59, 62, 65), 59)).toBe('Bdim');
    expect(nameChord(weights(58, 62, 65), 46, true)).toBe('Bb');
    expect(nameChord(weights(60), 60)).toBe('(C)'); // a lone note is no chord
    expect(nameChord(new Float64Array(12), null)).toBe('-');
    // A short passing tone does not rename the chord.
    const passing = weights(60, 64, 67); passing[0] = 10; passing[4] = 10; passing[7] = 10; passing[2] = 0.5;
    expect(nameChord(passing, 48)).toBe('C');
  });
  it('names ninth, thirteenth and altered chords, and seventh chords without their fifth', () => {
    expect(nameChord(weights(60, 64, 70), 48)).toBe('C7');                  // shell voicing C E Bb
    expect(nameChord(weights(62, 65, 72), 50)).toBe('Dm7');                 // D F C
    expect(nameChord(weights(65, 69, 72, 76, 79), 53)).toBe('Fmaj9');
    expect(nameChord(weights(55, 58, 62, 65, 69), 43)).toBe('Gm9');
    expect(nameChord(weights(60, 64, 67, 70, 74), 48)).toBe('C9');
    expect(nameChord(weights(60, 64, 70, 73), 48)).toBe('C7b9');            // read as Bbdim before
    expect(nameChord(weights(60, 64, 70, 69), 48)).toBe('C13');             // C E Bb A
    expect(nameChord(weights(60, 65, 67, 70, 74), 48)).toBe('C9sus4');      // read as Bbadd9/C before
    expect(nameChord(weights(60, 65, 67, 70), 48)).toBe('C7sus4');
    // Without its fifth a seventh chord needs its root in the bass: G D E over G stays a G, not Em7/G.
    expect(nameChord(weights(55, 62, 64), 43)).toBe('G5');
    expect(nameChord(weights(60, 67, 69), 48)).toBe('C5');
    expect(nameChord(weights(64, 67, 74), 52)).toBe('Em7');                // the same notes over E are an Em7 shell
  });
});

describe('melodic lines', () => {
  it('reads notes, rests, chords, holds and velocities', () => {
    const parsed = lines('C4:4 E4:4@80 [G4 B4]:4 r:4 | A4:8 _:8');
    expect(parsed.bars).toBe(2);
    expect(parsed.notes).toEqual([
      { start: 0, length: 96, pitch: 60, velocity: 100 },
      { start: 96, length: 96, pitch: 64, velocity: 80 },
      { start: 192, length: 96, pitch: 67, velocity: 100 },
      { start: 192, length: 96, pitch: 71, velocity: 100 },
      { start: 384, length: 384, pitch: 69, velocity: 100 },
    ]);
  });
  it('holds notes and chords across bar lines', () => {
    const parsed = lines('[C3 E3 G3]:16 | _:16 | _:8 r:8');
    expect(parsed.notes.map(note => note.length)).toEqual([960, 960, 960]);
    expect(parsed.bars).toBe(3);
  });
  it('merges voices and keeps one note where two lines play the same pitch at once', () => {
    const parsed = lines(['C4:8 E4:8', 'C4:16', 'G2:16']);
    expect(parsed.notes).toEqual([
      { start: 0, length: 384, pitch: 43, velocity: 100 },
      { start: 0, length: 384, pitch: 60, velocity: 100 },
      { start: 192, length: 192, pitch: 64, velocity: 100 },
    ]);
  });
  it('supports triplets, other metres and a closing bar line', () => {
    expect(lines('C4:4 D4:4 E4:4 | F4:12 |', 3).notes.map(note => [note.start, note.length])).toEqual([[0, 128], [128, 128], [256, 128], [384, 384]]);
    expect(lines('C4:6 | D4:6', 4, [3, 8]).notes.map(note => note.start)).toEqual([0, 144]);
    expect(gridOf(4, [6, 8])).toEqual({ ticksPerStep: 24, stepsPerBar: 12 });
    expect(() => gridOf(1, [3, 8])).toThrow(/NOTATION_GRID.*whole steps/);
    expect(() => gridOf(5, four)).toThrow(/NOTATION_GRID/);
  });
  it('rejects wrong bar lengths with line, bar, count and the bar itself', () => {
    expect(() => lines(['C4:4 E4:4 G4:8', 'C2:4 C2:4 G2:4 A2:3'])).toThrow('NOTATION_BAR_LENGTH: line 2, bar 1 has 15 steps, expected 16 ("C2:4 C2:4 G2:4 A2:3").');
    expect(() => lines('C4:16 | D4:8 E4:10')).toThrow(/line 1, bar 2 has 18 steps, expected 16/);
    expect(() => lines('C4:16 | | D4:16')).toThrow(/bar 2 has 0 steps/);
    expect(() => lines(['C4:16 | D4:16', 'E4:16'])).toThrow('NOTATION_BARS: line 2 has 1 bars, line 1 has 2. Every line of one write must cover the same bars; fill silent bars with r:16.');
  });
  it('explains syntax errors', () => {
    expect(() => lines('C4 E4:4')).toThrow(/NOTATION_SYNTAX: line 1, bar 1: "C4" is not an event/);
    expect(() => lines('H4:16')).toThrow(/"H4" is not a note/);
    expect(() => lines('C4:0 D4:16')).toThrow(/at least 1 step/);
    expect(() => lines('C4:16@200')).toThrow(/velocity must be between 1 and 127/);
    expect(() => lines('r:8@90 C4:8')).toThrow(/rest or hold has no velocity/);
    expect(() => lines('_:16')).toThrow(/has nothing to hold/);
    expect(() => lines('C4:4 r:4 _:8')).toThrow(/has nothing to hold/);
    expect(() => lines('[C4]:16')).toThrow(/chord has 2 to 8 notes/);
    expect(() => lines('[C4 C4]:16')).toThrow(/repeats a pitch/);
  });
  it('writes notes back in the notation it reads', () => {
    for (const text of [
      ['C4:4 E4:4 G4:8 | [C3 E3 G3]:16'],
      ['A4:6 G4:2 E4:8 | r:4 D4:12', 'A2:16 | _:8 F2:8'],
      ['C4:4@90 r:4 E4:4@127 r:4'],
      ['[C4 E4]:12 r:4 | r:16 | G4:16'],
    ]) {
      const parsed = lines(text);
      const written = formatLines(parsed.notes, { bars: parsed.bars, timeSignature: four });
      expect(written.grid).toBe(4);
      expect(written.offGrid).toEqual([]);
      expect(lines(written.lines).notes, written.lines.join(' // ')).toEqual(parsed.notes);
    }
    expect(formatLines(lines('A4:8 _:8 | _:4 r:12').notes, { bars: 2, timeSignature: four }).lines).toEqual(['A4:16 | _:4 r:12']);
  });
  it('picks the coarsest grid that fits and reports what fits none', () => {
    const triplets = lines('C4:4 D4:4 E4:4 | r:12', 3);
    const written = formatLines(triplets.notes, { bars: 2, timeSignature: four });
    expect(written.grid).toBe(3);
    expect(written.lines).toEqual(['C4:4 D4:4 E4:4 | r:12']);
    const fine = formatLines([{ start: 12, length: 12, pitch: 60, velocity: 100 }], { bars: 1, timeSignature: four });
    expect(fine.grid).toBe(8);
    const odd: Note = { start: 5, length: 7, pitch: 60, velocity: 100 };
    expect(formatLines([odd, { start: 96, length: 96, pitch: 62, velocity: 100 }], { bars: 1, timeSignature: four })).toMatchObject({ offGrid: [odd], lines: ['r:4 D4:4 r:8'] });
    expect(formatLines([{ start: 0, length: 96, pitch: 61, velocity: 100 }], { bars: 1, timeSignature: four, spelling: true }).lines).toEqual(['Db4:4 r:12']);
    expect(formatLines([], { bars: 2, timeSignature: four }).lines).toEqual([]);
  });
});

describe('drum lanes', () => {
  it('reads hits, accents and ghosts, with or without bar lines', () => {
    const parsed = parseDrums({ kick: 'x---x---x---x---', snare: '----X-------o---' }, { timeSignature: four });
    expect(parsed).toMatchObject({ bars: 1, ticksPerStep: 24 });
    expect(parsed.hits.filter(hit => hit.lane === 'kick').map(hit => hit.step)).toEqual([0, 4, 8, 12]);
    expect(parsed.hits.filter(hit => hit.lane === 'snare')).toEqual([{ lane: 'snare', step: 4, velocity: 127 }, { lane: 'snare', step: 12, velocity: 55 }]);
    expect(parseDrums({ hat: 'x.x. x.x. x.x. x.x.|x-x-x-x-x-x-x-xx|' }, { timeSignature: four }).bars).toBe(2);
    expect(parseDrums({ hat: 'x-x-x-x-x-x-x-x-x-x-x-x-x-x-x-x-' }, { timeSignature: four }).bars).toBe(2);
  });
  it('rejects wrong lengths and characters', () => {
    expect(() => parseDrums({ kick: 'x---x---x---x--' }, { timeSignature: four })).toThrow('NOTATION_BAR_LENGTH: lane kick, bar 1 has 15 steps, expected 16 ("x---x---x---x--").');
    expect(() => parseDrums({ kick: 'x---x---x---x---', hat: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-x-' }, { timeSignature: four })).toThrow(/NOTATION_BARS: lane hat has 2 bars/);
    expect(() => parseDrums({ kick: 'x---y---x---x---' }, { timeSignature: four })).toThrow(/"y" is not a step/);
    expect(() => parseDrums({ kick: '' }, { timeSignature: four })).toThrow(/is empty/);
  });
  it('writes lanes back', () => {
    const lanes = new Map([[36, 'kick'], [38, 'snare'], [42, 'hat']]);
    const notes: Note[] = [0, 96, 192, 288].map(start => ({ start, length: 24, pitch: 36, velocity: 100 }));
    notes.push({ start: 96, length: 24, pitch: 38, velocity: 127 }, { start: 408, length: 24, pitch: 38, velocity: 55 }, { start: 0, length: 24, pitch: 99, velocity: 100 });
    const written = formatDrums(notes, lanes, { bars: 2, timeSignature: four });
    expect(written.grid).toBe(4);
    expect(written.lanes).toEqual({ kick: 'x---x---x---x---|----------------', snare: '----X-----------|-o--------------', hat: '----------------|----------------' });
    expect(written.offGrid).toHaveLength(1);
  });
});

describe('sequences', () => {
  const patterns = new Map([['A', 1], ['B', 2], ['intro', 4]]);
  it('reads pattern placements, continuations and empty bars', () => {
    expect(parseSequence('A A B _ | . . A -', patterns)).toEqual({ clips: [{ bar: 1, patternId: 'A' }, { bar: 2, patternId: 'A' }, { bar: 3, patternId: 'B' }, { bar: 7, patternId: 'A' }], bars: 8 });
    expect(parseSequence('intro _ _ _ A', patterns, 5).clips).toEqual([{ bar: 5, patternId: 'intro' }, { bar: 9, patternId: 'A' }]);
  });
  it('rejects unknown patterns and wrong continuations', () => {
    expect(() => parseSequence('A C', patterns)).toThrow(/NOTATION_SEQUENCE: bar 2: there is no pattern "C" on this track. Patterns: A, B, intro/);
    expect(() => parseSequence('B A', patterns)).toThrow(/bar 2: pattern B is 2 bars long and needs 1 more "_" before "A"/);
    expect(() => parseSequence('A _', patterns)).toThrow(/"_" continues a pattern that is longer than one bar/);
    expect(() => parseSequence('A B', patterns)).toThrow(/runs past the end of the sequence. Add 1 more "_"/);
    expect(() => parseSequence(' | ', patterns)).toThrow(/sequence is empty/);
  });
  it('writes the arrangement back in groups of four', () => {
    const { clips } = parseSequence('A A B _ . . A .', patterns);
    expect(formatSequence(clips, patterns, 8)).toBe('A A B _ | . . A .');
    expect(parseSequence(formatSequence(clips, patterns, 8), patterns).clips).toEqual(clips);
    expect(formatSequence([], patterns, 3)).toBe('. . .');
  });
});
