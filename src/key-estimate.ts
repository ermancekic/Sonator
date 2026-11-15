// Browser-safe key estimation for the analysis and the MIDI import: the major or minor key whose Krumhansl–Schmuckler
// profile best matches how long each pitch class sounds. A relative major and minor share their notes, so the bass and
// the chord at the start and at the end, and the chords dominant sevenths resolve to, decide between them.
import { heptatonic, nameChord, parseChord, pitchClass, SCALES, type ParsedChord } from './theory.js';
import type { SongKey } from './types.js';

export interface KeyNote { start: number; length: number; pitch: number }
export interface KeyEstimate {
  /** The likely key, major or minor, its tonic spelt with the fewest accidentals. */
  key: SongKey;
  /** Correlation of the key's profile with the notes, -1..1. */
  fit: number;
  /** Ticks each pitch class sounds. */
  weights: Float64Array;
  /** Pitch classes of the bass and of the chord root in the first and in the last bar with notes; null where none. */
  opening: [number | null, number | null];
  ending: [number | null, number | null];
  /** The root every dominant seventh resolves to a fifth below (G7 to C), once per resolution. */
  cadences: number[];
}

/** Probe-tone ratings of the twelve tones above the tonic in a major and in a minor key (Krumhansl and Kessler 1982). */
const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
/** Tonics spelt with the fewest accidentals: Db and Ab major, C# and G# minor. */
const MAJOR_TONICS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MINOR_TONICS = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];
/**
 * How much worse the relative key's profile may fit when its tonic has more cues (tonicCues). Diatonic songs put
 * relative keys 0.1-0.25 apart (power chords, which leave out the third, up to 0.27); a song that only opens on vi and
 * otherwise circles I-IV-V stays in its major key at 0.35 and more.
 */
export const RELATIVE_MARGIN = 0.3;

const mod12 = (value: number) => ((value % 12) + 12) % 12;

/**
 * The profile of a scale: major or minor, with the weight of every altered step moved onto it, so a mode is measured
 * against its own scale (dorian gives the major sixth the weight of the minor sixth). Pentatonic and blues keys use
 * their major or minor scale; chromatic has none.
 */
function profileOf(scale: string): number[] | null {
  if (!SCALES[scale] || scale === 'chromatic') return null;
  const steps = heptatonic(scale);
  const minor = steps[2] === 3, base = minor ? SCALES.minor : SCALES.major;
  const profile = [...(minor ? MINOR : MAJOR)];
  steps.forEach((step, degree) => { if (step !== base[degree]) [profile[step], profile[base[degree]]] = [profile[base[degree]], profile[step]]; });
  return profile;
}

/** Pearson correlation of a pitch-class histogram with a profile placed on a tonic. */
function correlate(weights: ArrayLike<number>, profile: number[], tonic: number): number {
  let meanWeight = 0, meanProfile = 0;
  for (let pc = 0; pc < 12; pc++) { meanWeight += weights[pc] / 12; meanProfile += profile[pc] / 12; }
  let cross = 0, weightVariance = 0, profileVariance = 0;
  for (let pc = 0; pc < 12; pc++) {
    const weight = weights[pc] - meanWeight, rating = profile[mod12(pc - tonic)] - meanProfile;
    cross += weight * rating; weightVariance += weight * weight; profileVariance += rating * rating;
  }
  return weightVariance > 0 ? cross / Math.sqrt(weightVariance * profileVariance) : 0;
}

/** How well a key (any scale, measured on its own scale) fits a pitch-class histogram; null for chromatic or unknown keys. */
export function keyFit(weights: ArrayLike<number>, key: SongKey): number | null {
  const profile = profileOf(key.scale), tonic = pitchClass(key.tonic);
  return profile && tonic !== null ? correlate(weights, profile, tonic) : null;
}

/** The seven pitch classes of a key (pentatonic and blues keys: their major or minor scale); null for chromatic or unknown keys. */
function scaleSteps(key: SongKey): Set<number> | null {
  const tonic = pitchClass(key.tonic);
  return tonic !== null && profileOf(key.scale) ? new Set(heptatonic(key.scale).map(step => (tonic + step) % 12)) : null;
}

/** The share of a pitch-class histogram on a key's seven steps; null for chromatic or unknown keys. */
export function scaleShare(weights: ArrayLike<number>, key: SongKey): number | null {
  const steps = scaleSteps(key);
  if (!steps) return null;
  let total = 0, inside = 0;
  for (let pc = 0; pc < 12; pc++) { total += weights[pc]; if (steps.has(pc)) inside += weights[pc]; }
  return total > 0 ? inside / total : null;
}

/** Whether two keys have the same seven notes: relative major and minor, or modes of one scale. */
export function shareNotes(a: SongKey, b: SongKey): boolean {
  const first = scaleSteps(a), second = scaleSteps(b);
  return !!first && !!second && [...first].every(pc => second.has(pc));
}

/**
 * The bass between two ticks: the lowest note sounding at each onset, counted until the next onset; ties go to the
 * earlier onset, then the lower pitch. A staccato bass under a held pad stays the bass; a passing low note does not
 * rename it.
 */
export function lowestNote(notes: KeyNote[], from: number, to: number): number | null {
  const inside = notes.filter(note => note.start < to && note.start + note.length > from);
  const onsets = [...new Set(inside.map(note => Math.max(note.start, from)))].sort((a, b) => a - b);
  const time = new Map<number, { ticks: number; first: number }>();
  onsets.forEach((at, index) => {
    let low: number | null = null;
    for (const note of inside) if (note.start <= at && note.start + note.length > at && (low === null || note.pitch < low)) low = note.pitch;
    if (low === null) return;
    const ticks = (onsets[index + 1] ?? to) - at, entry = time.get(low);
    if (entry) entry.ticks += ticks; else time.set(low, { ticks, first: at });
  });
  let bass: number | null = null, longest = 0, first = Infinity;
  for (const [pitch, entry] of time) {
    if (entry.ticks > longest || (entry.ticks === longest && (entry.first < first || (entry.first === first && pitch < bass!)))) { longest = entry.ticks; first = entry.first; bass = pitch; }
  }
  return bass;
}

/** The chord the notes sounding between two ticks form, read with their bass; null for a lone note or silence. */
function chordOf(notes: KeyNote[], from: number, to: number): { chord: ParsedChord | null; bass: number | null } {
  const inside = notes.filter(note => note.start < to && note.start + note.length > from);
  const weights = new Float64Array(12);
  for (const note of inside) weights[mod12(note.pitch)] += Math.min(note.start + note.length, to) - Math.max(note.start, from);
  const bass = lowestNote(inside, from, to);
  return { chord: parseChord(nameChord(weights, bass)), bass: bass === null ? null : mod12(bass) };
}

/** The bass and the chord root of a bar as pitch classes. */
const barCues = (notes: KeyNote[], from: number, to: number): [number | null, number | null] => {
  const { chord, bass } = chordOf(notes, from, to);
  return [bass, chord?.root ?? null];
};

/**
 * The roots dominant sevenths resolve to, read from the chord of every half bar: wherever a chord with a major third (or
 * a fourth) and a minor seventh moves to a chord a fifth below, as G7 to C or E7 to Am. ii7-V7-Imaj7-vi7 so rests on I,
 * though it starts on ii and ends on vi.
 */
function cadences(notes: KeyNote[], from: number, to: number, step: number): number[] {
  const sorted = notes.filter(note => note.length > 0).sort((a, b) => a.start - b.start);
  const chords: ParsedChord[] = [];
  let next = 0, active: KeyNote[] = [];
  for (let at = from; at < to; at += step) {
    while (next < sorted.length && sorted[next].start < at + step) active.push(sorted[next++]);
    active = active.filter(note => note.start + note.length > at);
    const { chord } = chordOf(active, at, at + step);
    if (chord) chords.push(chord);
  }
  return chords.filter((chord, index) => {
    const before = chords[index - 1];
    return before && before.seventh === 10 && (before.third === 4 || before.third === 5) && chord.root === (before.root + 5) % 12;
  }).map(chord => chord.root);
}

/**
 * How strongly the start, the end and the cadences name a tonic: one each for the bass and the chord root of the first
 * and of the last bar, two for every dominant seventh that resolves to it.
 */
export const tonicCues = (estimate: KeyEstimate, tonic: number) =>
  [...estimate.opening, ...estimate.ending].filter(cue => cue === tonic).length + 2 * estimate.cadences.filter(root => root === tonic).length;

/**
 * The major or minor key of a set of notes (drums and noise left out by the caller): the Krumhansl–Schmuckler profile
 * that correlates best with how long each pitch class sounds. When the relative key fits nearly as well (within
 * RELATIVE_MARGIN) and its tonic has more cues (tonicCues: the bass and the chord root of the first and the last bar
 * with notes, the resolutions of dominant sevenths), the relative key wins: Am-F-C-G is A minor, C-G-Am-F is C major.
 * barTicks is the length of a bar in the notes' ticks. null without notes.
 */
export function estimateKey(notes: KeyNote[], barTicks: number): KeyEstimate | null {
  const weights = new Float64Array(12);
  let start = Infinity, end = -Infinity;
  for (const note of notes) {
    if (note.length <= 0) continue;
    weights[mod12(note.pitch)] += note.length;
    start = Math.min(start, note.start); end = Math.max(end, note.start + note.length);
  }
  if (start === Infinity) return null;
  const first = Math.floor(start / barTicks) * barTicks, last = Math.floor((end - 1) / barTicks) * barTicks;
  const estimate: KeyEstimate = {
    key: { tonic: 'C', scale: 'major' }, fit: -Infinity, weights,
    opening: barCues(notes, first, first + barTicks), ending: barCues(notes, last, last + barTicks), cadences: cadences(notes, first, last + barTicks, barTicks / 2),
  };
  let best = { tonic: 0, minor: false, fit: -Infinity };
  for (const minor of [false, true]) for (let tonic = 0; tonic < 12; tonic++) {
    const fit = correlate(weights, minor ? MINOR : MAJOR, tonic);
    if (fit > best.fit + 1e-9) best = { tonic, minor, fit };
  }
  const relative = { tonic: (best.tonic + (best.minor ? 3 : 9)) % 12, minor: !best.minor, fit: 0 };
  relative.fit = correlate(weights, relative.minor ? MINOR : MAJOR, relative.tonic);
  if (tonicCues(estimate, relative.tonic) > tonicCues(estimate, best.tonic) && best.fit - relative.fit < RELATIVE_MARGIN) best = relative;
  estimate.key = { tonic: (best.minor ? MINOR_TONICS : MAJOR_TONICS)[best.tonic], scale: best.minor ? 'minor' : 'major' };
  estimate.fit = best.fit;
  return estimate;
}
