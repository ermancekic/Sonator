// Browser-safe music theory helpers: note names, scales, chord naming, chord symbols, voicings and chord following.
import type { SongKey } from './types.js';

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export const SCALES: Record<string, number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  locrian: [0, 1, 3, 5, 6, 8, 10],
  'harmonic-minor': [0, 2, 3, 5, 7, 8, 11],
  'melodic-minor': [0, 2, 3, 5, 7, 9, 11],
  'major-pentatonic': [0, 2, 4, 7, 9],
  'minor-pentatonic': [0, 3, 5, 7, 10],
  blues: [0, 3, 5, 6, 7, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
export const SCALE_NAMES = Object.keys(SCALES);

/** Pitch class 0..11 of a note name such as C, F# or Bb; null when it is not one. */
export function pitchClass(name: string): number | null {
  const match = /^([A-Ga-g])([#b]?)$/.exec(name);
  if (!match) return null;
  return (LETTERS[match[1].toUpperCase()] + (match[2] === '#' ? 1 : match[2] === 'b' ? 11 : 0)) % 12;
}

/** MIDI note number of a name such as C4 (= 60), F#3 or Bb-1; null when it is not a note or out of range. */
export function parseNote(text: string): number | null {
  const match = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(text);
  if (!match) return null;
  const midi = (Number(match[3]) + 1) * 12 + LETTERS[match[1].toUpperCase()] + (match[2] === '#' ? 1 : match[2] === 'b' ? -1 : 0);
  return midi >= 0 && midi <= 127 ? midi : null;
}

/** How notes are spelt: true for flats, false for sharps, or the names of a key (keySpelling). */
export type Spelling = boolean | KeySpelling;
export interface KeySpelling {
  /** Note name of each pitch class 0-11. */
  names: readonly string[];
  /** Pitch classes of the key's seven scale steps. */
  scale: ReadonlySet<number>;
}
const namesOf = (spelling: Spelling = false): readonly string[] => typeof spelling === 'boolean' ? (spelling ? FLAT_NAMES : SHARP_NAMES) : spelling.names;

/** Name of a MIDI note in a spelling. The octave number follows the letter: B#3 sounds as C4, Cb4 as B3. */
export function noteName(midi: number, spelling: Spelling = false): string {
  const rounded = Math.round(midi);
  const name = namesOf(spelling)[((rounded % 12) + 12) % 12];
  const shift = name === 'B#' ? -1 : name === 'Cb' ? 1 : 0;
  return `${name}${Math.floor(rounded / 12) - 1 + shift}`;
}

const LETTER_NAMES = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
/** Pitch class pc written on a letter (0 = C ... 6 = B) with at most one accidental; null when that takes two. */
function spellOn(pc: number, letter: number): string | null {
  const name = LETTER_NAMES[((letter % 7) + 7) % 7];
  const offset = ((pc - LETTERS[name] + 18) % 12) - 6;
  return offset === 0 ? name : offset === 1 ? `${name}#` : offset === -1 ? `${name}b` : null;
}
const letterOf = (name: string) => LETTER_NAMES.indexOf(name[0].toUpperCase());
// Letter steps above the tonic for the tones outside a key's scale: the harmonic chromatic scale, with the flat second,
// third, sixth and seventh, the sharp fourth, and the major third, sixth and seventh of minor keys.
const CHROMATIC_STEPS = [0, 1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];

/**
 * How a key spells the twelve pitch classes: its scale tones on consecutive letters (Bb in C mixolydian, C# in D
 * harmonic minor, Cb in Gb major, E# in F# major), the others as the harmonic chromatic scale writes them (Bb, Ab and Eb
 * in C major, the leading tone C# in D minor, F# as the sharp fourth). The blue note of the blues scale is its flat fifth.
 */
export function keySpelling(tonic: string, scale: string): KeySpelling {
  const root = pitchClass(tonic);
  const fallback = usesFlats(tonic, scale) ? FLAT_NAMES : SHARP_NAMES;
  const steps = heptatonic(scale);
  if (root === null) return { names: fallback, scale: new Set(steps) };
  const letter = letterOf(tonic);
  const names = [...fallback];
  for (let semitone = 0; semitone < 12; semitone++) {
    const degree = steps.indexOf(semitone);
    const step = degree >= 0 ? degree : scale === 'blues' && semitone === 6 ? 4 : CHROMATIC_STEPS[semitone];
    const pc = (root + semitone) % 12;
    names[pc] = spellOn(pc, letter + step) ?? fallback[pc];
  }
  return { names, scale: new Set(steps.map(step => (root + step) % 12)) };
}

/** True for keys that are conventionally written with flats. */
export function usesFlats(tonic: string, scale: string): boolean {
  if (tonic.endsWith('b')) return true;
  if (tonic.endsWith('#')) return false;
  const minorLike = ['minor', 'dorian', 'phrygian', 'locrian', 'harmonic-minor', 'melodic-minor', 'minor-pentatonic', 'blues'].includes(scale);
  return minorLike ? ['C', 'D', 'F', 'G'].includes(tonic) : tonic === 'F';
}

/** The pitch classes of a key, or null for an unknown tonic or scale. */
export function scalePitchClasses(tonic: string, scale: string): Set<number> | null {
  const root = pitchClass(tonic), steps = SCALES[scale];
  if (root === null || !steps) return null;
  return new Set(steps.map(step => (root + step) % 12));
}

/** A pitch class belongs to the harmony when it carries at least this share of what sounds; less is a passing tone. */
export const CHORD_TONE_SHARE = 0.1;

// Chord shapes by interval set above the root, most specific first: suffix, the intervals that must sound and those
// that may. Seventh chords often leave out the fifth, which adds no colour, so it is optional there; such a shell
// voicing stands on its root, so without the fifth the root must be the bass.
const CHORDS: [string, number[], number[]][] = [
  ['13', [0, 4, 10, 9], [7, 2]],
  ['maj9', [0, 4, 11, 2], [7]], ['9', [0, 4, 10, 2], [7]], ['m9', [0, 3, 10, 2], [7]], ['7b9', [0, 4, 10, 1], [7]], ['9sus4', [0, 5, 10, 2], [7]],
  ['maj7', [0, 4, 11], [7]], ['7', [0, 4, 10], [7]], ['m7', [0, 3, 10], [7]], ['mMaj7', [0, 3, 11], [7]], ['7sus4', [0, 5, 10], [7]],
  ['m7b5', [0, 3, 6, 10], []], ['dim7', [0, 3, 6, 9], []],
  ['6', [0, 4, 7, 9], []], ['m6', [0, 3, 7, 9], []], ['add9', [0, 2, 4, 7], []], ['madd9', [0, 2, 3, 7], []],
  ['', [0, 4, 7], []], ['m', [0, 3, 7], []], ['dim', [0, 3, 6], []], ['aug', [0, 4, 8], []], ['sus4', [0, 5, 7], []], ['sus2', [0, 2, 7], []],
  ['5', [0, 7], []],
  // Two notes a third apart imply the triad.
  ['m', [0, 3], []], ['', [0, 4], []],
];

const DIMINISHED = new Set(['dim', 'dim7', 'm7b5']);
const SIXTHS = new Set(['6', 'm6']);
// Letter steps above a chord root for each interval: b9 and 9 on the next letter, b3 and 3 two up, b5 and 5 four up.
const INTERVAL_STEPS = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];

/**
 * A chord symbol spelt in a key: the root as the key names it, a diminished chord on a tone outside the key as the
 * raised tone that leads up to the next step (C#dim7 in C major, not Dbdim7), and a slash bass by its interval above
 * the root (E/G#, not E/Ab).
 */
function chordSymbol(root: number, suffix: string, bass: number | null, spelling: Spelling): string {
  const names = namesOf(spelling);
  let rootName = names[root];
  if (typeof spelling !== 'boolean' && DIMINISHED.has(suffix) && rootName.endsWith('b') && !spelling.scale.has(root) && spelling.scale.has((root + 1) % 12)) {
    rootName = spellOn(root, letterOf(rootName) - 1) ?? rootName;
  }
  if (bass === null || bass === root) return `${rootName}${suffix}`;
  const interval = (bass - root + 12) % 12;
  // A bass outside the chord (C/F#) is a note of the key, spelt as the key spells it.
  if (!CHORD_INTERVALS[suffix]?.some(tone => tone % 12 === interval)) return `${rootName}${suffix}/${names[bass]}`;
  const steps = interval === 8 && (suffix === 'aug' || suffix === '7#5') ? 4 : interval === 9 && suffix === 'dim7' ? 6 : INTERVAL_STEPS[interval];
  return `${rootName}${suffix}/${spellOn(bass, letterOf(rootName) + steps) ?? names[bass]}`;
}

/**
 * Names the chord a set of sounding pitches forms, weighting each pitch class by how long it sounds.
 * Returns e.g. "Am", "G7", "C5", a lone note in parentheses ("(A)") for one pitch class, "-" for silence and "?" when
 * nothing fits. bass is the lowest sounding MIDI note; it breaks ties between roots and is shown as a slash chord when it
 * differs. spelling names the notes, best the key's (keySpelling).
 */
export function nameChord(weights: ArrayLike<number>, bass: number | null, spelling: Spelling = false): string {
  const names = namesOf(spelling);
  let total = 0;
  for (let pc = 0; pc < 12; pc++) total += weights[pc];
  if (total <= 0) return '-';
  // Passing tones should not rename the harmony: keep what sounds for a meaningful share of the bar.
  const present: number[] = [];
  for (let pc = 0; pc < 12; pc++) if (weights[pc] / total >= CHORD_TONE_SHARE) present.push(pc);
  // One pitch class is a note, not a chord: a lone A says nothing about major or minor.
  if (present.length === 1) return `(${names[present[0]]})`;
  const bassClass = bass === null ? null : ((Math.round(bass) % 12) + 12) % 12;
  let best: { score: number; root: number; suffix: string } | null = null;
  for (const root of present) {
    const intervals = new Set(present.map(pc => (pc - root + 12) % 12));
    for (const [suffix, required, optional] of CHORDS) {
      if (!required.every(interval => intervals.has(interval))) continue;
      if (optional.includes(7) && !intervals.has(7) && root !== bassClass) continue;
      // Ascending order keeps the floating-point sum, and with it every tie between equal readings, as before.
      const shape = [...required, ...optional.filter(interval => intervals.has(interval))].sort((a, b) => a - b);
      const covered = shape.reduce((sum, interval) => sum + weights[(root + interval) % 12], 0) / total;
      const extra = intervals.size - shape.length;
      // Prefer chords that explain most of what sounds, with few leftover notes, rooted on the bass. A sixth chord is
      // named so on its root; over another bass the same notes read as a seventh chord (Am7/G, not C6/G).
      const score = covered * 10 + shape.length - extra * 1.5 + (root === bassClass ? 2 : 0) - (SIXTHS.has(suffix) && root !== bassClass ? 0.5 : 0);
      if (!best || score > best.score) best = { score, root, suffix };
    }
  }
  if (!best) return '?';
  // A sounding bass outside the chord still names it: C over F# is C/F#.
  return chordSymbol(best.root, best.suffix, bassClass !== null && present.includes(bassClass) ? bassClass : null, spelling);
}

// ---------------------------------------------------------------------------------------------------------------------
// Chord symbols, Roman numerals and voicings
// ---------------------------------------------------------------------------------------------------------------------

export interface ParsedChord {
  /** Pitch class of the root. */
  root: number;
  /** Intervals above the root in semitones, ascending; extensions above the octave keep their compound size (14 = ninth). */
  intervals: number[];
  /** The tones by function, as intervals above the root; null when the chord has none. sus chords put 2 or 5 in third. */
  third: number | null; fifth: number | null; sixth: number | null; seventh: number | null; extensions: number[];
  /** Pitch class of the bass: the slash note, or the root. */
  bass: number;
  /** Normalised symbol, e.g. "Am7" or "F/A". */
  name: string;
  /** The suffix in normalised form, e.g. "m7". */
  suffix: string;
}

// Canonical suffixes and their intervals: the vocabulary nameChord() writes, plus a few common extras.
const CHORD_INTERVALS: Record<string, number[]> = {
  '': [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7], '5': [0, 7],
  '6': [0, 4, 7, 9], m6: [0, 3, 7, 9], '6/9': [0, 4, 7, 9, 14],
  '7': [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], mMaj7: [0, 3, 7, 11], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10],
  '7sus4': [0, 5, 7, 10], '7b5': [0, 4, 6, 10], '7#5': [0, 4, 8, 10],
  '9': [0, 4, 7, 10, 14], maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14], '9sus4': [0, 5, 7, 10, 14],
  '7b9': [0, 4, 7, 10, 13], '7#9': [0, 4, 7, 10, 15], '11': [0, 4, 7, 10, 14, 17], m11: [0, 3, 7, 10, 14, 17], '13': [0, 4, 7, 10, 14, 21],
};
// Other spellings of the same suffixes.
const SUFFIX_ALIASES: Record<string, string> = {
  M: '', maj: '', major: '', min: 'm', mi: 'm', '-': 'm', minor: 'm', '°': 'dim', o: 'dim', '+': 'aug', sus: 'sus4',
  M7: 'maj7', 'Δ': 'maj7', 'Δ7': 'maj7', ma7: 'maj7', j7: 'maj7', min7: 'm7', mi7: 'm7', '-7': 'm7',
  'm(maj7)': 'mMaj7', mM7: 'mMaj7', minmaj7: 'mMaj7', mmaj7: 'mMaj7', '-Δ7': 'mMaj7', '°7': 'dim7', o7: 'dim7',
  'ø': 'm7b5', 'ø7': 'm7b5', 'm7(b5)': 'm7b5', '-7b5': 'm7b5', min7b5: 'm7b5', M9: 'maj9', 'Δ9': 'maj9', min9: 'm9', '-9': 'm9',
  add2: 'add9', 'm(add9)': 'madd9', madd2: 'madd9', '7sus': '7sus4', '9sus': '9sus4', '69': '6/9', min6: 'm6', '-6': 'm6',
  aug7: '7#5', '+7': '7#5', '7+5': '7#5', '7-5': '7b5', '7-9': '7b9', '7+9': '7#9', min11: 'm11', '-11': 'm11',
};
const canonicalSuffix = (text: string): string | null => {
  if (text in CHORD_INTERVALS) return text;
  const alias = SUFFIX_ALIASES[text];
  return alias !== undefined ? alias : null;
};

const ROMANS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
/** The seven scale steps behind degrees and Roman numerals: the key's own scale, or major / natural minor for the others. */
export function heptatonic(scale: string): number[] {
  const steps = SCALES[scale];
  if (steps && steps.length === 7) return steps;
  return ['minor-pentatonic', 'blues'].includes(scale) ? SCALES.minor : SCALES.major;
}

/**
 * The semitones above the tonic of a Roman numeral degree (0-6) with an accidental. A plain numeral is the key's own
 * scale step; b and # are read against the major scale, the way borrowed chords are written, unless the key already
 * alters that step: so bVII is C in D major and in D mixolydian alike, #vii is G# in A minor, #IV is the lydian fourth.
 */
export function romanStep(degree: number, accidental: number, scale: string): number {
  return alterStep(heptatonic(scale)[degree], SCALES.major[degree], accidental);
}

/** A step (own) altered by an accidental, read against the major scale's step (major) unless own already differs from it. */
function alterStep(own: number, major: number, accidental: number): number {
  if (accidental < 0) return own < major ? own : own > major ? major : own - 1;
  if (accidental > 0) return own > major ? own : own < major ? major : own + 1;
  return own;
}

function functionsOf(intervals: number[]) {
  const has = (interval: number) => intervals.includes(interval);
  const third = has(3) ? 3 : has(4) ? 4 : has(5) ? 5 : has(2) ? 2 : null;
  const fifth = has(7) ? 7 : has(6) ? 6 : has(8) ? 8 : null;
  const diminishedSeventh = has(3) && has(6) && has(9) && !has(10) && !has(11);
  const seventh = has(10) ? 10 : has(11) ? 11 : diminishedSeventh ? 9 : null;
  const sixth = has(9) && !diminishedSeventh ? 9 : null;
  return { third, fifth, sixth, seventh, extensions: intervals.filter(interval => interval > 12) };
}

function buildChord(root: number, suffix: string, rootName: string, bass: number | null = null, bassName = ''): ParsedChord {
  const intervals = CHORD_INTERVALS[suffix];
  const bassClass = bass ?? root;
  return {
    root, intervals: [...intervals], ...functionsOf(intervals), bass: bassClass, suffix,
    name: `${rootName}${suffix}${bassClass !== root ? `/${bassName}` : ''}`,
  };
}

/** Pitch class pc spelt on a letter, or as the key spells it when that letter would need two accidentals. */
const spellIn = (pc: number, letter: number, key: SongKey) => spellOn(pc, letter) ?? keySpelling(key.tonic, key.scale).names[pc];

function parseRoman(symbol: string, key: SongKey): ParsedChord | null {
  const tonic = pitchClass(key.tonic);
  if (tonic === null || !SCALES[key.scale]) return null;
  // An inversion: the bass as a scale degree after the last slash (I/3 is C/E in C major, V7/V/#4 is D7/F#).
  const inversion = /^(.+)\/([b#]?)([1-7])$/.exec(symbol);
  if (inversion) {
    const chord = parseRoman(inversion[1], key);
    if (!chord || chord.bass !== chord.root) return null;
    const degree = Number(inversion[3]) - 1, bass = (tonic + romanStep(degree, inversion[2] === 'b' ? -1 : inversion[2] === '#' ? 1 : 0, key.scale) + 12) % 12;
    return buildChord(chord.root, chord.suffix, chord.name.slice(0, chord.name.length - chord.suffix.length), bass, spellIn(bass, letterOf(key.tonic) + degree, key));
  }
  const match = /^([b#]?)(VII|VI|IV|V|III|II|I|vii|vi|iv|v|iii|ii|i)(6\/9|[^/]*)(?:\/(.+))?$/.exec(symbol);
  if (!match) return null;
  const [, accidentalText, numeral, rawSuffix, of] = match;
  let accidental = accidentalText === 'b' ? -1 : accidentalText === '#' ? 1 : 0;
  const degree = ROMANS.indexOf(numeral.toUpperCase()) + 1;
  const upper = numeral === numeral.toUpperCase();
  const text = rawSuffix.replace(/\s+/g, '');
  // In a minor key a diminished vi or vii is the raised sixth or leading tone, as harmony textbooks write it: vii° is
  // G#dim in A minor, viiø7 G#m7b5, vi° F#dim. (The key's own G and F carry the major VII and VI.)
  if (!of && !accidental && !upper && (degree === 6 || degree === 7) && heptatonic(key.scale) === SCALES.minor && /^(°|o|dim|°7|o7|dim7|ø|ø7|m7b5|7b5)$/.test(text)) accidental = 1;
  let root: number, rootName: string;
  if (of !== undefined) {
    // Secondary chords (V/V, vii°7/ii) count from the root of the chord after the slash, in a major frame.
    const target = parseRoman(of, key);
    if (!target) return null;
    root = ((target.root + SCALES.major[degree - 1] + accidental) % 12 + 12) % 12;
    rootName = spellIn(root, letterOf(target.name) + degree - 1, key);
  } else {
    root = ((tonic + romanStep(degree - 1, accidental, key.scale)) % 12 + 12) % 12;
    rootName = spellIn(root, letterOf(key.tonic) + degree - 1, key);
  }
  let suffix: string | null;
  if (text === '°' || text === 'o' || text === 'dim') suffix = 'dim';
  else if (text === '°7' || text === 'o7' || text === 'dim7') suffix = 'dim7';
  else if (text === 'ø' || text === 'ø7' || text === 'm7b5') suffix = 'm7b5';
  else if (text === '+' || text === 'aug') suffix = 'aug';
  else if (text === '+7') suffix = '7#5';
  else if (/^sus/.test(text) || text === '5') suffix = canonicalSuffix(text);
  else if (upper) suffix = canonicalSuffix(text);
  else {
    // Lower case means minor: a 7 is a minor seventh chord, maj7 a minor-major seventh.
    const minor: Record<string, string> = { '': 'm', '7': 'm7', maj7: 'mMaj7', M7: 'mMaj7', '6': 'm6', '9': 'm9', '11': 'm11', add9: 'madd9', '7b5': 'm7b5' };
    suffix = minor[text] ?? null;
  }
  if (suffix === null) return null;
  return buildChord(root, suffix, rootName);
}

/**
 * Parses a chord symbol ("Am7", "F#m7b5", "C/E", "Bbmaj9") or, with a key, a Roman numeral of that key ("i", "VI",
 * "V7", "bVII", "ii°", "V/V"). Plain Roman numerals count the key's own scale steps (in A minor "VI" is F); b and # follow
 * romanStep, so "bVII" is C in D major and in D mixolydian alike.
 * Returns null for "." and anything that is no chord.
 */
export function parseChord(symbol: string, key?: SongKey): ParsedChord | null {
  const text = symbol.trim();
  if (!text || text === '.' || /^n\.?c\.?$/i.test(text)) return null;
  const match = /^([A-G])([#b]?)(6\/9|[^/]*)(?:\/([A-G][#b]?))?$/.exec(text);
  if (match) {
    const root = pitchClass(`${match[1]}${match[2]}`);
    const suffix = canonicalSuffix(match[3].replace(/\s+/g, ''));
    const bass = match[4] === undefined ? null : pitchClass(match[4]);
    if (root === null || suffix === null) return null;
    // The symbol keeps the spelling it was written in (E/G# stays E/G# in a flat key).
    return buildChord(root, suffix, `${match[1]}${match[2]}`, bass, match[4]);
  }
  return key ? parseRoman(text, key) : null;
}

/** The tonic triad of a key: the chord a following pattern is written against unless it names another. */
export function tonicChord(key: SongKey): ParsedChord {
  const tonic = pitchClass(key.tonic) ?? 0;
  const steps = SCALES[key.scale] ?? SCALES.major;
  const minor = steps.includes(3) && !steps.includes(4);
  // Locrian has a diminished fifth, so its tonic triad is diminished (B D F in B locrian).
  const suffix = minor ? (steps.includes(6) && !steps.includes(7) ? 'dim' : 'm') : '';
  return buildChord(tonic, suffix, pitchClass(key.tonic) === null ? 'C' : `${key.tonic[0].toUpperCase()}${key.tonic.slice(1)}`);
}

/**
 * A chord name as a Roman numeral of the key, counted on the key's own scale (in A minor C is III, E7 is V7); "?" when
 * unreadable. The step follows the letter the chord is spelt on, so Bb is bVII in C major and C#dim7 is #i°7. A lone note
 * ("(A)" from nameChord) becomes its scale degree in parentheses, "(1)".
 */
export function romanNumeral(chordName: string, key: SongKey): string {
  if (chordName === '-') return '-';
  const token = chordName.split(' ')[0];
  const lone = /^\((.+)\)$/.exec(token);
  const symbol = lone ? lone[1] : token;
  const chord = parseChord(symbol);
  if (!chord || pitchClass(key.tonic) === null) return '?';
  const step = stepOf(chord.root, letterOf(symbol), key);
  if (!step) return '?';
  if (lone) return `(${signOf(step.accidental)}${step.degree + 1})`;
  // An inversion names its bass as a scale degree after a slash, as pop analysis writes it: C/E in C major is I/3.
  const bassName = symbol.slice(symbol.lastIndexOf('/') + 1);
  const bassStep = chord.bass !== chord.root ? stepOf(chord.bass, bassName ? letterOf(bassName) : -1, key) : null;
  const bass = bassStep ? `/${signOf(bassStep.accidental)}${bassStep.degree + 1}` : '';
  const secondary = secondaryNumeral(chord, key);
  if (secondary) return `${secondary}${bass}`;
  // Textbooks write the leading-tone chord of a minor key as vii° (G#dim in A minor), and parseRoman reads it so.
  const minorKey = heptatonic(key.scale) === SCALES.minor;
  const sign = minorKey && DIMINISHED.has(chord.suffix) && step.accidental > 0 && step.degree >= 5 ? '' : signOf(step.accidental);
  const numeral = `${sign}${ROMANS[step.degree]}`;
  return `${chord.third === 3 ? numeral.toLowerCase() : numeral}${ROMAN_SUFFIXES[chord.suffix] ?? ''}${bass}`;
}

const ROMAN_SUFFIXES: Record<string, string> = {
  '': '', m: '', dim: '°', aug: '+', sus2: 'sus2', sus4: 'sus4', '5': '5', '6': '6', m6: '6', '6/9': '6/9', '7': '7', maj7: 'maj7', m7: '7',
  mMaj7: 'maj7', dim7: '°7', m7b5: 'ø7', '7sus4': '7sus4', '7b5': '7b5', '7#5': '+7', '9': '9', maj9: 'maj9', m9: '9', add9: 'add9',
  madd9: 'add9', '9sus4': '9sus4', '7b9': '7b9', '7#9': '7#9', '11': '11', m11: '11', '13': '13',
};
const signOf = (accidental: number) => accidental < 0 ? 'b' : accidental > 0 ? '#' : '';

/**
 * The scale step (0-6) and accidental of pitch class pc in a key, as Roman numerals and degrees read them: on the letter
 * the note is spelt on (letter -1 for none), else the plain step, a flat, then a sharp. null when nothing reads back.
 */
function stepOf(pc: number, letter: number, key: SongKey): { degree: number; accidental: number } | null {
  const relative = (pc - (pitchClass(key.tonic) ?? 0) + 12) % 12;
  const reads = (degree: number, accidental: number) => ((romanStep(degree, accidental, key.scale) % 12) + 12) % 12 === relative;
  if (letter >= 0) {
    const degree = ((letter - letterOf(key.tonic)) % 7 + 7) % 7;
    for (const accidental of [0, -1, 1]) if (reads(degree, accidental)) return { degree, accidental };
  }
  for (const accidental of [0, -1, 1]) {
    const degree = ROMANS.findIndex((_, index) => reads(index, accidental));
    if (degree >= 0) return { degree, accidental };
  }
  return null;
}

/**
 * A chromatic dominant or leading-tone chord as the chord it leads to: D7 in C major is V7/V, E is V/vi, F#ø7 viiø7/V,
 * B7 in A minor V7/v. Chords of the key, the dominant and leading-tone chord of the tonic itself, and chords that lead to
 * a diminished or foreign chord keep their own numeral; so does I7 in a major key, the blues tonic (in minor it is V7/iv).
 * Major triads count only in major keys, where the minor key's major IV of melodic minor cannot be mistaken for one.
 */
function secondaryNumeral(chord: ParsedChord, key: SongKey): string | null {
  const tonic = pitchClass(key.tonic);
  if (tonic === null) return null;
  const steps = heptatonic(key.scale), inKey = new Set(steps.map(step => (tonic + step) % 12));
  const tones = [0, chord.third, chord.fifth, chord.seventh].filter((tone): tone is number => tone !== null).map(tone => (chord.root + tone) % 12);
  if (tones.every(pc => inKey.has(pc))) return null;
  const minorKey = steps[2] === 3;
  const dominant = chord.third === 4 && chord.fifth === 7 && chord.sixth === null && (chord.seventh === 10 || (chord.seventh === null && !minorKey));
  const leading = DIMINISHED.has(chord.suffix);
  if (!dominant && !leading) return null;
  if (dominant && !minorKey && chord.root === tonic) return null;
  const target = (chord.root + (leading ? 1 : 5)) % 12;
  const degree = steps.findIndex(step => (tonic + step) % 12 === target);
  if (degree <= 0) return null;
  const third = (steps[(degree + 2) % 7] - steps[degree] + 12) % 12, fifth = (steps[(degree + 4) % 7] - steps[degree] + 12) % 12;
  if (fifth !== 7) return null;
  const goal = third === 3 ? ROMANS[degree].toLowerCase() : ROMANS[degree];
  return `${leading ? 'vii' : 'V'}${ROMAN_SUFFIXES[chord.suffix] ?? ''}/${goal}`;
}

/**
 * Up to `voices` pitch classes in the order a voicing needs them: root, third, seventh or sixth, fifth, then colour
 * tones from the top down, since the highest one names the chord (a four-voice C13 keeps the 13th and drops the 9th).
 */
function voicingClasses(chord: ParsedChord, voices: number): number[] {
  const order = [0, chord.third, chord.seventh ?? chord.sixth, chord.fifth, ...[...chord.extensions].sort((a, b) => b - a).map(interval => interval - 12)]
    .filter((interval): interval is number => interval !== null)
    .map(interval => (chord.root + interval) % 12);
  const unique = [...new Set(order)];
  // With more tones than voices the fifth goes first: it adds the least colour.
  if (unique.length > voices && chord.fifth !== null) unique.splice(unique.indexOf((chord.root + chord.fifth) % 12), 1);
  return unique.slice(0, voices);
}

/**
 * A close voicing of the chord between low and high (MIDI notes) that moves as little as possible from the previous
 * voicing (smooth voice leading), or sits in the middle of the range when there is none. A slash bass goes below it.
 */
export function voiceChord(chord: ParsedChord, previous: number[] | null, options: { low?: number; high?: number; voices?: number } = {}): number[] {
  const low = options.low ?? 48, high = Math.max(low + 12, options.high ?? 72), voices = options.voices ?? 4;
  const classes = voicingClasses(chord, voices);
  const candidates: number[][] = [];
  for (let inversion = 0; inversion < classes.length; inversion++) {
    const order = [...classes.slice(inversion), ...classes.slice(0, inversion)];
    for (let start = low; start < low + 24; start++) {
      if (((start % 12) + 12) % 12 !== order[0]) continue;
      const notes = [start];
      for (const pc of order.slice(1)) { let next = notes[notes.length - 1] + 1; while (((next % 12) + 12) % 12 !== pc) next++; notes.push(next); }
      if (notes[notes.length - 1] <= high) candidates.push(notes);
    }
  }
  if (!candidates.length) {
    // The range is too narrow for a close voicing: put every tone in the octave nearest the middle.
    const middle = Math.round((low + high) / 2);
    candidates.push(classes.map(pc => { let note = middle - ((middle - pc) % 12 + 12) % 12; if (note + 6 < middle) note += 12; return note; }).sort((a, b) => a - b));
  }
  const sorted = previous && previous.length ? [...previous].sort((a, b) => a - b) : null;
  const cost = (notes: number[]) => {
    if (!sorted) return Math.abs(notes.reduce((sum, note) => sum + note, 0) / notes.length - (low + high) / 2);
    let total = 0;
    for (let i = 0; i < Math.max(notes.length, sorted.length); i++) total += Math.abs(notes[Math.min(i, notes.length - 1)] - sorted[Math.min(i, sorted.length - 1)]);
    return total;
  };
  let best = candidates[0];
  for (const candidate of candidates) if (cost(candidate) < cost(best)) best = candidate;
  if (chord.bass !== chord.root && !best.some(note => note % 12 === chord.bass && note === best[0])) {
    let bass = best[0] - 1;
    while (((bass % 12) + 12) % 12 !== chord.bass) bass--;
    return [bass, ...best];
  }
  return best;
}

/**
 * The scale a chord takes its added tones (7th, 9th, 11th, 13th) from, as pitch classes: the key's own when all its
 * tones are in it, else the related scale it is borrowed from (the parallel minor for bVI or a minor iv in a major key,
 * harmonic minor or the parallel major for the major V of a minor key). null when none holds it (secondary dominants).
 */
function chordScale(chord: ParsedChord, key: SongKey): number[] | null {
  const tonic = pitchClass(key.tonic) ?? 0;
  const own = heptatonic(key.scale);
  const candidates = own[2] === 3 ? [own, SCALES['harmonic-minor'], SCALES.major] : [own, SCALES.minor];
  const tones = [0, chord.third, chord.fifth, chord.seventh].filter((tone): tone is number => tone !== null).map(tone => (chord.root + tone) % 12);
  for (const scale of candidates) {
    const steps = scale.map(step => (tonic + step) % 12);
    if (tones.every(pc => steps.includes(pc))) return steps;
  }
  return null;
}

/** The interval above the root of a chord-tone number: 1 root, 3 third, 5 fifth, 7 seventh, 2/4/6 the scale steps between, 8 and up an octave higher. */
function chordDegreeInterval(chord: ParsedChord, degree: number, key: SongKey): number {
  const octaves = Math.floor((degree - 1) / 7), base = ((degree - 1) % 7) + 1;
  const steps = chordScale(chord, key);
  const index = steps ? steps.indexOf(chord.root) : -1;
  // A diatonic interval above the root: by steps of the chord's scale, else from the chord's own shape. So the seventh
  // of a minor iv in a major key is minor (Ab over Bbm in F major), not the key's A.
  const diatonic = (stepCount: number, fallback: number) => {
    if (!steps || index < 0) return fallback;
    return ((steps[(index + stepCount) % 7] - chord.root) % 12 + 12) % 12;
  };
  let interval: number;
  switch (base) {
    case 1: interval = 0; break;
    case 3: interval = chord.third ?? diatonic(2, 4); break;
    case 5: interval = chord.fifth ?? 7; break;
    case 7: interval = chord.seventh ?? diatonic(6, 10); break;
    case 2: { const ninth = chord.extensions.find(ext => ext >= 13 && ext <= 15); interval = ninth !== undefined ? ninth - 12 : diatonic(1, 2); break; }
    case 4: interval = chord.third === 5 ? 5 : diatonic(3, 5); break;
    default: interval = chord.sixth ?? diatonic(5, 9);
  }
  return interval + 12 * octaves;
}

/**
 * The MIDI note of a degree for write_notes relativeTo. chord: chord tones of `chord` with its root in `octave`;
 * scale: scale degrees of the key with the tonic in `octave` (pentatonic and blues keys count the steps of their major
 * or minor scale, so 5 is the fifth and 8 the octave). accidental is -1, 0 or 1 and reads like a Roman numeral's: against
 * the major scale unless the key or chord already alters that step, so b3 is a minor third and b7 a minor seventh in
 * every key, and #7 the leading tone in minor. Negative degrees lie an octave lower.
 */
export function degreePitch(degree: number, accidental: number, octave: number, relativeTo: 'chord' | 'scale', key: SongKey, chord: ParsedChord): number {
  const n = Math.abs(degree);
  const base = (n - 1) % 7, octaves = 12 * Math.floor((n - 1) / 7);
  let pitch: number;
  if (relativeTo === 'chord') {
    let own = chordDegreeInterval(chord, base + 1, key);
    // A sus chord's 2 or 4 stands in for its third; altering the third means the minor or major third.
    if (base === 2 && accidental !== 0 && own !== 3 && own !== 4) own = 4;
    pitch = (octave + 1) * 12 + chord.root + alterStep(own, SCALES.major[base], accidental) + octaves;
  } else pitch = (octave + 1) * 12 + (pitchClass(key.tonic) ?? 0) + romanStep(base, accidental, key.scale) + octaves;
  return pitch - (degree < 0 ? 12 : 0);
}

/** Moves a pitch by scale steps of the key; a note outside the key keeps its offset from the scale note below it. */
export function scaleStep(pitch: number, stepCount: number, key: SongKey): number {
  const tonic = pitchClass(key.tonic) ?? 0;
  const steps = (SCALES[key.scale] ?? SCALES.major).map(step => (tonic + step) % 12).sort((a, b) => a - b);
  const pc = ((pitch % 12) + 12) % 12;
  let offset = 0;
  while (offset < 12 && !steps.includes((pc - offset + 12) % 12)) offset++;
  const index = steps.indexOf((pc - offset + 12) % 12);
  const total = index + stepCount;
  const octaveShift = Math.floor(total / steps.length);
  const target = steps[((total % steps.length) + steps.length) % steps.length];
  return pitch - offset + (target - steps[index]) + 12 * octaveShift + offset;
}

/**
 * How far the root of a pattern written against chord `from` moves under chord `to`, in semitones. Alone it is the
 * nearer way round (at most six semitones). Given the shift under the chord before, it is the candidate an octave
 * apart that lies closest to that one, as long as it stays within a fifth of the reference root: the line keeps its
 * register from chord to chord, so a bass written on C2 plays I-IV-V-I as C2 F2 G2 C2 and C-G-Am-F as C2 G1 A1 F1.
 */
export function followShift(from: ParsedChord, to: ParsedChord, previous: number | null = null): number {
  const near = ((to.root - from.root + 6) % 12 + 12) % 12 - 6;
  if (previous === null) return near;
  let best = near;
  for (const candidate of [near + 12, near - 12]) if (Math.abs(candidate) <= 7 && Math.abs(candidate - previous) < Math.abs(best - previous)) best = candidate;
  return best;
}

/**
 * The root shift under every chord of a chord track (null for no chord), chained by followShift: the first chord and
 * the first after a stretch with no chord move the nearer way, every other one stays close to the chord before.
 */
export function followShifts(reference: ParsedChord, chords: readonly (ParsedChord | null)[]): (number | null)[] {
  let previous: number | null = null;
  return chords.map(chord => (previous = chord ? followShift(reference, chord, previous) : null));
}

/**
 * Where a note of a pattern written against chord `from` sounds under chord `to`. root: in parallel by the root
 * shift; scale: by the scale steps that move the root by that shift; chord: chord tones become the same chord tones of
 * `to` (a third stays a third) and other notes keep their scale-step distance to the chord tone below. shift is the
 * root shift (followShift, by default the nearer way). bass: the part is the song's bass line, which plays the slash
 * note of a slash chord (C/E) where the figure plays the root, in the octave nearest that root (ties go down).
 */
export function followPitch(pitch: number, from: ParsedChord, to: ParsedChord, mode: 'chord' | 'scale' | 'root', key: SongKey, options: { shift?: number; bass?: boolean } = {}): number {
  const moved = movePitch(pitch, from, to, mode, key, options.shift ?? followShift(from, to));
  if (!options.bass || to.bass === to.root || ((moved % 12) + 12) % 12 !== to.root) return moved;
  const below = moved - ((moved - to.bass) % 12 + 12) % 12;
  return moved - below <= below + 12 - moved ? below : below + 12;
}

function movePitch(pitch: number, from: ParsedChord, to: ParsedChord, mode: 'chord' | 'scale' | 'root', key: SongKey, shift: number): number {
  if (mode === 'root') return pitch + shift;
  if (mode === 'scale') {
    const tonic = pitchClass(key.tonic) ?? 0;
    const offsets = SCALES[key.scale] ?? SCALES.major;
    const steps = offsets.map(step => (tonic + step) % 12);
    const a = steps.indexOf(from.root), b = steps.indexOf(to.root);
    if (a < 0 || b < 0) return pitch + shift;
    // The steps that move the root by the shift: a whole scale of steps is an octave.
    return scaleStep(pitch, b - a + steps.length * Math.round((shift - (offsets[b] - offsets[a])) / 12), key);
  }
  const interval = ((pitch - from.root) % 12 + 12) % 12;
  const rootPitch = pitch - interval;
  const mapTone = (tone: number): number | null => {
    if (tone === 0) return 0;
    if (tone === from.third) return to.third ?? chordDegreeInterval(to, 3, key);
    if (tone === from.fifth) return to.fifth ?? 7;
    if (tone === from.seventh) return to.seventh ?? chordDegreeInterval(to, 7, key);
    if (tone === from.sixth) return to.sixth ?? chordDegreeInterval(to, 6, key);
    for (const extension of from.extensions) {
      if (extension - 12 !== tone) continue;
      const match = to.extensions.find(other => Math.abs(other - extension) <= 2);
      return match !== undefined ? match - 12 : chordDegreeInterval(to, extension === 17 ? 4 : extension === 21 ? 6 : 2, key);
    }
    // A tone the reference does not name but its scale adds (E over a plain F in F major is its seventh, G its ninth):
    // the same degree of the new chord, so a seventh stays the seventh (Ab under Bbm7, not the key's A).
    for (const degree of [7, 2, 4, 6]) if (chordDegreeInterval(from, degree, key) === tone) return chordDegreeInterval(to, degree, key);
    return null;
  };
  const direct = mapTone(interval);
  if (direct !== null) return rootPitch + shift + direct;
  // A passing or neighbour tone: anchor on the nearest chord tone below and keep the scale-step distance.
  const below = [0, from.third, from.fifth, from.sixth, from.seventh].filter((tone): tone is number => tone !== null && tone < interval);
  const anchor = Math.max(...below);
  const anchorPitch = rootPitch + anchor;
  const mappedAnchor = rootPitch + shift + (mapTone(anchor) ?? 0);
  let stepCount = 0, probe = anchorPitch;
  while (probe < pitch && stepCount < 12) { probe = scaleStep(probe, 1, key); stepCount++; }
  if (probe === pitch) return scaleStep(mappedAnchor, stepCount, key);
  return mappedAnchor + (pitch - anchorPitch);
}
