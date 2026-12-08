// Browser-safe. The song timeline: the chord track as tick ranges, every note where and how it sounds, and automation
// values. A leaf module (types and theory only), so the renderer can use it without importing the engine.
import { PPQ, type Automation, type ChordSlot, type MusicDocument, type Note, type Pattern, type Track } from './types.js';
import { followPitch, followShifts, parseChord, tonicChord, type ParsedChord } from './theory.js';

export const ticksPerBar = (doc: Pick<MusicDocument, 'timeSignature'>) => PPQ * 4 * doc.timeSignature[0] / doc.timeSignature[1];
export const beatTicks = (doc: Pick<MusicDocument, 'timeSignature'>) => PPQ * 4 / doc.timeSignature[1];

/**
 * The pulse a bar is felt in. Compound metres (6, 9 or 12 eighths or sixteenths) group their notes in threes: 6/8 has two
 * dotted-quarter pulses, 9/16 three dotted eighths. Every other metre pulses on its note value (3/8 and 7/8 on eighths,
 * 6/4 on quarters). The analysis splits bars, the critic weighs beats and the MIDI file clicks on these pulses.
 */
export function metre(doc: Pick<MusicDocument, 'timeSignature'>): { compound: boolean; pulses: number; pulseTicks: number } {
  const [count, unit] = doc.timeSignature;
  const compound = count > 3 && count % 3 === 0 && (unit === 8 || unit === 16);
  return { compound, pulses: compound ? count / 3 : count, pulseTicks: PPQ * 4 / unit * (compound ? 3 : 1) };
}

/** plan is optional: its roles name the bass track, which plays the slash notes of slash chords. */
export type TimelineDoc = Pick<MusicDocument, 'timeSignature' | 'bars' | 'key' | 'chords' | 'plan'>;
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

/** The index of the span sounding at a tick, or -1 before the first chord and after the end. */
function spanIndex(spans: ChordSpan[], tick: number): number {
  let low = 0, high = spans.length - 1, found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (spans[mid].start <= tick) { found = mid; low = mid + 1; } else high = mid - 1;
  }
  return found >= 0 && tick < spans[found].end ? found : -1;
}

/** The chord sounding at a tick, or null before the first chord. */
export function chordAt(spans: ChordSpan[], tick: number): ChordSpan | null {
  const index = spanIndex(spans, tick);
  return index >= 0 ? spans[index] : null;
}

/** How early a note may start before a chord change and still belong to the new chord: an eighth note. */
const PUSH_TICKS = PPQ / 2;

/**
 * The index of the span a following note plays against: the chord at its start, or the next chord when the note is
 * pushed. A pushed note starts at most an eighth before the change and sounds at least as long after it as before, so
 * an anticipation tied over the bar line takes the new chord, while a note that only rings a few ticks over the line
 * (played timing, a long gate) keeps its own. A note struck together with its chord is never pushed, however short
 * that chord.
 */
function followedSpan(spans: ChordSpan[], start: number, length: number): number {
  const index = spanIndex(spans, start);
  const next = index >= 0 ? index + 1 : spans.length && start < spans[0].start ? 0 : -1;
  if (next < 0 || next >= spans.length || !spans[next].chord || (index >= 0 && spans[index].start === start)) return index;
  const change = spans[next].start;
  return change - start <= PUSH_TICKS && start + length - change >= change - start ? next : index;
}

/** The chord a following pattern is written against: its chordRef, or the tonic chord of the key. */
export const referenceChord = (doc: Pick<MusicDocument, 'key'>, pattern: Pick<Pattern, 'chordRef'>): ParsedChord =>
  (pattern.chordRef ? parseChord(pattern.chordRef, doc.key) : null) ?? tonicChord(doc.key);

export interface TimelineNote extends Note { bar: number; patternId: string }

/**
 * Every note of a track at its absolute tick on the song timeline, in playing order, as it sounds: clip transpositions
 * applied and following patterns moved onto the chord sounding at each note's start, or onto the next chord for a
 * pushed note. The root shift keeps its register from chord to chord (followShifts), and the track the plan names as
 * bass plays the slash note of slash chords where its pattern plays the root. bar is 1-based.
 */
export function flattenTrack(doc: TimelineDoc, track: Track, spans: ChordSpan[] = chordTimeline(doc)): TimelineNote[] {
  const barTicks = ticksPerBar(doc);
  const patterns = new Map(track.patterns.map(pattern => [pattern.id, pattern]));
  const bass = !!doc.plan?.roles.some(role => role.trackId === track.id && role.role === 'bass');
  const shiftsOf = new Map<string, (number | null)[]>();
  const notes: TimelineNote[] = [];
  for (const clip of track.clips) {
    const pattern = patterns.get(clip.patternId);
    if (!pattern) continue;
    const offset = (clip.bar - 1) * barTicks, window = pattern.bars * barTicks;
    const follow = track.kind === 'synth' && pattern.follow && spans.length ? pattern.follow : null;
    const reference = follow ? referenceChord(doc, pattern) : null;
    // The shifts chain along the whole chord track, whatever bars the clip covers, so they are worked out once per pattern.
    let shifts = shiftsOf.get(pattern.id);
    if (reference && !shifts) shiftsOf.set(pattern.id, shifts = followShifts(reference, spans.map(span => span.chord)));
    const transpose = track.kind === 'synth' ? clip.transpose ?? 0 : 0;
    for (const note of pattern.notes) {
      if (note.start >= window) continue;
      const start = offset + note.start;
      let pitch = note.pitch;
      if (follow && reference && shifts) {
        const index = followedSpan(spans, start, note.length);
        const chord = index >= 0 ? spans[index].chord : null;
        if (chord) pitch = followPitch(pitch, reference, chord, follow, doc.key, { shift: shifts[index] ?? undefined, bass });
      }
      pitch += transpose;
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
