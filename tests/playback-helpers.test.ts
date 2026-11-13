import { describe, expect, it } from 'vitest';
import { createSfxRenderer, renderAll } from '../src/dsp/render.js';
import { patchProblems } from '../src/patch.js';
import { DRUM_KITS, INSTRUMENTS } from '../src/presets.js';
import { validateDocument } from '../src/engine.js';
import type { MusicDocument } from '../src/types.js';
import { auditionDocument, drumAudition, formatPosition, secondsPerTick, soloFilter, songFrameAt, songTickAt, ticksPerBar, ticksPerBeat, type StreamInfo } from '../web/playback-helpers.js';

const stream = (overrides: Partial<StreamInfo> = {}): StreamInfo => ({ startFrame: 0, framesPerTick: 100, loopStart: 1000, loopEnd: 3000, songEnd: 5000, looping: true, ...overrides });

describe('playback helpers', () => {
  it('follows the loop when mapping played frames to song frames', () => {
    const info = stream();
    expect(songFrameAt(500, info)).toBe(500);
    expect(songFrameAt(2999, info)).toBe(2999);
    expect(songFrameAt(3000, info)).toBe(1000);
    expect(songFrameAt(5500, info)).toBe(1500);
    expect(songTickAt(5500, info)).toBe(15);
    // Started behind the loop: play to the end of the song, then return to the loop start.
    expect(songFrameAt(500, stream({ startFrame: 4000 }))).toBe(4500);
    expect(songFrameAt(1200, stream({ startFrame: 4000 }))).toBe(1200);
    // Without looping the position stops at the end.
    expect(songFrameAt(9000, stream({ looping: false }))).toBe(5000);
    expect(songFrameAt(-10, info)).toBe(0);
  });
  it('formats song positions as bar.beat.sixteenth', () => {
    expect(formatPosition(0, [4, 4])).toBe('1.1.1');
    expect(formatPosition(96 + 24, [4, 4])).toBe('1.2.2');
    expect(formatPosition(4 * 96, [4, 4])).toBe('2.1.1');
    expect(formatPosition(3 * 48 + 24, [6, 8])).toBe('1.4.2');
    expect(ticksPerBar([3, 4])).toBe(288);
    expect(ticksPerBeat([6, 8])).toBe(48);
    expect(secondsPerTick(120)).toBeCloseTo(0.5 / 96, 10);
  });
  it('builds valid audition sounds for instruments and drum lanes', () => {
    for (const instrument of INSTRUMENTS.slice(0, 5)) {
      const doc = auditionDocument(instrument.patch, 60, { gain: -6 });
      expect(validateDocument(doc).valid, instrument.name).toBe(true);
      expect(renderAll(createSfxRenderer(doc, 44100)).left.some(value => Math.abs(value) > 0.01), instrument.name).toBe(true);
    }
    const kick = DRUM_KITS[0].kit.lanes[0];
    const doc = drumAudition(kick, -6, 127);
    expect(validateDocument(doc).valid).toBe(true);
    expect(doc.layers[0]).toMatchObject({ pitch: kick.pitch, length: kick.length, velocity: 127, gain: kick.gain - 6 });
    expect(patchProblems(doc.layers[0].patch)).toEqual([]);
    expect(drumAudition({ ...kick, gain: 10 }, 10).layers[0].gain).toBe(12);
  });
  it('plays the soloed tracks only, muted or not', () => {
    const doc = { tracks: [{ id: 'lead' }, { id: 'bass' }, { id: 'drums' }] } as MusicDocument;
    expect(soloFilter(doc, new Set())).toBeUndefined();
    expect(soloFilter(doc, new Set(['drums', 'lead']))).toEqual(['lead', 'drums']);
    expect(soloFilter(doc, new Set(['gone']))).toBeUndefined();
  });
});
