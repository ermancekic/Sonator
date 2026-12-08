// Browser-safe analysis of a song: what the notes say (harmony, key, clashes, density, the plan, the critic) joined with
// what the render says (energy per bar, level and spectrum per track, audibility, the loop seam). Text an agent can
// reason about without hearing.
import { gainToDb, round } from './dsp/math.js';
import { critique } from './critic.js';
import { estimateKey, keyFit, lowestNote, RELATIVE_MARGIN, scaleShare, shareNotes, tonicCues } from './key-estimate.js';
import { barRanges } from './music.js';
import { hasPitch } from './patch.js';
import { chordTimeline, flattenTrack, metre, ticksPerBar, type ChordSpan, type TimelineNote } from './timeline.js';
import { CHORD_TONE_SHARE, keySpelling, nameChord, noteName, parseChord, parseNote, pitchClass, romanNumeral, scalePitchClasses, type ParsedChord } from './theory.js';
import { PPQ, type AnalysisReport, type Issue, type MusicDocument, type PlanReport, type SongKey, type SynthTrack, type Track, type TrackStats } from './types.js';

export interface StemLevel { id: string; peakDb: number; rmsDb: number; centroidHz: number; bandsDb: number[]; activeRmsDb?: number; sharpness?: number | null }
/** The render around the loop seam as it plays when looping: `at` is the frame where the loop jumps back. */
export interface SeamAudio { left: Float32Array; right: Float32Array; at: number }
export interface SongExtras {
  seam?: SeamAudio;
  audibility?: { id: string; audibilityPct: number; maskedBy: string | null }[];
}
type MusicReport = NonNullable<AnalysisReport['music']>;

const MAX_LISTED = 24;

/** Tracks whose notes carry harmony: synths with a tonal oscillator. Drums and noise textures only add colour. */
const tonal = (track: Track): track is SynthTrack => track.kind === 'synth' && hasPitch(track.patch);

/** What sounds between two ticks: a weight per pitch class, the bass note (lowestNote), and how many classes carry weight. */
function soundWindow(notes: TimelineNote[], from: number, to: number) {
  const inside = notes.filter(note => note.start < to && note.start + note.length > from);
  const weights = new Float64Array(12);
  for (const note of inside) weights[note.pitch % 12] += (Math.min(note.start + note.length, to) - Math.max(note.start, from)) * (0.5 + note.velocity / 254);
  const bass = lowestNote(inside, from, to);
  let total = 0, classes = 0;
  for (const weight of weights) total += weight;
  for (const weight of weights) if (total > 0 && weight / total >= CHORD_TONE_SHARE) classes++;
  return { weights, bass, total, classes };
}

/** The pitched notes of all audible tracks, as they sound. */
const harmonyNotes = (doc: MusicDocument, spans: ChordSpan[]) => doc.tracks.filter(track => !track.muted && tonal(track)).flatMap(track => flattenTrack(doc, track, spans));

/**
 * Where a bar may hold a second chord, in ticks from the bar line: on a whole pulse of the metre (a dotted quarter in
 * 6/8, 9/8 and 12/8), in the middle of even metres and on both pulses next to the middle of odd ones (2+1 and 1+2 in
 * 3/4, 3+2 and 2+3 in 5/4).
 */
function barSplits(doc: MusicDocument): number[] {
  const { pulses, pulseTicks } = metre(doc);
  if (pulses < 2) return [];
  return pulses % 2 === 0 ? [pulses / 2 * pulseTicks] : [Math.ceil(pulses / 2) * pulseTicks, Math.floor(pulses / 2) * pulseTicks];
}

/** The chord of every bar, from the notes of all audible pitched tracks weighted by how long they sound in the bar. */
export function chordsPerBar(doc: MusicDocument): string[] {
  const barTicks = ticksPerBar(doc);
  const spelling = keySpelling(doc.key.tonic, doc.key.scale);
  const spans = chordTimeline(doc);
  const notes = harmonyNotes(doc, spans);
  const window = (from: number, to: number) => {
    const sound = soundWindow(notes, from, to);
    let mask = 0;
    for (let pc = 0; pc < 12; pc++) if (sound.total > 0 && sound.weights[pc] / sound.total >= CHORD_TONE_SHARE) mask |= 1 << pc;
    const name = nameChord(sound.weights, sound.bass, spelling);
    return { name, classes: sound.classes, mask, chord: parseChord(name) };
  };
  type Part = ReturnType<typeof window>;
  // A part names a clear chord when two or more pitch classes form one: a triad or more, or a dyad (a power chord, a
  // third). A lone note or a cluster says too little.
  const clear = (part: Part) => part.classes >= 2 && part.chord !== null;
  // Two parts are different chords when they sound other pitch classes and change the root or the third, or when the
  // bass moves to a tone outside the other part's chord (A to G under Asus4). A bass walking between the chord's own
  // tones (root-root-fifth-octave under Am) does not change the chord, nor does a colour tone that comes and goes (C,
  // then Cmaj9 over the same bass).
  const tones = (chord: ParsedChord) => new Set(chord.intervals.map(interval => (chord.root + interval) % 12));
  const differ = (a: Part, b: Part) => {
    const x = a.chord!, y = b.chord!;
    return a.mask !== b.mask && (x.root !== y.root || x.third !== y.third || !tones(x).has(y.bass) || !tones(y).has(x.bass));
  };
  const splits = barSplits(doc);
  return Array.from({ length: doc.bars }, (_, bar) => {
    const from = bar * barTicks, to = from + barTicks;
    // With a chord track, read the harmony between the planned changes inside the bar.
    const cuts = spans.map(span => span.start).filter(start => start > from && start < to);
    if (cuts.length) {
      const edges = [from, ...cuts, to];
      const names = edges.slice(1).map((end, index) => window(edges[index], end).name).filter((name, index, all) => index === 0 || name !== all[index - 1]);
      return names.join(' ');
    }
    // Harmony often moves inside a bar, on a beat. Name both parts when each is a clear chord and they differ; of two
    // such splits (3/4, 5/4) the one whose parts sound fewer pitch classes, since a part that straddles the change
    // mixes two chords. Otherwise the bar is named as a whole.
    let best: { text: string; classes: number } | null = null;
    for (const split of splits) {
      const a = window(from, from + split), b = window(from + split, to);
      if (clear(a) && clear(b) && differ(a, b) && (!best || a.classes + b.classes < best.classes)) best = { text: `${a.name} ${b.name}`, classes: a.classes + b.classes };
    }
    return best?.text ?? window(from, to).name;
  });
}

/**
 * Whether what sounds plays the planned chord: its root carries weight, its chord tones carry most of what sounds, no
 * opposite tone outweighs a planned one (the major against the minor third, the major against the minor seventh, the
 * perfect against the diminished or augmented fifth), and a slash chord has its bass note lowest.
 */
function playsChord(sound: ReturnType<typeof soundWindow>, chord: ParsedChord): boolean {
  if (sound.total <= 0) return true;
  const share = (pc: number) => sound.weights[((pc % 12) + 12) % 12] / sound.total;
  const tones = new Set(chord.intervals.map(interval => (chord.root + interval) % 12));
  let covered = 0;
  for (const pc of tones) covered += share(pc);
  if (share(chord.root) < 0.08 && share(chord.bass) < 0.08) return false;
  // A tone the chord itself holds never stands against it: the #9 of C7#9 is a minor third.
  const outweighed = (planned: number, opposites: number[]) => opposites.some(interval => {
    const other = share(chord.root + interval);
    return !tones.has((chord.root + interval) % 12) && other > share(chord.root + planned) && other >= CHORD_TONE_SHARE;
  });
  if ((chord.third === 3 || chord.third === 4) && outweighed(chord.third, [7 - chord.third])) return false;
  if ((chord.seventh === 10 || chord.seventh === 11) && outweighed(chord.seventh, [21 - chord.seventh])) return false;
  if (chord.fifth !== null && outweighed(chord.fifth, [6, 7, 8].filter(fifth => fifth !== chord.fifth))) return false;
  if (chord.bass !== chord.root && sound.bass !== null && sound.bass % 12 !== chord.bass) return false;
  return covered >= 0.55;
}

/** Where the song departs from its plan: chords that are not played, the level of every section, registers left. */
function planReport(doc: MusicDocument, spans: ChordSpan[], timelines: Map<string, TimelineNote[]>, energyDb: number[]): { plan: PlanReport; issues: Issue[]; flagged: number[] } {
  const issues: Issue[] = [];
  const spelling = keySpelling(doc.key.tonic, doc.key.scale);
  const notes = harmonyNotes(doc, spans);
  const chords: PlanReport['chords'] = [];
  for (const span of spans) {
    if (!span.chord) continue;
    const sound = soundWindow(notes, span.start, span.end);
    if (sound.total <= 0 || playsChord(sound, span.chord)) continue;
    chords.push({ bar: span.bar, beat: span.beat, planned: span.symbol === span.chord.name ? span.symbol : `${span.symbol} (${span.chord.name})`, heard: nameChord(sound.weights, sound.bass, spelling) });
  }
  const sections = (doc.plan?.sections ?? []).map(section => {
    const values = energyDb.slice(section.from - 1, section.to).filter(db => db > -150);
    // Average the power, not the decibels.
    const level = values.length ? 10 * Math.log10(values.reduce((sum, db) => sum + 10 ** (db / 10), 0) / values.length) : -200;
    return { name: section.name, from: section.from, to: section.to, ...(section.energy !== undefined ? { energy: section.energy } : {}), energyDb: round(level, 1) };
  });
  const contradictions: string[] = [];
  for (const a of sections) for (const b of sections) {
    if (a.energy === undefined || b.energy === undefined || a.energy >= b.energy) continue;
    if (a.energyDb >= b.energyDb - 0.5) contradictions.push(`${b.name} (energy ${b.energy}, ${b.energyDb} dB) is not at least 0.5 dB louder than ${a.name} (energy ${a.energy}, ${a.energyDb} dB)`);
  }
  if (contradictions.length) issues.push({ code: 'PLAN_ENERGY', severity: 'warning', message: `The levels do not follow the planned energy: ${contradictions.slice(0, 3).join('; ')}. Add or remove parts, raise velocities or automate the volume.` });
  const registers: PlanReport['registers'] = [];
  for (const role of doc.plan?.roles ?? []) {
    const low = role.low ? parseNote(role.low) : null, high = role.high ? parseNote(role.high) : null;
    const track = timelines.get(role.trackId);
    if ((low === null && high === null) || !track?.length) continue;
    const outside = track.filter(note => (low !== null && note.pitch < low) || (high !== null && note.pitch > high));
    if (!outside.length) continue;
    const pitches = track.map(note => note.pitch);
    registers.push({
      trackId: role.trackId, role: role.role, planned: [role.low ?? '', role.high ?? ''],
      actual: [noteName(Math.min(...pitches), spelling), noteName(Math.max(...pitches), spelling)], outside: outside.length,
    });
  }
  const plannedText = ([low, high]: [string, string]) => low && high ? `${low}-${high}` : low ? `from ${low}` : `up to ${high}`;
  if (registers.length) issues.push({ code: 'PLAN_REGISTER', severity: 'warning', message: `Tracks leave their planned register: ${registers.map(entry => `${entry.trackId} plays ${entry.actual.join('-')} (plan ${plannedText(entry.planned)}, ${entry.outside} notes outside)`).join('; ')}.` });
  if (chords.length) issues.push({ code: 'PLAN_CHORD', severity: 'warning', message: `${chords.length} planned chord(s) are not what the notes play, the first in bar ${chords[0].bar} (${chords[0].planned}, heard ${chords[0].heard}). Fix the notes, or the chord track if the plan changed.` });
  const flagged = chords.map(entry => entry.bar);
  return { plan: { chords: chords.slice(0, MAX_LISTED), sections, registers }, issues, flagged };
}

/** Fewer pitched notes, or fewer pitch classes with 3 % of the sound or more, say too little about a key. */
const KEY_MIN_NOTES = 16, KEY_MIN_CLASSES = 5;
/** How much better another key's profile must fit the notes before the set key counts as wrong. */
const KEY_MARGIN = 0.15;

/**
 * KEY_MISMATCH when the set key clearly loses against the key the notes suggest (estimateKey). Keys with the same notes
 * (relative major and minor, modes of one scale) differ only in their tonic, so there the cues decide: the suggested
 * tonic has some, the set one none (an A minor song set to C major). Other keys must fit clearly worse, a mode measured
 * against its own scale. No warning when the suggested key's scale holds fewer of the notes, or when the set tonic has
 * more cues.
 */
function keyMismatch(key: SongKey, notes: TimelineNote[], barTicks: number): Issue | null {
  const estimate = estimateKey(notes, barTicks), tonic = pitchClass(key.tonic);
  if (!estimate || tonic === null || notes.length < KEY_MIN_NOTES) return null;
  const total = estimate.weights.reduce((sum, weight) => sum + weight, 0);
  if (estimate.weights.filter(weight => weight >= total * 0.03).length < KEY_MIN_CLASSES) return null;
  const suggested = pitchClass(estimate.key.tonic)!;
  if (suggested === tonic && estimate.key.scale === key.scale) return null;
  const fit = keyFit(estimate.weights, key), share = scaleShare(estimate.weights, key);
  if (fit === null || share === null || scaleShare(estimate.weights, estimate.key)! < share - 0.02) return null;
  const own = tonicCues(estimate, tonic), other = tonicCues(estimate, suggested);
  if (own > other) return null;
  const named = `${estimate.key.tonic} ${estimate.key.scale}`, set = `${key.tonic} ${key.scale}`;
  const advice = `If the song is in ${named}, set that key with song_settings (Roman numerals and note names follow it)`;
  if (shareNotes(key, estimate.key)) {
    if (other < 2 || own > 0 || fit - estimate.fit >= RELATIVE_MARGIN) return null;
    const bars = [estimate.opening.includes(suggested) ? 'the first' : '', estimate.ending.includes(suggested) ? 'the last' : ''].filter(Boolean);
    const evidence = [
      bars.length ? `${bars.join(' and ')} bar ${bars.length > 1 ? 'have' : 'has'} ${estimate.key.tonic} in the bass or as the chord root` : '',
      estimate.cadences.includes(suggested) ? `a dominant seventh resolves to ${estimate.key.tonic}` : '',
    ].filter(Boolean).join(', and ');
    return { code: 'KEY_MISMATCH', severity: 'warning', message: `The notes sound like ${named}, not the set key ${set}: the two share their notes, but ${evidence}, while neither the first nor the last bar nor a cadence rests on ${key.tonic}. ${advice}; if ${set} is meant, start or end on ${key.tonic}.` };
  }
  if (estimate.fit - fit < KEY_MARGIN) return null;
  return { code: 'KEY_MISMATCH', severity: 'warning', message: `The notes fit ${named} clearly better than the set key ${set}: how long each pitch class sounds correlates ${round(estimate.fit, 2)} with the key profile of ${named} and ${round(fit, 2)} with ${set}. ${advice}; otherwise check the notes outside ${set}.` };
}

function polyphony(notes: TimelineNote[]): number {
  const edges: [number, number][] = [];
  for (const note of notes) { edges.push([note.start, 1], [note.start + note.length, -1]); }
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0, max = 0;
  for (const [, change] of edges) { current += change; if (current > max) max = current; }
  return max;
}

/** RMS level in dB of a window of a stereo signal. */
function windowDb(left: Float32Array, right: Float32Array, from: number, frames: number): number {
  let sum = 0, count = 0;
  for (let i = Math.max(0, from); i < Math.min(left.length, from + frames); i++) { sum += (left[i] * left[i] + right[i] * right[i]) * 0.5; count++; }
  return Math.max(-90, gainToDb(Math.sqrt(sum / Math.max(1, count))));
}

/** The loop seam as it plays: the level step, how big the song's own steps between bars are, and whether it clicks. */
function measureSeam(doc: MusicDocument, mix: { left: Float32Array; right: Float32Array; sampleRate: number }, framesPerBar: number, seam?: SeamAudio): NonNullable<MusicReport['loopSeam']> {
  const window = Math.round(0.03 * mix.sampleRate);
  const steps: number[] = [];
  // The steps between neighbouring bars inside the loop region: what the music itself already does.
  for (let bar = doc.loop!.from; bar < doc.loop!.to; bar++) {
    const at = Math.round(bar * framesPerBar);
    const before = windowDb(mix.left, mix.right, at - window, window), after = windowDb(mix.left, mix.right, at, window);
    if (before > -60 || after > -60) steps.push(Math.abs(after - before));
  }
  steps.sort((a, b) => a - b);
  const typicalJumpDb = steps.length ? round(steps[Math.floor(steps.length / 2)], 1) : 0;
  const largest = steps.length ? steps[steps.length - 1] : 0;
  let jumpDb: number, before: number, clickDb = 0;
  if (seam) {
    before = windowDb(seam.left, seam.right, seam.at - window, window);
    jumpDb = round(windowDb(seam.left, seam.right, seam.at, window) - before, 1);
    // A click is a sample step at the seam bigger than every step of the music around it (attacks of notes included).
    const step = (i: number) => Math.max(Math.abs(seam.left[i] - seam.left[i - 1]), Math.abs(seam.right[i] - seam.right[i - 1]));
    let around = 0;
    for (let i = Math.max(1, seam.at - window * 3); i < Math.min(seam.left.length, seam.at + window * 3); i++) if (Math.abs(i - seam.at) > 8) around = Math.max(around, step(i));
    let atSeam = 0;
    for (let i = Math.max(1, seam.at - 2); i <= Math.min(seam.left.length - 1, seam.at + 2); i++) atSeam = Math.max(atSeam, step(i));
    clickDb = around > 1e-6 && atSeam > 0.02 ? round(Math.max(0, gainToDb(atSeam / around)), 1) : 0;
  } else {
    const start = Math.round((doc.loop!.from - 1) * framesPerBar), end = Math.min(mix.left.length, Math.round(doc.loop!.to * framesPerBar));
    before = windowDb(mix.left, mix.right, end - window, window);
    jumpDb = round(windowDb(mix.left, mix.right, start, window) - before, 1);
  }
  // A seam is fine when it does not click and its step is no bigger than the loop's own biggest steps between bars
  // (at least 9 dB, never more than 18 dB).
  const ok = clickDb < 6 && (before < -50 || Math.abs(jumpDb) <= Math.max(9, Math.min(18, largest + 3)));
  return { jumpDb, ok, typicalJumpDb, clickDb };
}

/** The music part of an analysis report, plus the issues it implies. Energy and levels are measured on the render. */
export function analyzeSong(doc: MusicDocument, mix: { left: Float32Array; right: Float32Array; sampleRate: number }, stems: StemLevel[], extras: SongExtras = {}): { music: MusicReport; issues: Issue[]; flagged: number[] } {
  const barTicks = ticksPerBar(doc);
  const spelling = keySpelling(doc.key.tonic, doc.key.scale);
  const framesPerBar = 60 / doc.bpm * 4 * doc.timeSignature[0] / doc.timeSignature[1] * mix.sampleRate;
  const issues: Issue[] = [];
  const spans = chordTimeline(doc);

  const energyDb: number[] = [];
  for (let bar = 0; bar < doc.bars; bar++) {
    const begin = Math.round(bar * framesPerBar), end = Math.min(mix.left.length, Math.round((bar + 1) * framesPerBar));
    let sum = 0;
    for (let i = begin; i < end; i++) sum += (mix.left[i] * mix.left[i] + mix.right[i] * mix.right[i]) * 0.5;
    energyDb.push(round(gainToDb(Math.sqrt(sum / Math.max(1, end - begin))), 1));
  }

  const scale = scalePitchClasses(doc.key.tonic, doc.key.scale);
  // A minor key also uses the raised sixth and the leading tone of melodic and harmonic minor (F# and G# in A minor).
  const tonicClass = pitchClass(doc.key.tonic);
  if (scale && tonicClass !== null && doc.key.scale === 'minor') { scale.add((tonicClass + 9) % 12); scale.add((tonicClass + 11) % 12); }
  const audible = doc.tracks.filter(track => !track.muted);
  const timelines = new Map(audible.map(track => [track.id, flattenTrack(doc, track, spans)]));
  let inKey = 0, pitched = 0;
  const outOfKey: MusicReport['outOfKey'] = [];
  for (const track of audible) {
    if (!tonal(track)) continue;
    for (const note of timelines.get(track.id)!) {
      pitched++;
      if (!scale || scale.has(note.pitch % 12)) inKey++;
      else if (outOfKey.length < MAX_LISTED) outOfKey.push({ trackId: track.id, bar: note.bar, note: noteName(note.pitch, spelling) });
    }
  }
  const inKeyPct = pitched ? Math.round(inKey / pitched * 100) : 100;

  // Sustained semitone clashes between different tracks: the most common unintended dissonance. A beat is the dotted
  // pulse in compound metres (both pulses of 6/8, not its weak third eighth), elsewhere the note value but at least a
  // quarter.
  const clashes: MusicReport['clashes'] = [];
  const synths = audible.filter(tonal);
  const { compound, pulseTicks } = metre(doc);
  const beatGrid = compound ? pulseTicks : Math.max(PPQ * 4 / doc.timeSignature[1], PPQ);
  for (let a = 0; a < synths.length && clashes.length < MAX_LISTED; a++) {
    for (let b = a + 1; b < synths.length && clashes.length < MAX_LISTED; b++) {
      const first = timelines.get(synths[a].id)!, second = timelines.get(synths[b].id)!;
      let from = 0;
      for (const note of first) {
        while (from < second.length && second[from].start + second[from].length <= note.start) from++;
        for (let i = from; i < second.length && second[i].start < note.start + note.length; i++) {
          const other = second[i];
          const distance = Math.abs(note.pitch - other.pitch);
          if (distance % 12 !== 1) continue;  // A minor second or minor ninth at any octave
          const overlap = Math.min(note.start + note.length, other.start + other.length) - Math.max(note.start, other.start);
          const at = Math.max(note.start, other.start);
          // Sustained (a quarter or more), or accented (begins on a beat and lasts an eighth); unaccented short passing tones pass.
          if (overlap < PPQ && !(overlap >= PPQ / 2 && (at % barTicks) % beatGrid === 0)) continue;
          if (clashes.length < MAX_LISTED) clashes.push({
            bar: Math.floor(at / barTicks) + 1, beat: round((at % barTicks) / (PPQ * 4 / doc.timeSignature[1]) + 1, 2),
            a: `${synths[a].id} ${noteName(note.pitch, spelling)}`, b: `${synths[b].id} ${noteName(other.pitch, spelling)}`, beats: round(overlap / PPQ, 2),
          });
        }
      }
    }
  }

  const levels = new Map(stems.map(stem => [stem.id, stem]));
  const tracks: TrackStats[] = audible.map(track => {
    const notes = timelines.get(track.id)!;
    const bars = [...new Set(notes.map(note => note.bar))];
    // A held note is active in every bar it sounds in, not only where it starts.
    const covered = new Set<number>();
    for (const note of notes) {
      const last = Math.min(doc.bars, Math.floor((note.start + Math.max(1, note.length) - 1) / barTicks) + 1);
      for (let bar = note.bar; bar <= last; bar++) covered.add(bar);
    }
    const pitches = notes.map(note => note.pitch);
    const level = levels.get(track.id);
    return {
      id: track.id, notes: notes.length,
      range: track.kind === 'synth' && notes.length ? [noteName(Math.min(...pitches), spelling), noteName(Math.max(...pitches), spelling)] : null,
      ...(track.kind === 'synth' && !tonal(track) ? { unpitched: true } : {}),
      density: bars.length ? round(notes.length / bars.length, 1) : 0,
      maxPolyphony: track.kind === 'synth' ? polyphony(notes) : 0,
      peakDb: level?.peakDb ?? -200, rmsDb: level?.rmsDb ?? -200, ...(level?.activeRmsDb !== undefined ? { activeRmsDb: level.activeRmsDb } : {}),
      centroidHz: level?.centroidHz ?? 0, bandsDb: level?.bandsDb ?? [],
      activeBars: barRanges([...covered]),
      ...(level?.sharpness !== undefined ? { sharpness: level.sharpness } : {}),
    };
  });

  const chords = chordsPerBar(doc);
  const romans = chords.map(name => name.split(' ').map(part => romanNumeral(part, doc.key)).join(' '));
  const loopSeam = doc.loop ? measureSeam(doc, mix, framesPerBar, extras.seam) : null;
  if (loopSeam && !loopSeam.ok) {
    issues.push(loopSeam.clickDb !== undefined && loopSeam.clickDb >= 6
      ? { code: 'LOOP_CLICK', severity: 'warning', message: `The loop seam clicks: where bar ${doc.loop!.to} jumps back to bar ${doc.loop!.from} the waveform steps ${loopSeam.clickDb} dB more than anywhere around it. Let notes end before the seam or soften attacks there.` }
      : { code: 'LOOP_SEAM', severity: 'warning', message: `The level jumps by ${loopSeam.jumpDb} dB where bar ${doc.loop!.to} loops back to bar ${doc.loop!.from}, more than the steps between bars inside the loop (median ${loopSeam.typicalJumpDb} dB). Let the last bar lead into the first, or end and start at a similar intensity.` });
  }

  if (pitched > 0 && inKeyPct < 85) issues.push({ code: 'OUT_OF_KEY', severity: 'warning', message: `${100 - inKeyPct} % of the notes lie outside ${doc.key.tonic} ${doc.key.scale}. Check outOfKey, or set the key the song is really in with song_settings.` });
  const keyIssue = keyMismatch(doc.key, synths.flatMap(track => timelines.get(track.id)!), barTicks);
  if (keyIssue) issues.push(keyIssue);
  if (clashes.length) issues.push({ code: 'CLASH', severity: 'warning', message: `${clashes.length}${clashes.length === MAX_LISTED ? '+' : ''} sustained semitone clash(es) between tracks, the first in bar ${clashes[0].bar} (${clashes[0].a} against ${clashes[0].b}). Keep them only if the dissonance is intended.` });
  const silent = energyDb.map((db, index) => db < -60 ? index + 1 : 0).filter(Boolean);
  const hasNotes = [...timelines.values()].some(notes => notes.length > 0);
  if (hasNotes && silent.length && silent.length < doc.bars) issues.push({ code: 'SILENT_BARS', severity: 'warning', message: `Bar(s) ${barRanges(silent)} are silent. Shorten the song with song_settings bars or fill them.` });
  const quiet = tracks.filter(track => track.notes > 0 && track.rmsDb < -45);
  for (const track of quiet) issues.push({ code: 'TRACK_QUIET', severity: 'warning', trackId: track.id, message: `Track ${track.id} plays ${track.notes} notes but reaches only ${track.rmsDb} dB RMS; it will hardly be heard. Raise its volume or check its patch.` });

  const music: MusicReport = { chords, romans, energyDb, inKeyPct, outOfKey, clashes, tracks, loopSeam };
  let flagged: number[] = [];
  if (spans.length || doc.plan) {
    const plan = planReport(doc, spans, timelines, energyDb);
    music.plan = plan.plan; issues.push(...plan.issues); flagged = plan.flagged;
  }
  const critic = critique({ doc, timelines, tonal, spans, stems, energyDb });
  music.critic = critic;
  if (extras.audibility) {
    music.audibility = extras.audibility;
    const roles = new Map((critic.metrics.roles as string).split(', ').filter(Boolean).map(entry => entry.split('=') as [string, string]));
    for (const entry of extras.audibility) {
      const role = roles.get(entry.id);
      if (!role || !['melody', 'counter', 'arp', 'bass'].includes(role) || entry.audibilityPct >= 25) continue;
      issues.push({ code: 'TRACK_MASKED', severity: 'warning', trackId: entry.id, message: `Track ${entry.id} (${role}) stays audible above the rest of the mix in only ${entry.audibilityPct} % of its sound${entry.maskedBy ? `; ${entry.maskedBy} covers it in the same bands` : ''}. Raise it, cut the masking track's band with set_inserts eq, or move one of them by an octave.` });
    }
  }
  for (const track of tracks) {
    if (track.sharpness !== undefined && track.sharpness !== null && track.sharpness > 3 && track.rmsDb > -40 && !track.unpitched && audible.find(entry => entry.id === track.id)?.kind === 'synth') {
      issues.push({ code: 'TRACK_HARSH', severity: 'warning', trackId: track.id, message: `Track ${track.id} measures ${track.sharpness} acum of sharpness, sharper than white noise; it is likely to sound harsh. Lower its filter cutoff, cut highs with set_inserts eq, or choose a softer waveform.` });
    }
  }
  return { music, issues, flagged };
}
