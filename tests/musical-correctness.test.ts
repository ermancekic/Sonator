// Regression tests for the music theory the analysis and the notation rely on: spelling in the key, Roman numerals,
// degrees, chord symbols, progressions, following the chord track, MIDI key signatures and overlapping notes, held
// notes in read_score.
import { describe, expect, it } from 'vitest';
import { createRng } from '../src/dsp/math.js';
import { applyOperations, createDocument, fullScope } from '../src/engine.js';
import { encodeMidi, keyFifths, parseMidi } from '../src/midi.js';
import { formatProgression, parseProgression } from '../src/notation.js';
import { swungTick } from '../src/dsp/render.js';
import { readScore } from '../src/score-text.js';
import { flattenTrack, metre, ticksPerBar } from '../src/timeline.js';
import { degreePitch, followShifts, keySpelling, nameChord, noteName, parseChord, romanNumeral, tonicChord, voiceChord } from '../src/theory.js';
import type { FollowMode, MusicDocument, Operation, PlanRole, SongKey } from '../src/types.js';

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
  const anything = () => true;
  it('writes back what it reads in odd meters', () => {
    for (const [text, meter] of [['C _ _ _ G _ _', [7, 8]], ['C _ _ G _', [5, 4]], ['C _ G', [3, 4]], ['Am _ _ _ _ _ F', [7, 4]]] as const) {
      const { slots } = parseProgression(text, [...meter], anything);
      expect(formatProgression(slots, [...meter], 1)).toBe(text);
    }
  });
  it('puts fewer chords than beats on whole beats, longer ones first, unless they divide the bar', () => {
    const beats = (text: string, meter: [number, number]) => parseProgression(text, meter, anything).slots.map(slot => slot.beat);
    expect(beats('C G', [3, 4])).toEqual([1, 3]);
    expect(beats('C G Am', [4, 4])).toEqual([1, 3, 4]);
    expect(beats('C G', [5, 4])).toEqual([1, 4]);
    expect(beats('C G', [7, 8])).toEqual([1, 5]);
    expect(beats('C G Am', [7, 8])).toEqual([1, 4, 6]);
    // Even splits stay as they were.
    expect(beats('C G', [4, 4])).toEqual([1, 3]);
    expect(beats('C G', [6, 8])).toEqual([1, 4]);
    expect(beats('C D E F G A B C', [4, 4])).toEqual([1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5]);
    // Written back in the even form, one token per beat.
    const canonical = (text: string, meter: [number, number]) => formatProgression(parseProgression(text, meter, anything).slots, meter, 1);
    expect(canonical('C G', [3, 4])).toBe('C _ G');
    expect(canonical('C G Am', [4, 4])).toBe('C _ G Am');
    expect(canonical('C G', [4, 4])).toBe('C G');
  });
  it('reads back every progression it writes', () => {
    const random = createRng(11);
    for (const meter of [[2, 4], [3, 4], [4, 4], [5, 4], [6, 8], [7, 8], [9, 8], [12, 8], [7, 4], [2, 2]] as [number, number][]) {
      for (let trial = 0; trial < 100; trial++) {
        const count = 1 + Math.floor(random() * meter[0] * 4);
        const text = Array.from({ length: count }, (_, index) => (index === 0 || random() < 0.4 ? ['C', 'G', 'Am', '.'][Math.floor(random() * 4)] : '_')).join(' ');
        const first = parseProgression(text, meter, anything).slots;
        const written = formatProgression(first, meter, 1);
        expect(parseProgression(written, meter, anything).slots, `${meter.join('/')}: "${text}" -> "${written}"`).toEqual(first);
      }
    }
  });
});

describe('following the chord track', () => {
  const cMajor = key('C', 'major');
  /** A song in C major whose bass and keys play the same following figure, a one-bar pattern under every bar or one longer pattern. */
  const song = (progression: string, lines: string[], options: { follow?: FollowMode; roles?: PlanRole[] } = {}) => {
    const bars = progression.split('|').length, patternBars = lines[0].split('|').length;
    const sequence = patternBars > 1 ? ['B', ...Array(patternBars - 1).fill('_')].join(' ') : Array(bars).fill('B').join(' ');
    const operations: Operation[] = [{ op: 'set_chords', progression }, ...(options.roles ? [{ op: 'set_plan', roles: options.roles } as Operation] : [])];
    for (const trackId of ['bass', 'keys']) operations.push(
      { op: 'add_pattern', trackId, id: 'B', bars: patternBars, follow: options.follow ?? 'chord' },
      { op: 'write_notes', trackId, patternId: 'B', lines },
      { op: 'arrange', trackId, sequence },
    );
    return applyOperations(createDocument({ kind: 'music', bpm: 120, key: cMajor, bars, tracks: [{ id: 'bass', preset: 'sub-bass' }, { id: 'keys', preset: 'e-piano' }] }), operations, fullScope(), {}).document as MusicDocument;
  };
  const played = (doc: MusicDocument, trackId = 'bass') => flattenTrack(doc, doc.tracks.find(track => track.id === trackId)!).map(note => noteName(note.pitch));
  const chords = (...symbols: string[]) => symbols.map(symbol => parseChord(symbol));

  it('keeps the register from chord to chord, within a fifth of the reference root', () => {
    const tonic = tonicChord(cMajor);
    expect(followShifts(tonic, chords('C', 'F', 'G', 'C'))).toEqual([0, 5, 7, 0]);
    expect(followShifts(tonic, chords('C', 'G', 'Am', 'F'))).toEqual([0, -5, -3, -7]);
    // The first chord, and the first after no chord, move the nearer way.
    expect(followShifts(tonic, chords('G', 'C'))).toEqual([-5, 0]);
    expect(followShifts(tonic, chords('C', 'F', '.', 'G'))).toEqual([0, 5, null, -5]);
    for (const follow of ['chord', 'scale', 'root'] as const) {
      expect(played(song('C | F | G | C', ['C2:16'], { follow })), follow).toEqual(['C2', 'F2', 'G2', 'C2']);
      expect(played(song('C | G | Am | F', ['C2:16'], { follow })), follow).toEqual(['C2', 'G1', 'A1', 'F1']);
    }
  });
  it('plays the slash note on the track the plan names as bass, where its pattern plays the root', () => {
    const roles: PlanRole[] = [{ trackId: 'bass', role: 'bass' }, { trackId: 'keys', role: 'harmony' }];
    const doc = song('C | G/B | Am | C/G', ['C2:16'], { roles });
    expect(played(doc)).toEqual(['C2', 'B1', 'A1', 'G1']);
    expect(played(doc, 'keys')).toEqual(['C2', 'G1', 'A1', 'C2']);
    expect(played(song('C | G/B | Am | C/G', ['C2:16']))).toEqual(['C2', 'G1', 'A1', 'C2']);
    // The octave nearest the root, a tie downward; the other chord tones stay.
    expect(played(song('C | C/F#', ['C2:16'], { roles }))).toEqual(['C2', 'F#1']);
    expect(played(song('C | C/E', ['C2:4 G2:4 C3:8'], { roles }))).toEqual(['C2', 'G2', 'C3', 'E2', 'G2', 'E3']);
  });
  it('plays a note pushed ahead of a chord change with the new chord', () => {
    // An eighth or a sixteenth before the bar line, held into the next bar: an anticipation of F.
    expect(played(song('C | F', ['C2:14 C2:2 | _:16']))).toEqual(['C2', 'F2']);
    expect(played(song('C | F', ['C2:15 C2:1 | _:4 r:12']))).toEqual(['C2', 'F2']);
    // A note that ends on the bar line, or starts more than an eighth before it, keeps its chord.
    expect(played(song('C | F', ['C2:14 C2:2 | C2:16']))).toEqual(['C2', 'C2', 'F2']);
    expect(played(song('C | F', ['C2:13 C2:3 | r:1 C2:15']))).toEqual(['C2', 'C2', 'F2']);
    // A note struck with its own chord stays with it, even when that chord lasts only an eighth.
    expect(played(song('C F C F C F C F', ['C2:4 r:12']))).toEqual(['C2']);
    // Played timing: a downbeat three ticks early is pushed; an eighth three ticks late that rings over the line is not.
    const timed = (start: number, length: number) => {
      const doc = song('C | F', ['r:16 | r:16']);
      return played(applyOperations(doc, [{ op: 'edit_notes', trackId: 'bass', patternId: 'B', add: [{ start, length, pitch: 36, velocity: 100 }] }], fullScope(), {}).document as MusicDocument);
    };
    expect(timed(381, 96)).toEqual(['F2']);
    expect(timed(339, 48)).toEqual(['C2']);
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
  it('feels 6, 9 and 12 eighths or sixteenths in dotted pulses and every other metre in its note value', () => {
    const compound = ['6/8', '9/8', '12/8', '6/16', '9/16', '12/16'];
    for (const unit of [2, 4, 8, 16]) for (let count = 1; count <= 12; count++) {
      const signature = `${count}/${unit}`, timeSignature: [number, number] = [count, unit];
      const { compound: isCompound, pulses, pulseTicks } = metre({ timeSignature });
      expect(isCompound, signature).toBe(compound.includes(signature));
      expect(pulses * pulseTicks, signature).toBe(ticksPerBar({ timeSignature }));
      // The MIDI file's metronome clicks on the same pulse, in MIDI clocks (24 per quarter).
      const bytes = encodeMidi(createDocument({ kind: 'music', bpm: 120, key: { tonic: 'C', scale: 'major' }, timeSignature, bars: 1, tracks: [] }) as MusicDocument);
      const at = bytes.findIndex((byte, index) => byte === 0xff && bytes[index + 1] === 0x58 && bytes[index + 2] === 4);
      expect(bytes[at + 5], signature).toBe((isCompound ? 3 : 1) * 96 / unit);
    }
    expect(([[6, 8], [9, 16], [12, 8], [3, 8], [7, 8], [6, 4], [2, 2]] as [number, number][]).map(timeSignature => Object.values(metre({ timeSignature })))).toEqual([
      [true, 2, 144], [true, 3, 72], [true, 4, 144], [false, 3, 48], [false, 7, 48], [false, 6, 96], [false, 2, 192],
    ]);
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
  it('shows a note held from before the excerpt and marks it as held', () => {
    const doc = applyOperations(createDocument({ kind: 'music', bpm: 120, key: { tonic: 'C', scale: 'major' }, bars: 3, tracks: [{ id: 'pad', preset: 'warm-pad' }, { id: 'lead', preset: 'soft-lead' }] }), [
      { op: 'add_pattern', trackId: 'pad', id: 'A', bars: 3 }, { op: 'write_notes', trackId: 'pad', patternId: 'A', lines: ['[C4 E4 G4]:16 | _:16 | _:16'] },
      { op: 'arrange', trackId: 'pad', sequence: 'A _ _', from: 1 },
      { op: 'add_pattern', trackId: 'lead', id: 'M', bars: 3 }, { op: 'write_notes', trackId: 'lead', patternId: 'M', lines: ['r:12 C5:4 | _:4 D5:12 | E5:16'] },
      { op: 'arrange', trackId: 'lead', sequence: 'M _ _', from: 1 },
    ] as Operation[], fullScope(), {}).document as MusicDocument;
    const score = readScore(doc, { from: 2, to: 3 });
    expect(score.rows[0].tracks).toMatchObject({ pad: '[C4 E4 G4]:16', lead: 'C5:4 D5:12' });
    // The pad chord and the lead's C5 sound on from bar 1; D5 is the only new attack of bar 2.
    expect(score.rows[0].held).toEqual({ pad: 'C4 E4 G4', lead: 'C5' });
    expect(score.rows[1].held).toBeUndefined();
    expect(readScore(doc, { from: 1, to: 2 }).rows[0].held).toBeUndefined();
  });
});
