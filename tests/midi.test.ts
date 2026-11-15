// MIDI export and import as a musician would check them: General MIDI programs, modes, ports, flam timing, one tempo
// and one time signature per song, pickups, light quantisation and the General MIDI drum map.
import { describe, expect, it } from 'vitest';
import { createDocument } from '../src/engine.js';
import { encodeMidi, parseMidi } from '../src/midi.js';
import { songFromMidi } from '../src/midi-import.js';
import { INSTRUMENTS } from '../src/presets.js';
import type { MusicDocument, Note } from '../src/types.js';

const song = (settings: Partial<Pick<MusicDocument, 'bpm' | 'key' | 'timeSignature'>>, tracks: { id: string; preset?: string; kind?: 'drums' }[]) =>
  createDocument({ kind: 'music', bpm: 120, key: { tonic: 'C', scale: 'major' }, bars: 2, ...settings, tracks }) as MusicDocument;
/** Places the notes on a track as one pattern from bar 1. */
const play = (doc: MusicDocument, trackId: string, notes: Note[], bars = 1) => {
  const track = doc.tracks.find(entry => entry.id === trackId)!;
  track.patterns.push({ id: 'A', name: 'A', bars, notes });
  track.clips.push({ bar: 1, patternId: 'A' });
  return doc;
};
const note = (start: number, length: number, pitch: number, extra: Partial<Note> = {}): Note => ({ start, length, pitch, velocity: 100, ...extra });
const roundTrip = (doc: MusicDocument) => songFromMidi(parseMidi(encodeMidi(doc)));
/** The bytes of every MTrk chunk of a file, the conductor track first. */
const trackChunks = (bytes: Uint8Array) => {
  const chunks: number[][] = [];
  for (let offset = 14; offset < bytes.length;) {
    const length = (bytes[offset + 4] << 24) | (bytes[offset + 5] << 16) | (bytes[offset + 6] << 8) | bytes[offset + 7];
    chunks.push([...bytes.subarray(offset + 8, offset + 8 + length)]);
    offset += 8 + length;
  }
  return chunks;
};
const contains = (data: number[], part: number[]) => data.some((_, i) => part.every((value, j) => data[i + j] === value));

// A small Standard MIDI File builder: each track is a list of [tick, event bytes].
const vlq = (value: number) => { const bytes = [value & 0x7f]; for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80); return bytes; };
const be = (value: number, size: number) => Array.from({ length: size }, (_, i) => (value >>> (8 * (size - 1 - i))) & 255);
const chunk = (id: string, data: number[]) => [...Array.from(id, char => char.charCodeAt(0)), ...be(data.length, 4), ...data];
const meta = (type: number, data: number[]) => [0xff, type, ...vlq(data.length), ...data];
type Event = [number, number[]];
const smf = (division: number, ...tracks: Event[][]) => Uint8Array.from([
  ...chunk('MThd', [0, 1, ...be(tracks.length, 2), ...be(division, 2)]),
  ...tracks.flatMap(events => {
    let last = 0;
    const data = [...events].sort((a, b) => a[0] - b[0]).flatMap(([tick, bytes]) => { const delta = tick - last; last = tick; return [...vlq(delta), ...bytes]; });
    return chunk('MTrk', [...data, 0, 0xff, 0x2f, 0]);
  }),
]);
const tempo = (tick: number, bpm: number): Event => { const us = Math.round(60_000_000 / bpm); return [tick, meta(0x51, [(us >>> 16) & 255, (us >>> 8) & 255, us & 255])]; };
const meter = (tick: number, beats: number, unit: number): Event => [tick, meta(0x58, [beats, Math.log2(unit), 24, 8])];
const notes = (channel: number, ...list: [number, number, number][]): Event[] =>
  list.flatMap(([start, length, pitch]) => [[start, [0x90 | channel, pitch, 100]], [start + length, [0x80 | channel, pitch, 0]]] as Event[]);
const importFile = (bytes: Uint8Array) => songFromMidi(parseMidi(bytes));
const allNotes = (doc: MusicDocument) => doc.tracks.flatMap(track => track.clips.flatMap(clip => {
  const pattern = track.patterns.find(entry => entry.id === clip.patternId)!;
  const offset = (clip.bar - 1) * 384 * doc.timeSignature[0] / doc.timeSignature[1];
  return pattern.notes.map(entry => [entry.start + offset, entry.length, entry.pitch]);
}));

describe('MIDI export', () => {
  it('writes a General MIDI program for every melodic track from its instrument and none for drums', () => {
    const doc = song({}, [{ id: 'keys', preset: 'e-piano' }, { id: 'bass', preset: 'acid-glide' }, { id: 'lead', preset: 'saw-lead' }, { id: 'chip', preset: 'chip-pulse-25' }, { id: 'drums', kind: 'drums' }]);
    for (const track of doc.tracks) play(doc, track.id, [note(0, 96, track.kind === 'drums' ? 36 : 60)]);
    // An edited preset keeps the program of the instrument it comes from.
    const lead = doc.tracks[2];
    if (lead.kind === 'synth') { lead.patch.amp.decay = 0.5; lead.patch.filter.cutoff = 1200; }
    const parsed = parseMidi(encodeMidi(doc));
    // Electric Piano 1, Synth Bass 1 (the bass group), Lead 2 (sawtooth), Lead 1 (square) for the chip group.
    expect(parsed.tracks.map(track => [track.channel, track.program])).toEqual([[0, 4], [1, 38], [2, 81], [3, 80], [9, null]]);
  });
  it('picks programs the importer maps back to the same instrument, or to the one of its group', () => {
    const own = ['e-piano', 'bell', 'marimba', 'organ', 'pluck', 'fm-bass', 'acid-bass', 'string-pad', 'saw-lead', 'soft-lead', 'chip-lead', 'warm-pad', 'glass-pad', 'noise-sweep'];
    const ofGroup: Record<string, string> = { chip: 'chip-lead', lead: 'saw-lead', bass: 'acid-bass', keys: 'e-piano', pad: 'warm-pad', fx: 'noise-sweep' };
    for (const { name, group } of INSTRUMENTS) {
      const imported = roundTrip(play(song({}, [{ id: 't', preset: name }]), 't', [note(0, 96, 60)])).report.tracks[0].instrument;
      expect(imported, name).toBe(own.includes(name) ? name : ofGroup[group]);
    }
  });
  it('keeps the parallel key signature for modes and names the key in a text event that the importer reads back', () => {
    const conductor = (doc: MusicDocument) => trackChunks(encodeMidi(doc))[0];
    const dorian = play(song({ key: { tonic: 'D', scale: 'dorian' } }, [{ id: 't', preset: 'e-piano' }]), 't', [note(0, 96, 62)]);
    expect(conductor(dorian).slice(16, 21)).toEqual([0xff, 0x59, 2, 0xff, 1]); // one flat, minor: D minor's signature
    expect(contains(conductor(dorian), [0xff, 0x01, 21, ...Array.from('Sonator key: D dorian', char => char.charCodeAt(0))])).toBe(true);
    expect(parseMidi(encodeMidi(dorian))).toMatchObject({ key: { fifths: -1, minor: true }, sonatorKey: { tonic: 'D', scale: 'dorian' } });
    expect(roundTrip(dorian)).toMatchObject({ document: { key: { tonic: 'D', scale: 'dorian' } }, report: { key: 'D dorian', keySource: 'file' } });
    const lydian = play(song({ key: { tonic: 'F#', scale: 'lydian' } }, [{ id: 't', preset: 'e-piano' }]), 't', [note(0, 96, 66)]);
    expect(parseMidi(encodeMidi(lydian)).key).toEqual({ fifths: 6, minor: false });
    expect(roundTrip(lydian).document.key).toEqual({ tonic: 'F#', scale: 'lydian' });
    // Plain major and minor need no text.
    expect(parseMidi(encodeMidi(play(song({ key: { tonic: 'A', scale: 'minor' } }, [{ id: 't' }]), 't', [note(0, 96, 57)]))).sonatorKey).toBeNull();
    // A key signature changed in another program wins over a text that no longer matches it.
    const edited = smf(96, [[0, meta(0x59, [1, 0])], [0, meta(0x01, Array.from('Sonator key: D dorian', char => char.charCodeAt(0)))]], notes(0, [0, 96, 62]));
    expect(importFile(edited).report).toMatchObject({ key: 'G major', keySource: 'file' });
  });
  it('puts melodic tracks past fifteen on a second port instead of letting two share a channel', () => {
    const doc = song({}, Array.from({ length: 16 }, (_, i) => ({ id: `t${i + 1}`, preset: 'e-piano' })));
    for (const track of doc.tracks) play(doc, track.id, [note(0, 96, 60)]);
    const chunks = trackChunks(encodeMidi(doc));
    expect(parseMidi(encodeMidi(doc)).tracks.map(track => track.channel)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 0]);
    expect(chunks.slice(1, 16).some(data => contains(data, [0xff, 0x21]))).toBe(false);
    expect(chunks[16].slice(7, 15)).toEqual([0, 0xff, 0x21, 1, 1, 0, 0xc0, 4]); // after the name: port 2, then channel 1 again with its program
    // Fifteen melodic tracks and drums fit on one port.
    const band = song({}, [...Array.from({ length: 15 }, (_, i) => ({ id: `t${i + 1}`, preset: 'e-piano' })), { id: 'drums', kind: 'drums' as const }]);
    for (const track of band.tracks) play(band, track.id, [note(0, 96, track.kind === 'drums' ? 36 : 60)]);
    expect(trackChunks(encodeMidi(band)).some(data => contains(data, [0xff, 0x21]))).toBe(false);
    expect(parseMidi(encodeMidi(band)).tracks.at(-1)!.channel).toBe(9);
  });
  it('reads the port prefix, so a program on another port does not leak into a track', () => {
    const file = smf(96, notes(0, [0, 96, 60]), [[0, meta(0x21, [1])], [0, [0xc0, 33]], ...notes(0, [0, 96, 36])]);
    expect(parseMidi(file).tracks.map(track => track.program)).toEqual([null, 33]);
  });
  it('times flam grace notes like the render: 25 ms before the hit at the song tempo, at the song start no earlier than the song', () => {
    const hits = (bpm: number) => {
      const doc = play(song({ bpm }, [{ id: 'drums', kind: 'drums' }]), 'drums', [note(0, 24, 38, { flam: true }), note(3, 24, 42, { flam: true }), note(96, 24, 38, { flam: true })]);
      return parseMidi(encodeMidi(doc)).tracks[0].notes.map(({ start, length, pitch, velocity }) => [start, length, pitch, velocity]);
    };
    // 25 ms is 4.8 ticks at 120 bpm: the grace note sounds from tick 91 at 55% velocity. The flam on tick 0 has no
    // room before it; the one on tick 3 starts its grace note with the song.
    expect(hits(120)).toEqual([[0, 24, 38, 100], [0, 3, 42, 55], [3, 24, 42, 100], [91, 5, 38, 55], [96, 24, 38, 100]]);
    expect(hits(60).filter(([, , pitch]) => pitch === 38)).toEqual([[0, 24, 38, 100], [94, 2, 38, 55], [96, 24, 38, 100]]);
    expect(hits(20).filter(([, , pitch]) => pitch === 38)).toEqual([[0, 24, 38, 100], [95, 1, 38, 55], [96, 24, 38, 100]]); // at least one tick
  });
});

describe('MIDI import', () => {
  const steady = (bars: number, pitch = 60) => notes(0, ...Array.from({ length: bars }, (_, i) => [i * 384, 384, pitch] as [number, number, number]));

  it('plays the whole song at the tempo that lasts longest and lists the tempo changes', () => {
    // Five bars at 120 bpm last 10 s, three bars at 60 bpm 12 s.
    const { document, report } = importFile(smf(96, [tempo(0, 120), tempo(1920, 60)], steady(8)));
    expect(document.bpm).toBe(60);
    expect(report).toMatchObject({ bpm: 60, tempoChanges: [{ bar: 1, beat: 1, bpm: 120 }, { bar: 6, beat: 1, bpm: 60 }] });
    expect(report.adjustments).toContain('The file has 2 tempos; the song keeps 60 bpm throughout, the one that lasts longest.');
    // Tempos are summed over the file, tempo events at the same tick count once, and one past the last note not at all.
    const back = importFile(smf(96, [tempo(0, 90), tempo(768, 140), tempo(768, 120), tempo(1536, 90), tempo(3072, 200)], steady(8)));
    expect(back.report).toMatchObject({ bpm: 90, tempoChanges: [{ bar: 1, bpm: 90 }, { bar: 3, bpm: 120 }, { bar: 5, bpm: 90 }] });
    // A tempo Sonator cannot play is kept within 20-300 bpm.
    expect(importFile(smf(96, [tempo(0, 400)], steady(2))).report).toMatchObject({ bpm: 300, adjustments: ['Sonator plays 20 to 300 bpm, so the song uses 300 bpm instead of 400.'] });
  });
  it('uses the time signature that covers the most ticks and lists the changes', () => {
    const { document, report } = importFile(smf(96, [meter(0, 4, 4), meter(768, 3, 4)], notes(0, [0, 96, 60], [768, 96, 62], [2400, 96, 64])));
    expect(document.timeSignature).toEqual([3, 4]);
    expect(report).toMatchObject({ timeSignature: [3, 4], meterChanges: [{ bar: 1, beat: 1, timeSignature: [4, 4] }, { bar: 3, beat: 3, timeSignature: [3, 4] }], meterSubstitution: null, pickupShift: 0 });
    expect(allNotes(document)).toEqual([[0, 96, 60], [768, 96, 62], [2400, 96, 64]]); // the notes keep their time
  });
  it('starts the notes later after a pickup so the downbeats land on bar lines', () => {
    // A 1/4 bar before 4/4, at 480 ticks per quarter: the pickup note moves to the last beat of bar 1.
    const { document, report } = importFile(smf(480, [meter(0, 1, 4), meter(480, 4, 4)], notes(0, [0, 480, 67], [480, 1920, 72], [2400, 1920, 71])));
    expect(allNotes(document)).toEqual([[288, 96, 67], [384, 384, 72], [768, 384, 71]]);
    expect(report).toMatchObject({ timeSignature: [4, 4], pickupShift: 288, bars: 3, meterChanges: [{ bar: 1, beat: 4, timeSignature: [1, 4] }, { bar: 2, beat: 1, timeSignature: [4, 4] }] });
    expect(report.adjustments).toContain('The music before the first full bar (96 ticks, 96 per quarter) is a pickup: the notes start 288 ticks later, so bar 1 begins with a rest and the downbeats after the pickup land on bar lines.');
    // Without a time signature at the start, the default 4/4 before the first one is the pickup.
    expect(importFile(smf(96, [meter(96, 3, 4)], notes(0, [0, 96, 67], [96, 288, 72], [384, 288, 71]))).report).toMatchObject({ timeSignature: [3, 4], pickupShift: 192 });
    // A first time signature of a whole bar or more is no pickup.
    expect(importFile(smf(96, [meter(0, 2, 4), meter(384, 4, 4)], steady(4))).report.pickupShift).toBe(0);
  });
  it('replaces a time signature Sonator does not allow with the closest one', () => {
    const cases: [[number, number], [number, number]][] = [[[13, 8], [12, 8]], [[24, 16], [12, 8]], [[4, 1], [8, 2]], [[2, 1], [4, 2]], [[7, 32], [4, 16]], [[16, 16], [8, 8]], [[15, 8], [8, 4]]];
    for (const [written, used] of cases) {
      const { document, report } = importFile(smf(96, [meter(0, ...written)], notes(0, [0, 96, 60])));
      expect(document.timeSignature, written.join('/')).toEqual(used);
      expect(report.meterSubstitution).toEqual({ from: written, to: used });
    }
    expect(importFile(smf(96, [meter(0, 13, 8)], notes(0, [0, 96, 60]))).report.adjustments).toEqual(['Sonator has no 13/8 time signature; the song uses 12/8, the closest one it allows.']);
  });
  it('snaps starts and lengths within 3 ticks of the sixteenth or eighth-triplet grid and leaves the rest alone', () => {
    const file = smf(96, notes(0, [1, 94, 60], [26, 22, 62], [30, 2, 64], [50, 40, 65], [60, 96, 67], [66, 30, 69], [382, 10, 71]));
    const { document, report } = importFile(file);
    // 2 ticks stay short (no grid length is near), 40 lies between 32 and 48, 60 is 4 ticks from the triplet at 64.
    expect(allNotes(document)).toEqual([[0, 96, 60], [24, 24, 62], [32, 2, 64], [48, 40, 65], [60, 96, 67], [64, 32, 69], [384, 10, 71]]);
    expect(report.quantizedNotes).toBe(6);
    expect(report.adjustments).toEqual(['6 notes moved by at most 3 ticks onto the sixteenth or eighth-triplet grid.']);
    expect(importFile(file)).toEqual({ document, report });
    // The triplet grid counts from each bar line: bar 2 of 3/8 starts at tick 144.
    expect(allNotes(importFile(smf(96, [meter(0, 3, 8)], notes(0, [178, 30, 60], [209, 31, 62]))).document)).toEqual([[176, 32, 60], [208, 32, 62]]);
    // A note stays where its grid point already holds the same pitch: a flam's grace note, the hits of a fast roll.
    const close = importFile(smf(96, notes(9, [94, 2, 38], [96, 24, 38], [192, 3, 42], [195, 3, 42], [213, 3, 42], [216, 24, 42], [286, 4, 36], [290, 4, 36])));
    expect(allNotes(close.document)).toEqual([[94, 2, 38], [96, 24, 38], [192, 3, 42], [195, 3, 42], [213, 3, 42], [216, 24, 42], [288, 4, 36], [290, 4, 36]]);
  });
  it('maps every General MIDI drum key from 27 to 87 onto the kit lane with the same role', () => {
    const every = importFile(smf(96, notes(9, ...Array.from({ length: 61 }, (_, i) => [i * 24, 24, 27 + i] as [number, number, number]))));
    expect(every.report.drumNotes).toEqual({ remapped: 48, dropped: 0 });
    expect(new Set(allNotes(every.document).map(([, , pitch]) => pitch))).toEqual(new Set([36, 37, 38, 39, 42, 45, 46, 47, 49, 50, 51, 56, 70]));
    // Bass drum, electric snare, pedal hat, tambourine, high bongo, low conga, high agogo, mute and open triangle,
    // castanets, surdo; keys outside the map are left out.
    const { document, report } = importFile(smf(96, notes(9, [0, 24, 35], [24, 24, 40], [48, 24, 44], [72, 24, 54], [96, 24, 60], [120, 24, 64], [144, 24, 67], [168, 24, 80], [192, 24, 81], [216, 24, 85], [240, 24, 86], [264, 24, 20], [288, 24, 90])));
    expect(allNotes(document).map(([, , pitch]) => pitch)).toEqual([36, 38, 42, 70, 50, 45, 56, 51, 49, 37, 45]);
    expect(report).toMatchObject({ droppedNotes: 2, drumNotes: { remapped: 11, dropped: 2 } });
    expect(report.adjustments).toEqual(['11 drum notes moved to the kit lane that plays the same role.', 'Left out 2 drum notes on keys no kit lane fits.']);
  });
  it('round-trips a Sonator song in a mode and a compound time signature without adjustments', () => {
    const doc = song({ bpm: 100, key: { tonic: 'E', scale: 'phrygian' }, timeSignature: [6, 8] }, [{ id: 'keys', preset: 'e-piano' }, { id: 'bass', preset: 'fm-bass' }, { id: 'drums', kind: 'drums' }]);
    play(doc, 'keys', [note(0, 144, 64), note(144, 144, 65), note(288, 96, 67), note(384, 32, 65), note(416, 32, 64), note(448, 128, 62)], 2);
    play(doc, 'bass', [note(0, 288, 40), note(288, 288, 41)], 2);
    play(doc, 'drums', [note(0, 48, 36), note(144, 48, 38), note(288, 48, 36), note(432, 48, 38, { flam: true })], 2);
    const { document, report } = roundTrip(doc);
    expect(document).toMatchObject({ bpm: 100, timeSignature: [6, 8], key: { tonic: 'E', scale: 'phrygian' }, bars: 2 });
    expect(report).toMatchObject({ pickupShift: 0, quantizedNotes: 0, meterSubstitution: null, drumNotes: { remapped: 0, dropped: 0 }, adjustments: [] });
    expect(report.tracks.map(track => track.instrument)).toEqual(['e-piano', 'fm-bass', 'electro']);
    // The flam comes back as its grace note, 25 ms (4 ticks at 100 bpm) before the hit.
    expect(allNotes(document)).toEqual([...allNotes(doc).slice(0, 11), [428, 4, 38], [432, 48, 38]]);
  });
});
