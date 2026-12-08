// Regression tests for the harmony checks of the analysis and the critic: key estimation (KEY_MISMATCH and the MIDI
// import), the plan check (thirds, sevenths, fifths, slash basses), chords per bar split on beats, and the critic's
// bass, metre, breathing, register and loop rules.
import { describe, expect, it } from 'vitest';
import { applyOperations, createDocument, fullScope } from '../src/engine.js';
import { estimateKey, type KeyNote } from '../src/key-estimate.js';
import { songFromMidi } from '../src/midi-import.js';
import type { ParsedMidi } from '../src/midi.js';
import { analyzeSong, chordsPerBar } from '../src/song-analysis.js';
import { noteName, parseChord } from '../src/theory.js';
import type { MusicDocument, Operation, TrackRole } from '../src/types.js';

const silence = { left: new Float32Array(4410), right: new Float32Array(4410), sampleRate: 44100 };
interface SongOptions { key?: [string, string]; meter?: [number, number]; chords?: string; roles?: [string, TrackRole][]; loop?: { from: number; to: number } }
/** A song with one pattern per track over all its bars: parts maps a track id to its preset and the notation of every bar. */
function song(options: SongOptions, parts: Record<string, [string, ...string[]]>): MusicDocument {
  const [tonic, scale] = options.key ?? ['C', 'major'];
  const bars = Math.max(...Object.values(parts).map(part => part.length - 1));
  const doc = createDocument({ kind: 'music', bpm: 120, key: { tonic, scale }, timeSignature: options.meter ?? [4, 4], bars, tracks: Object.entries(parts).map(([id, [preset]]) => ({ id, preset })) });
  const operations: Operation[] = Object.entries(parts).flatMap(([id, [, ...lines]]) => [
    { op: 'add_pattern', trackId: id, id: 'A', bars: lines.length },
    { op: 'write_notes', trackId: id, patternId: 'A', lines: [lines.join(' | ')] },
    { op: 'arrange', trackId: id, sequence: ['A', ...Array(lines.length - 1).fill('_')].join(' '), from: 1 },
  ] as Operation[]);
  if (options.chords) operations.push({ op: 'set_chords', progression: options.chords });
  if (options.roles) operations.push({ op: 'set_plan', roles: options.roles.map(([trackId, role]) => ({ trackId, role })) });
  if (options.loop) operations.push({ op: 'song_settings', loop: options.loop });
  return applyOperations(doc, operations, fullScope(), {}).document as MusicDocument;
}
const analyze = (doc: MusicDocument) => analyzeSong(doc, silence, []);
const findings = (doc: MusicDocument) => analyze(doc).music.critic!.findings.map(finding => finding.code);
/** Root-position triads from octave 3, one per bar, with the root in octave 2 below when bass is set. */
const blocks = (symbols: string[], bass = true): KeyNote[] => symbols.flatMap((symbol, bar) => {
  const chord = parseChord(symbol)!;
  const notes = chord.intervals.map(interval => ({ start: bar * 384, length: 384, pitch: 48 + chord.root + interval }));
  return bass ? [...notes, { start: bar * 384, length: 384, pitch: 36 + chord.root }] : notes;
});
/** The same as a song: a pad holding the triads and a bass on their roots. */
const blockSong = (key: [string, string], symbols: string[]) => song({ key }, {
  pad: ['warm-pad', ...symbols.map(symbol => { const chord = parseChord(symbol)!; return `[${chord.intervals.map(interval => noteName(48 + chord.root + interval)).join(' ')}]:16`; })],
  bass: ['sub-bass', ...symbols.map(symbol => `${noteName(36 + parseChord(symbol)!.root)}:16`)],
});

describe('key estimation', () => {
  const keyOf = (notes: KeyNote[]) => { const key = estimateKey(notes, 384)!.key; return `${key.tonic} ${key.scale}`; };
  it('decides between relative major and minor by the bass and chord at the start and the end', () => {
    for (const bass of [true, false]) {
      expect(keyOf(blocks(['Am', 'F', 'C', 'G'], bass))).toBe('A minor');
      expect(keyOf(blocks(['C', 'G', 'Am', 'F'], bass))).toBe('C major');
    }
    expect(keyOf(blocks(['Em', 'C', 'G', 'D']))).toBe('E minor');
    expect(keyOf(blocks(['G', 'D', 'Em', 'C']))).toBe('G major');
    expect(keyOf(blocks(['A5', 'F5', 'C5', 'G5']))).toBe('A minor');
    expect(keyOf(blocks(['Am', 'Dm', 'E', 'Am']))).toBe('A minor');
    // A song that only opens on vi and then circles I-IV-V stays in its major key.
    expect(keyOf(blocks(['Am', 'C', 'F', 'G', 'C', 'F', 'G', 'C', 'F', 'G', 'C', 'F', 'G', 'C', 'F', 'G']))).toBe('C major');
  });
  it('lets a dominant seventh resolving to I outweigh a vi at the end', () => {
    expect(keyOf(blocks(['Dm7', 'G7', 'Cmaj7', 'Am7']))).toBe('C major');
    expect(keyOf(blocks(['F', 'G7', 'C', 'Am']))).toBe('C major');
    expect(keyOf(blocks(['F', 'C', 'G', 'Am']))).toBe('A minor');
    expect(keyOf(blocks(['Bm7b5', 'E7', 'Am', 'Am']))).toBe('A minor');
  });
  it('spells the tonic with the fewest accidentals', () => {
    expect(keyOf(blocks(['Db', 'Ab', 'Bbm', 'Gb']))).toBe('Db major');
    expect(keyOf(blocks(['G#m', 'E', 'B', 'F#']))).toBe('G# minor');
    expect(estimateKey([], 384)).toBeNull();
  });
  it('detects the key of a MIDI file without a key signature from its pitched tracks', () => {
    const midi = (symbols: string[]): ParsedMidi => ({
      format: 1, ppq: 480, bpm: 120, tempoChanges: [], timeSignature: [4, 4], meterChanges: [], key: null, sonatorKey: null,
      tracks: [
        { name: 'keys', channel: 0, program: 0, notes: blocks(symbols).map(note => ({ start: note.start * 5, length: note.length * 5, pitch: note.pitch, velocity: 90, channel: 0 })) },
        // A hi-hat on F# and a held noise effect on F# would pull the estimate towards G major or E minor.
        { name: 'drums', channel: 9, program: null, notes: Array.from({ length: 64 }, (_, index) => ({ start: index * 120, length: 60, pitch: 42, velocity: 80, channel: 9 })) },
        { name: 'surf', channel: 1, program: 122, notes: [{ start: 0, length: 4 * 1920, pitch: 54, velocity: 80, channel: 1 }] },
      ],
    });
    const minor = songFromMidi(midi(['Am', 'F', 'C', 'G']));
    expect([minor.report.key, minor.report.keySource, minor.document.key]).toEqual(['A minor', 'detected', { tonic: 'A', scale: 'minor' }]);
    expect(songFromMidi(midi(['C', 'G', 'Am', 'F'])).report.key).toBe('C major');
  });
});

describe('the key check', () => {
  const mismatch = (key: [string, string], symbols: string[]) => analyze(blockSong(key, symbols)).issues.find(issue => issue.code === 'KEY_MISMATCH');
  it('names the relative minor or major the song is in', () => {
    expect(mismatch(['C', 'major'], ['Am', 'F', 'C', 'G'])?.message).toMatch(/sound like A minor, not the set key C major.*first bar has A/);
    expect(mismatch(['A', 'minor'], ['Am', 'F', 'C', 'G'])).toBeUndefined();
    expect(mismatch(['A', 'minor'], ['C', 'G', 'Am', 'F'])?.message).toContain('C major');
    expect(mismatch(['C', 'major'], ['C', 'G', 'Am', 'F'])).toBeUndefined();
  });
  it('names a key whose profile fits clearly better', () => {
    expect(mismatch(['C', 'major'], ['Em', 'C', 'G', 'D'])?.message).toMatch(/fit E minor clearly better than the set key C major/);
    expect(mismatch(['F', 'major'], ['Am', 'F', 'C', 'G'])?.message).toContain('A minor');
  });
  it('stays quiet when the set tonic has cues of its own', () => {
    // ii7-V7-Imaj7-vi7 rests on I through the cadence; i7-iv7-VII7-IIImaj7 starts on i, though its fit favours C major.
    expect(mismatch(['C', 'major'], ['Dm7', 'G7', 'Cmaj7', 'Am7'])).toBeUndefined();
    expect(mismatch(['A', 'minor'], ['Am7', 'Dm7', 'G7', 'Cmaj7'])).toBeUndefined();
    expect(mismatch(['C', 'major'], ['Am', 'F', 'C', 'G', 'Am', 'F', 'G', 'C'])).toBeUndefined();
  });
  it('stays quiet for modes on their own scale, short songs and chromatic keys', () => {
    expect(mismatch(['D', 'dorian'], ['Dm7', 'G7', 'Dm7', 'G7'])).toBeUndefined();
    // The same vamp read as ii-V in C major: D minor's scale would not hold the B of G7.
    expect(mismatch(['C', 'major'], ['Dm7', 'G7', 'Dm7', 'G7'])).toBeUndefined();
    expect(mismatch(['G', 'mixolydian'], ['G', 'F', 'C', 'G'])).toBeUndefined();
    expect(mismatch(['C', 'major'], ['Am', 'F'])).toBeUndefined();
    expect(mismatch(['C', 'chromatic'], ['Am', 'F', 'C', 'G'])).toBeUndefined();
  });
});

describe('the plan check', () => {
  it('reports a wrong seventh, a wrong fifth and a slash chord without its bass note', () => {
    const doc = song({ chords: 'Cmaj7 | G7 | Bdim | Caug | C/E | C/E | C7#9' }, {
      pad: ['e-piano', '[C4 E4 G4 A#4]:16', '[G3 B3 D4 F#4]:16', '[B3 D4 F#4]:16', '[C4 E4 G4]:16', '[C4 E4 G4]:16', '[C4 E4 G4]:16', '[C4 E4 G4 A#4 D#5]:16'],
      bass: ['sub-bass', 'C2:16', 'G2:16', 'B2:16', 'C2:16', 'C2:16', 'E2:16', 'C2:16'],
      // The #9 of C7#9, doubled, outweighs the major third, yet it is a tone of the planned chord.
      lead: ['soft-lead', 'r:16', 'r:16', 'r:16', 'r:16', 'r:16', 'r:16', 'D#5:16'],
    });
    const { music, issues } = analyze(doc);
    expect(music.plan!.chords).toEqual([
      { bar: 1, beat: 1, planned: 'Cmaj7', heard: 'C7' }, { bar: 2, beat: 1, planned: 'G7', heard: 'Gmaj7' }, { bar: 3, beat: 1, planned: 'Bdim', heard: 'Bm' },
      { bar: 4, beat: 1, planned: 'Caug', heard: 'C' }, { bar: 5, beat: 1, planned: 'C/E', heard: 'C' },
    ]);
    expect(issues.find(issue => issue.code === 'PLAN_CHORD')?.message).toMatch(/^5 planned chord/);
  });
  it('accepts the chords as planned', () => {
    const doc = song({ chords: 'Cmaj7 | G7 | Bdim | Caug' }, {
      pad: ['e-piano', '[C4 E4 G4 B4]:16', '[G3 B3 D4 F4]:16', '[B3 D4 F4]:16', '[C4 E4 G#4]:16'],
      bass: ['sub-bass', 'C2:16', 'G2:16', 'B2:16', 'C2:16'],
    });
    expect(analyze(doc).music.plan!.chords).toEqual([]);
  });
});

describe('chords per bar', () => {
  const bars = (meter: [number, number], pad: string[], bass: string[]) => chordsPerBar(song({ meter }, { pad: ['e-piano', ...pad], bass: ['sub-bass', ...bass] }));
  it('splits a bar on the beat where the chord changes', () => {
    expect(bars([3, 4], ['[C4 E4 G4]:8 [B3 D4 G4]:4', '[C4 E4 G4]:4 [B3 D4 G4]:8'], ['C3:8 G2:4', 'C3:4 G2:8'])).toEqual(['C G', 'C G']);
    expect(bars([5, 4], ['[A3 C4 E4]:12 [A3 C4 F4]:8', '[A3 C4 E4]:8 [A3 C4 F4]:12'], ['A2:12 F2:8', 'A2:8 F2:12'])).toEqual(['Am F', 'Am F']);
    expect(bars([6, 8], ['[C4 E4 G4]:6 [B3 D4 G4]:6'], ['C3:6 G2:6'])).toEqual(['C G']);
    expect(bars([12, 8], ['[C4 E4 G4]:12 [B3 D4 G4]:12'], ['C3:12 G2:12'])).toEqual(['C G']);
  });
  it('reads power chords and thirds as chords', () => {
    expect(chordsPerBar(song({ key: ['A', 'minor'] }, { guitar: ['pluck', '[A2 E3]:8 [G2 D3]:8', '[A3 C4]:8 [G3 B3]:8'] }))).toEqual(['A5 G5', 'Am G']);
  });
  it('keeps one chord while only the bass walks inside it or a colour tone passes', () => {
    expect(bars([4, 4], ['[A3 C4 E4]:16', 'C4:2 E4:2 G4:2 E4:2 B4:2 D5:2 G4:2 E4:2'], ['A2:4 A2:4 E3:4 A3:4', 'C3:16'])).toEqual(['Am', 'C']);
    // An arpeggiated Cmaj9 in 3/4 over a held C: no part change of root, bass or third.
    expect(bars([3, 4], ['C4:2 E4:2 G4:2 B4:2 D5:2 E5:2'], ['C3:12'])).toHaveLength(1);
    expect(bars([3, 4], ['C4:2 E4:2 G4:2 B4:2 D5:2 E5:2'], ['C3:12'])[0]).not.toContain(' ');
  });
});

describe('clashes', () => {
  // An eighth of F4 against a held E4 is short, so it counts only as an accent: where it begins on a beat.
  const clashes = (meter: [number, number], held: string, lead: string) => analyze(song({ meter }, { pad: ['warm-pad', held], lead: ['soft-lead', lead] })).music.clashes;
  it('accents the pulses of a compound metre: the second dotted beat of 6/8, not its weak third eighth', () => {
    expect(clashes([6, 8], 'E4:12', 'r:6 F4:2 r:4')).toEqual([{ bar: 1, beat: 4, a: 'pad E4', b: 'lead F4', beats: 0.5 }]);
    expect(clashes([6, 8], 'E4:12', 'r:4 F4:2 r:6')).toEqual([]);
  });
  it('keeps the beats of a simple metre', () => {
    expect(clashes([4, 4], 'E4:16', 'r:4 F4:2 r:10')).toEqual([{ bar: 1, beat: 2, a: 'pad E4', b: 'lead F4', beats: 0.5 }]);
    expect(clashes([4, 4], 'E4:16', 'r:2 F4:2 r:12')).toEqual([]);
  });
});

describe('the critic', () => {
  const waltzBass = ['C2:4 r:8', 'G2:4 r:8', 'G2:4 r:8', 'D3:4 r:8', 'A2:4 r:8', 'E2:4 r:8', 'F2:4 r:8', 'C3:4 r:8'];
  const waltzPad = ['C4 E4 G4', 'C4 E4 G4', 'B3 D4 G4', 'B3 D4 G4', 'A3 C4 E4', 'A3 C4 E4', 'A3 C4 F4', 'A3 C4 F4'].map(chord => `r:4 [${chord}]:4 [${chord}]:4`);
  const waltz = (bass: string[], chords?: string) => song({ meter: [3, 4], chords, roles: [['bass', 'bass']] }, { pad: ['e-piano', ...waltzPad], bass: ['sub-bass', ...bass] });
  it('judges the bass where each chord begins, so a waltz bass may alternate root and fifth', () => {
    for (const chords of ['C | _ | G | _ | Am | _ | F | _', 'C | C | G | G | Am | Am | F | F', undefined]) {
      const critic = analyze(waltz(waltzBass, chords)).music.critic!;
      expect(critic.metrics.bassRootPct, chords).toBe(100);
      expect(critic.findings.map(finding => finding.code), chords).not.toContain('BASS_ROOT');
    }
    // The third at every chord change is no root.
    const thirds = ['E2:4 r:8', 'G2:4 r:8', 'B2:4 r:8', 'D3:4 r:8', 'C3:4 r:8', 'E2:4 r:8', 'A2:4 r:8', 'C3:4 r:8'];
    expect(findings(waltz(thirds, 'C | _ | G | _ | Am | _ | F | _'))).toContain('BASS_ROOT');
  });
  it('weighs dotted-quarter beats 1 and 3 in 12/8', () => {
    const doc = song({ meter: [12, 8], chords: 'C | _ | _ | _ | _ | _ | _ | _', roles: [['lead', 'melody']] }, {
      pad: ['warm-pad', '[C4 E4 G4]:24', ...Array<string>(7).fill('_:24')],
      lead: ['soft-lead', ...Array<string>(8).fill('C5:6 D5:6 E5:6 F5:6')],
    });
    const critic = analyze(doc).music.critic!;
    expect(critic.metrics.strongBeatChordTonePct).toBe(100);
    expect(critic.findings.map(finding => finding.code)).not.toContain('STRONG_BEAT_NONCHORD');
  });
  it('weighs the pulses the analysis splits on: three dotted beats in 9/8 and in 9/16', () => {
    for (const [meter, pulse] of [[[9, 8], 6], [[9, 16], 3]] as [[number, number], number][]) {
      const label = meter.join('/');
      // The analysis names a second chord where the third pulse brings one.
      expect(chordsPerBar(song({ meter }, { pad: ['e-piano', `[C4 E4 G4]:${2 * pulse} [B3 D4 G4]:${pulse}`], bass: ['sub-bass', `C3:${2 * pulse} G2:${pulse}`] })), label).toEqual(['C G']);
      // The critic weighs all three: a chord tone on the first pulse and none on the other two is a third of them.
      const critic = analyze(song({ meter, chords: Array<string>(8).fill('C').join(' | '), roles: [['lead', 'melody']] }, {
        pad: ['warm-pad', ...Array<string>(8).fill(`[C4 E4 G4]:${3 * pulse}`)],
        lead: ['soft-lead', ...Array<string>(8).fill(`C5:${pulse} D5:${pulse} F5:${pulse}`)],
      })).music.critic!;
      expect(critic.metrics.strongBeatChordTonePct, label).toBe(33);
      expect(critic.findings.map(finding => finding.code), label).toContain('STRONG_BEAT_NONCHORD');
    }
  });
  it('needs a quarter rest to breathe, also in 6/8', () => {
    const melody = (bar: string) => analyze(song({ meter: [6, 8], roles: [['lead', 'melody']] }, { lead: ['soft-lead', ...Array<string>(8).fill(bar)] })).music.critic!;
    const eighths = melody('C5:2 D5:2 r:2 E5:2 F5:2 r:2');
    expect(eighths.metrics.longestPhraseBars).toBe(8);
    expect(eighths.findings.map(finding => finding.code)).toContain('NO_BREATH');
    expect(melody('C5:2 D5:2 E5:4 r:4').metrics.longestPhraseBars).toBe(0);
  });
  it('leaves two lines in parallel thirds alone and flags two that blur', () => {
    const lead = 'C5:2 E5:2 G5:2 E5:2 D5:2 F5:2 A5:2 F5:2';
    const pair = (second: string) => findings(song({}, { lead: ['soft-lead', ...Array<string>(8).fill(lead)], second: ['pluck', ...Array<string>(8).fill(second)] }));
    expect(pair('A4:2 C5:2 E5:2 C5:2 B4:2 D5:2 F5:2 D5:2')).not.toContain('REGISTER_CLASH');
    expect(pair('D5:2 F5:2 A5:2 F5:2 E5:2 G5:2 B5:2 G5:2')).toContain('REGISTER_CLASH');
  });
  it('hears every chord on the tonic root as the end of the loop', () => {
    const loop = (key: [string, string], chords: string) => findings(song({ key, chords, roles: [['lead', 'melody']], loop: { from: 1, to: 4 } }, {
      lead: ['soft-lead', 'E5:4 D5:4 C5:8', 'D5:4 B4:4 G4:8', 'E5:4 D5:4 C5:8', 'E5:16'],
    }));
    for (const last of ['C5', 'Csus4', 'Cmaj9', 'C7', 'C']) expect(loop(['C', 'major'], `F | G | F | ${last}`), last).toContain('LOOP_CADENCE');
    expect(loop(['A', 'minor'], 'Dm | E | Dm | Am7')).toContain('LOOP_CADENCE');
    expect(loop(['C', 'major'], 'F | C | F | G')).not.toContain('LOOP_CADENCE');
  });
});
