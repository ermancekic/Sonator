// Browser-safe analysis of a song: what the notes say (harmony, key, clashes, density, the plan, the critic) joined with
// what the render says (energy per bar, level and spectrum per track, audibility, the loop seam). Text an agent can
// reason about without hearing.
import { gainToDb, round } from './dsp/math.js';
import { critique } from './critic.js';
import { barRanges } from './music.js';
import { hasPitch } from './patch.js';
import { chordTimeline, flattenTrack, ticksPerBar, type ChordSpan, type TimelineNote } from './timeline.js';
import { CHORD_TONE_SHARE, keySpelling, nameChord, noteName, parseNote, pitchClass, romanNumeral, scalePitchClasses, type ParsedChord } from './theory.js';
import { PPQ, type AnalysisReport, type Issue, type MusicDocument, type PlanReport, type SynthTrack, type Track, type TrackStats } from './types.js';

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

/** What sounds between two ticks: a weight per pitch class, the bass note, and how many classes carry weight. */
function soundWindow(notes: TimelineNote[], from: number, to: number) {
  const weights = new Float64Array(12);
  const byPitch = new Map<number, { ticks: number; first: number }>();
  for (const note of notes) {
    const overlap = Math.min(note.start + note.length, to) - Math.max(note.start, from);
    if (overlap <= 0) continue;
    weights[note.pitch % 12] += overlap * (0.5 + note.velocity / 254);
    const entry = byPitch.get(note.pitch);
    if (entry) entry.ticks += overlap; else byPitch.set(note.pitch, { ticks: overlap, first: Math.max(note.start, from) });
  }
  // The bass is the lowest note sounding at each onset, counted until the next onset; ties go to the earlier
  // onset, then the lower pitch. A staccato bass under a held pad stays the bass; a passing low note does not rename it.
  let bass: number | null = null;
  const inside = notes.filter(note => note.start < to && note.start + note.length > from);
  const onsets = [...new Set(inside.map(note => Math.max(note.start, from)))].sort((a, b) => a - b);
  const bassTime = new Map<number, { ticks: number; first: number }>();
  onsets.forEach((at, index) => {
    let low: number | null = null;
    for (const note of inside) if (note.start <= at && note.start + note.length > at && (low === null || note.pitch < low)) low = note.pitch;
    if (low === null) return;
    const ticks = (onsets[index + 1] ?? to) - at, entry = bassTime.get(low);
    if (entry) entry.ticks += ticks; else bassTime.set(low, { ticks, first: at });
  });
  let longest = 0, first = Infinity;
  for (const [pitch, entry] of bassTime) {
    if (entry.ticks > longest || (entry.ticks === longest && (entry.first < first || (entry.first === first && pitch < bass!)))) { longest = entry.ticks; first = entry.first; bass = pitch; }
  }
  let total = 0, classes = 0;
  for (const weight of weights) total += weight;
  for (const weight of weights) if (total > 0 && weight / total >= CHORD_TONE_SHARE) classes++;
  return { weights, bass, total, classes };
}

/** The pitched notes of all audible tracks, as they sound. */
const harmonyNotes = (doc: MusicDocument, spans: ChordSpan[]) => doc.tracks.filter(track => !track.muted && tonal(track)).flatMap(track => flattenTrack(doc, track, spans));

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
    return { name: nameChord(sound.weights, sound.bass, spelling), classes: sound.classes, mask };
  };
  const halves = doc.timeSignature[0] % 2 === 0;
  return Array.from({ length: doc.bars }, (_, bar) => {
    const from = bar * barTicks, to = from + barTicks;
    // With a chord track, read the harmony between the planned changes inside the bar.
    const cuts = spans.map(span => span.start).filter(start => start > from && start < to);
    if (cuts.length) {
      const edges = [from, ...cuts, to];
      const names = edges.slice(1).map((end, index) => window(edges[index], end).name).filter((name, index, all) => index === 0 || name !== all[index - 1]);
      return names.join(' ');
    }
    const whole = window(from, to);
    if (!halves) return whole.name;
    // Harmony often moves twice a bar. Show both halves when each is a full chord of its own; a thin half (a bass
    // note, two melody notes) says too little, so the bar is then named as a whole. So is a bar whose halves sound the
    // same pitch classes: a bass walking between the chord's own tones (A to E under Asus4) does not change the chord.
    const a = window(from, from + barTicks / 2), b = window(from + barTicks / 2, to);
    return a.classes >= 3 && b.classes >= 3 && a.name !== b.name && a.mask !== b.mask ? `${a.name} ${b.name}` : whole.name;
  });
}

/**
 * Whether what sounds plays the planned chord: its root carries weight, its chord tones carry most of what sounds,
 * and the opposite third (major against minor) does not outweigh its own.
 */
function playsChord(sound: ReturnType<typeof soundWindow>, chord: ParsedChord): boolean {
  if (sound.total <= 0) return true;
  const share = (pc: number) => sound.weights[((pc % 12) + 12) % 12] / sound.total;
  const tones = new Set(chord.intervals.map(interval => (chord.root + interval) % 12));
  let covered = 0;
  for (const pc of tones) covered += share(pc);
  if (share(chord.root) < 0.08 && share(chord.bass) < 0.08) return false;
  if (chord.third === 3 || chord.third === 4) {
    const own = share(chord.root + chord.third), other = share(chord.root + (chord.third === 3 ? 4 : 3));
    if (other > own && other >= CHORD_TONE_SHARE) return false;
  }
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

  // Sustained semitone clashes between different tracks: the most common unintended dissonance.
  const clashes: MusicReport['clashes'] = [];
  const synths = audible.filter(tonal);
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
          // Sustained (a beat or more), or accented (begins on a beat and lasts an eighth); unaccented short passing tones pass.
          const beatLength = PPQ * 4 / doc.timeSignature[1];
          if (overlap < PPQ && !(overlap >= PPQ / 2 && (at % barTicks) % Math.max(beatLength, PPQ) === 0)) continue;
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
