// Browser-safe. The song timeline: the chord track as tick ranges, every note where and how it sounds, and automation
// values. A leaf module (types and theory only), so the renderer can use it without importing the engine.
import { PPQ, type Automation, type ChordSlot, type MusicDocument, type Note, type Pattern, type Track } from './types.js';
import { followPitch, parseChord, tonicChord, type ParsedChord } from './theory.js';

export const ticksPerBar = (doc: Pick<MusicDocument, 'timeSignature'>) => PPQ * 4 * doc.timeSignature[0] / doc.timeSignature[1];
export const beatTicks = (doc: Pick<MusicDocument, 'timeSignature'>) => PPQ * 4 / doc.timeSignature[1];

export type TimelineDoc = Pick<MusicDocument, 'timeSignature' | 'bars' | 'key' | 'chords'>;
/** One chord of the chord track as a tick range; chord is null for "no chord". */
export interface ChordSpan { start: number; end: number; bar: number; beat: number; symbol: string; chord: ParsedChord | null }

export const slotTick = (doc: Pick<MusicDocument, 'timeSignature'>, slot: Pick<ChordSlot, 'bar' | 'beat'>) => Math.round((slot.bar - 1) * ticksPerBar(doc) + (slot.beat - 1) * beatTicks(doc));
export const sortSlots = (slots: ChordSlot[]) => slots.sort((a, b) => a.bar - b.bar || a.beat - b.beat);

/** The chord track as tick ranges: each chord lasts until the next one or the end of the song. */
export function chordTimeline(doc: TimelineDoc): ChordSpan[] {
  const slots = sortSlots([...(doc.chords ?? [])]);
  const end = doc.bars * ticksPerBar(doc);
  return slots.map((slot, index) => {
    const start = slotTick(doc, slot);
    const next = slots[index + 1];
    return { start, end: next ? slotTick(doc, next) : end, bar: slot.bar, beat: slot.beat, symbol: slot.symbol, chord: parseChord(slot.symbol, doc.key) };
  }).filter(span => span.end > span.start);
}

/** The chord sounding at a tick, or null before the first chord. */
export function chordAt(spans: ChordSpan[], tick: number): ChordSpan | null {
  let low = 0, high = spans.length - 1, found: ChordSpan | null = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (spans[mid].start <= tick) { found = spans[mid]; low = mid + 1; } else high = mid - 1;
  }
  return found && tick < found.end ? found : null;
}

/** The chord a following pattern is written against: its chordRef, or the tonic chord of the key. */
export const referenceChord = (doc: Pick<MusicDocument, 'key'>, pattern: Pick<Pattern, 'chordRef'>): ParsedChord =>
  (pattern.chordRef ? parseChord(pattern.chordRef, doc.key) : null) ?? tonicChord(doc.key);

export interface TimelineNote extends Note { bar: number; patternId: string }

/**
 * Every note of a track at its absolute tick on the song timeline, in playing order, as it sounds: clip transpositions
 * applied and following patterns moved onto the chord sounding at each note's start. bar is 1-based.
 */
export function flattenTrack(doc: TimelineDoc, track: Track, spans: ChordSpan[] = chordTimeline(doc)): TimelineNote[] {
  const barTicks = ticksPerBar(doc);
  const patterns = new Map(track.patterns.map(pattern => [pattern.id, pattern]));
  const notes: TimelineNote[] = [];
  for (const clip of track.clips) {
    const pattern = patterns.get(clip.patternId);
    if (!pattern) continue;
    const offset = (clip.bar - 1) * barTicks, window = pattern.bars * barTicks;
    const follow = track.kind === 'synth' && pattern.follow && spans.length ? pattern.follow : null;
    const reference = follow ? referenceChord(doc, pattern) : null;
    const shift = track.kind === 'synth' ? clip.transpose ?? 0 : 0;
    for (const note of pattern.notes) {
      if (note.start >= window) continue;
      const start = offset + note.start;
      let pitch = note.pitch;
      if (follow && reference) {
        const span = chordAt(spans, start);
        if (span?.chord) pitch = followPitch(pitch, reference, span.chord, follow, doc.key);
      }
      pitch += shift;
      // A note pushed out of the MIDI range by a chord or a transposition cannot sound.
      if (pitch < 0 || pitch > 127) continue;
      notes.push({ ...note, pitch, start, bar: Math.floor(start / barTicks) + 1, patternId: pattern.id });
    }
  }
  return notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/** The value of an automation lane at a song position in bars (1 = start of bar 1). Values hold before the first and after the last point. */
export function automationValue(lane: Automation, bar: number): number {
  const points = lane.points;
  if (!points.length) return 0;
  if (bar <= points[0].bar) return points[0].value;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (bar < b.bar) return lane.curve === 'step' || b.bar === a.bar ? a.value : a.value + (b.value - a.value) * (bar - a.bar) / (b.bar - a.bar);
  }
  return points[points.length - 1].value;
}
