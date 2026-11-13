// Browser-safe Standard MIDI File writer (format 1): one track for tempo and metre, then one per song track.
import { flattenTrack } from './music.js';
import { pitchClass } from './theory.js';
import { PPQ, type MusicDocument } from './types.js';

const vlq = (value: number): number[] => {
  const bytes = [value & 0x7f];
  for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
  return bytes;
};
const text = (value: string) => [...new TextEncoder().encode(value.slice(0, 120))];
const meta = (type: number, data: number[]) => [0xff, type, ...vlq(data.length), ...data];
const chunk = (id: string, data: number[]) => [...id].map(char => char.charCodeAt(0)).concat([(data.length >>> 24) & 255, (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255], data);

/** Channels 0-15 without 9, which General MIDI reserves for drums. */
const MELODIC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];
const MAJOR_FIFTHS: Record<number, number> = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: 6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };

/**
 * The song as a MIDI file: notes, tempo, time signature and key, without the synth sounds. Muted tracks are included
 * so the file holds the whole arrangement; swing is a playback setting and is not baked in.
 */
export function encodeMidi(doc: MusicDocument): Uint8Array {
  const microseconds = Math.round(60_000_000 / doc.bpm);
  const minor = ['minor', 'dorian', 'phrygian', 'locrian', 'harmonic-minor', 'melodic-minor', 'minor-pentatonic', 'blues'].includes(doc.key.scale);
  const tonic = pitchClass(doc.key.tonic) ?? 0;
  const fifths = MAJOR_FIFTHS[minor ? (tonic + 3) % 12 : tonic];
  const tracks: number[][] = [[
    0, ...meta(0x51, [(microseconds >>> 16) & 255, (microseconds >>> 8) & 255, microseconds & 255]),
    0, ...meta(0x58, [doc.timeSignature[0], Math.log2(doc.timeSignature[1]), 24, 8]),
    0, ...meta(0x59, [fifths & 255, minor ? 1 : 0]),
    0, ...meta(0x2f, []),
  ]];
  let melodic = 0;
  for (const track of doc.tracks) {
    const channel = track.kind === 'drums' ? 9 : MELODIC_CHANNELS[melodic++ % MELODIC_CHANNELS.length];
    const events: { tick: number; order: number; bytes: number[] }[] = [];
    for (const note of flattenTrack(doc, track)) {
      events.push({ tick: note.start, order: 1, bytes: [0x90 | channel, note.pitch, note.velocity] });
      events.push({ tick: note.start + note.length, order: 0, bytes: [0x80 | channel, note.pitch, 0] });
    }
    // At the same tick a note ends before the next one starts, so repeated notes retrigger.
    events.sort((a, b) => a.tick - b.tick || a.order - b.order || a.bytes[1] - b.bytes[1]);
    const data = [0, ...meta(0x03, text(track.name))];
    let last = 0;
    for (const event of events) { data.push(...vlq(event.tick - last), ...event.bytes); last = event.tick; }
    data.push(0, ...meta(0x2f, []));
    tracks.push(data);
  }
  return Uint8Array.from([...chunk('MThd', [0, 1, (tracks.length >>> 8) & 255, tracks.length & 255, (PPQ >>> 8) & 255, PPQ & 255]), ...tracks.flatMap(data => chunk('MTrk', data))]);
}
