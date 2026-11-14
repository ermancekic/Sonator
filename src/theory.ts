// Browser-safe music theory helpers: note names, scales and chord naming.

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

/** Name of a MIDI note. Keys with flats in their name spell black keys as flats, so a tune reads in its key. */
export function noteName(midi: number, flats = false): string {
  const rounded = Math.round(midi);
  return `${(flats ? FLAT_NAMES : SHARP_NAMES)[((rounded % 12) + 12) % 12]}${Math.floor(rounded / 12) - 1}`;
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

/**
 * Names the chord a set of sounding pitches forms, weighting each pitch class by how long it sounds.
 * Returns e.g. "Am", "G7", "C5", a single note name for one pitch class, "-" for silence and "?" when nothing fits.
 * bass is the lowest sounding MIDI note; it breaks ties between roots and is shown as a slash chord when it differs.
 */
export function nameChord(weights: ArrayLike<number>, bass: number | null, flats = false): string {
  const names = flats ? FLAT_NAMES : SHARP_NAMES;
  let total = 0;
  for (let pc = 0; pc < 12; pc++) total += weights[pc];
  if (total <= 0) return '-';
  // Passing tones should not rename the harmony: keep what sounds for a meaningful share of the bar.
  const present: number[] = [];
  for (let pc = 0; pc < 12; pc++) if (weights[pc] / total >= CHORD_TONE_SHARE) present.push(pc);
  if (present.length === 1) return names[present[0]];
  const bassClass = bass === null ? null : ((Math.round(bass) % 12) + 12) % 12;
  let best: { score: number; name: string } | null = null;
  for (const root of present) {
    const intervals = new Set(present.map(pc => (pc - root + 12) % 12));
    for (const [suffix, required, optional] of CHORDS) {
      if (!required.every(interval => intervals.has(interval))) continue;
      if (optional.includes(7) && !intervals.has(7) && root !== bassClass) continue;
      // Ascending order keeps the floating-point sum, and with it every tie between equal readings, as before.
      const shape = [...required, ...optional.filter(interval => intervals.has(interval))].sort((a, b) => a - b);
      const covered = shape.reduce((sum, interval) => sum + weights[(root + interval) % 12], 0) / total;
      const extra = intervals.size - shape.length;
      // Prefer chords that explain most of what sounds, with few leftover notes, rooted on the bass.
      const score = covered * 10 + shape.length - extra * 1.5 + (root === bassClass ? 2 : 0);
      if (!best || score > best.score) best = { score, name: `${names[root]}${suffix}${bassClass !== null && bassClass !== root && shape.includes((bassClass - root + 12) % 12) ? `/${names[bassClass]}` : ''}` };
    }
  }
  return best?.name ?? '?';
}
