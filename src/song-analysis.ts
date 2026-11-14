// Browser-safe analysis of a song: what the notes say (harmony, key, clashes, density) joined with what the render
// says (energy per bar, level and spectrum per track, the loop seam). Text an agent can reason about without hearing.
import { gainToDb, round } from './dsp/math.js';
import { barRanges, flattenTrack, ticksPerBar, type TimelineNote } from './music.js';
import { hasPitch } from './patch.js';
import { CHORD_TONE_SHARE, nameChord, noteName, scalePitchClasses, usesFlats } from './theory.js';
import { PPQ, type AnalysisReport, type Issue, type MusicDocument, type SynthTrack, type Track, type TrackStats } from './types.js';

export interface StemLevel { id: string; peakDb: number; rmsDb: number; centroidHz: number; bandsDb: number[] }
type MusicReport = NonNullable<AnalysisReport['music']>;

const MAX_LISTED = 24;

/** Tracks whose notes carry harmony: synths with a tonal oscillator. Drums and noise textures only add colour. */
const tonal = (track: Track): track is SynthTrack => track.kind === 'synth' && hasPitch(track.patch);

/** The chord of every bar, from the notes of all audible pitched tracks weighted by how long they sound in the bar. */
export function chordsPerBar(doc: MusicDocument): string[] {
  const barTicks = ticksPerBar(doc);
  const flats = usesFlats(doc.key.tonic, doc.key.scale);
  const notes = doc.tracks.filter(track => !track.muted && tonal(track)).flatMap(track => flattenTrack(doc, track));
  // What sounds between two ticks: a weight per pitch class, and per pitch how long it sounds and when it first starts.
  const window = (from: number, to: number) => {
    const weights = new Float64Array(12);
    const byPitch = new Map<number, { ticks: number; first: number }>();
    for (const note of notes) {
      const overlap = Math.min(note.start + note.length, to) - Math.max(note.start, from);
      if (overlap <= 0) continue;
      weights[note.pitch % 12] += overlap * (0.5 + note.velocity / 254);
      const entry = byPitch.get(note.pitch);
      if (entry) entry.ticks += overlap; else byPitch.set(note.pitch, { ticks: overlap, first: Math.max(note.start, from) });
    }
    // The bass is what sounds longest in the lowest octave (the earlier note on a tie), so a passing low note does
    // not rename the chord.
    let bass: number | null = null, longest = 0, first = Infinity;
    if (byPitch.size) {
      const floor = Math.min(...byPitch.keys());
      for (const [pitch, entry] of byPitch) {
        if (pitch >= floor + 12) continue;
        if (entry.ticks > longest || (entry.ticks === longest && entry.first < first)) { longest = entry.ticks; first = entry.first; bass = pitch; }
      }
    }
    let total = 0, classes = 0;
    for (const weight of weights) total += weight;
    for (const weight of weights) if (total > 0 && weight / total >= CHORD_TONE_SHARE) classes++;
    return { name: nameChord(weights, bass, flats), classes };
  };
  const halves = doc.timeSignature[0] % 2 === 0;
  return Array.from({ length: doc.bars }, (_, bar) => {
    const from = bar * barTicks, to = from + barTicks;
    const whole = window(from, to);
    if (!halves) return whole.name;
    // Harmony often moves twice a bar. Show both halves when each is a full chord of its own; a thin half (a bass
    // note, two melody notes) says too little, so the bar is then named as a whole.
    const a = window(from, from + barTicks / 2), b = window(from + barTicks / 2, to);
    return a.classes >= 3 && b.classes >= 3 && a.name !== b.name ? `${a.name} ${b.name}` : whole.name;
  });
}

function polyphony(notes: TimelineNote[]): number {
  const edges: [number, number][] = [];
  for (const note of notes) { edges.push([note.start, 1], [note.start + note.length, -1]); }
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0, max = 0;
  for (const [, change] of edges) { current += change; if (current > max) max = current; }
  return max;
}

/** The music part of an analysis report, plus the issues it implies. energy is measured on the rendered mix. */
export function analyzeSong(doc: MusicDocument, mix: { left: Float32Array; right: Float32Array; sampleRate: number }, stems: StemLevel[]): { music: MusicReport; issues: Issue[] } {
  const barTicks = ticksPerBar(doc);
  const flats = usesFlats(doc.key.tonic, doc.key.scale);
  const framesPerBar = 60 / doc.bpm * 4 * doc.timeSignature[0] / doc.timeSignature[1] * mix.sampleRate;
  const issues: Issue[] = [];

  const energyDb: number[] = [];
  for (let bar = 0; bar < doc.bars; bar++) {
    const begin = Math.round(bar * framesPerBar), end = Math.min(mix.left.length, Math.round((bar + 1) * framesPerBar));
    let sum = 0;
    for (let i = begin; i < end; i++) sum += (mix.left[i] * mix.left[i] + mix.right[i] * mix.right[i]) * 0.5;
    energyDb.push(round(gainToDb(Math.sqrt(sum / Math.max(1, end - begin))), 1));
  }

  const scale = scalePitchClasses(doc.key.tonic, doc.key.scale);
  const audible = doc.tracks.filter(track => !track.muted);
  const timelines = new Map(audible.map(track => [track.id, flattenTrack(doc, track)]));
  let inKey = 0, pitched = 0;
  const outOfKey: MusicReport['outOfKey'] = [];
  for (const track of audible) {
    if (!tonal(track)) continue;
    for (const note of timelines.get(track.id)!) {
      pitched++;
      if (!scale || scale.has(note.pitch % 12)) inKey++;
      else if (outOfKey.length < MAX_LISTED) outOfKey.push({ trackId: track.id, bar: note.bar, note: noteName(note.pitch, flats) });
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
          if (distance !== 1 && distance !== 13) continue;
          const overlap = Math.min(note.start + note.length, other.start + other.length) - Math.max(note.start, other.start);
          if (overlap < PPQ / 2) continue;
          const at = Math.max(note.start, other.start);
          if (clashes.length < MAX_LISTED) clashes.push({
            bar: Math.floor(at / barTicks) + 1, beat: round((at % barTicks) / (PPQ * 4 / doc.timeSignature[1]) + 1, 2),
            a: `${synths[a].id} ${noteName(note.pitch, flats)}`, b: `${synths[b].id} ${noteName(other.pitch, flats)}`, beats: round(overlap / PPQ, 2),
          });
        }
      }
    }
  }

  const levels = new Map(stems.map(stem => [stem.id, stem]));
  const tracks: TrackStats[] = audible.map(track => {
    const notes = timelines.get(track.id)!;
    const bars = [...new Set(notes.map(note => note.bar))];
    const pitches = notes.map(note => note.pitch);
    const level = levels.get(track.id);
    return {
      id: track.id, notes: notes.length,
      range: track.kind === 'synth' && notes.length ? [noteName(Math.min(...pitches), flats), noteName(Math.max(...pitches), flats)] : null,
      ...(track.kind === 'synth' && !tonal(track) ? { unpitched: true } : {}),
      density: bars.length ? round(notes.length / bars.length, 1) : 0,
      maxPolyphony: track.kind === 'synth' ? polyphony(notes) : 0,
      peakDb: level?.peakDb ?? -200, rmsDb: level?.rmsDb ?? -200, centroidHz: level?.centroidHz ?? 0, bandsDb: level?.bandsDb ?? [],
      activeBars: barRanges(bars),
    };
  });

  let loopSeam: MusicReport['loopSeam'] = null;
  if (doc.loop) {
    const window = Math.round(0.03 * mix.sampleRate);
    const start = Math.round((doc.loop.from - 1) * framesPerBar), end = Math.min(mix.left.length, Math.round(doc.loop.to * framesPerBar));
    const level = (from: number) => {
      let sum = 0;
      for (let i = Math.max(0, from); i < Math.min(mix.left.length, from + window); i++) sum += (mix.left[i] * mix.left[i] + mix.right[i] * mix.right[i]) * 0.5;
      return gainToDb(Math.sqrt(sum / window));
    };
    const before = Math.max(-90, level(end - window)), after = Math.max(-90, level(start));
    const jumpDb = round(after - before, 1);
    loopSeam = { jumpDb, ok: Math.abs(jumpDb) <= 18 || before < -50 };
    if (!loopSeam.ok) issues.push({ code: 'LOOP_SEAM', severity: 'warning', message: `The level jumps by ${jumpDb} dB where bar ${doc.loop.to} loops back to bar ${doc.loop.from}. Let the last bar lead into the first, or end and start at a similar intensity.` });
  }

  if (pitched > 0 && inKeyPct < 85) issues.push({ code: 'OUT_OF_KEY', severity: 'warning', message: `${100 - inKeyPct} % of the notes lie outside ${doc.key.tonic} ${doc.key.scale}. Check outOfKey, or set the key the song is really in with song_settings.` });
  if (clashes.length) issues.push({ code: 'CLASH', severity: 'warning', message: `${clashes.length}${clashes.length === MAX_LISTED ? '+' : ''} sustained semitone clash(es) between tracks, the first in bar ${clashes[0].bar} (${clashes[0].a} against ${clashes[0].b}). Keep them only if the dissonance is intended.` });
  const silent = energyDb.map((db, index) => db < -60 ? index + 1 : 0).filter(Boolean);
  const hasNotes = [...timelines.values()].some(notes => notes.length > 0);
  if (hasNotes && silent.length && silent.length < doc.bars) issues.push({ code: 'SILENT_BARS', severity: 'warning', message: `Bar(s) ${barRanges(silent)} are silent. Shorten the song with song_settings bars or fill them.` });
  const quiet = tracks.filter(track => track.notes > 0 && track.rmsDb < -45);
  for (const track of quiet) issues.push({ code: 'TRACK_QUIET', severity: 'warning', trackId: track.id, message: `Track ${track.id} plays ${track.notes} notes but reaches only ${track.rmsDb} dB RMS; it will hardly be heard. Raise its volume or check its patch.` });

  return { music: { chords: chordsPerBar(doc), energyDb, inKeyPct, outOfKey, clashes, tracks, loopSeam }, issues };
}
