import { describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { encodePng } from '../src/images.js';
import { COLORS, createCanvas, drawText, niceStep, plotScore, plotSound, plotThumbnail, textWidth, waveColumns } from '../src/plots.js';
import { decodeWav, encodeWav } from '../src/wav.js';

const text = (bytes: Uint8Array, offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));

describe('WAV files', () => {
  it('writes the exact bytes of a 16-bit stereo file', () => {
    const bytes = encodeWav(Float32Array.of(0, 1, -1, 0.5), Float32Array.of(0, -1, 1, -0.5), 44100);
    expect(Array.from(bytes)).toEqual([
      0x52, 0x49, 0x46, 0x46, 52, 0, 0, 0, 0x57, 0x41, 0x56, 0x45,            // RIFF, size 52, WAVE
      0x66, 0x6d, 0x74, 0x20, 16, 0, 0, 0, 1, 0, 2, 0,                        // fmt, PCM, 2 channels
      0x44, 0xac, 0, 0, 0x10, 0xb1, 2, 0, 4, 0, 16, 0,                        // 44100 Hz, 176400 B/s, block 4, 16 bit
      0x64, 0x61, 0x74, 0x61, 16, 0, 0, 0,                                    // data, 16 bytes
      0, 0, 0, 0, 0xff, 0x7f, 0x01, 0x80, 0x01, 0x80, 0xff, 0x7f, 0x00, 0x40, 0x01, 0xc0,
    ]);
  });
  it('round-trips 16 and 24 bit, mixes down to mono and clips out-of-range values', () => {
    const left = Float32Array.of(0, 0.25, -0.5, 1.5), right = Float32Array.of(0, 0.75, -0.5, -1.5);
    for (const bitDepth of [16, 24] as const) {
      const decoded = decodeWav(encodeWav(left, right, 48000, { bitDepth }));
      expect(decoded).toMatchObject({ sampleRate: 48000, channels: 2, bitDepth, frames: 4 });
      expect(decoded.left[1]).toBeCloseTo(0.25, bitDepth === 16 ? 4 : 6);
      expect(decoded.right[1]).toBeCloseTo(0.75, bitDepth === 16 ? 4 : 6);
      expect(decoded.left[3]).toBe(1); expect(decoded.right[3]).toBe(-1);
    }
    const mono = decodeWav(encodeWav(left, right, 44100, { channels: 1 }));
    expect(mono.channels).toBe(1);
    expect(mono.left[1]).toBeCloseTo(0.5, 4);
    expect(Array.from(mono.left)).toEqual(Array.from(mono.right));
  });
  it('pads odd data and stores loop points for engines that read them', () => {
    const one = new Float32Array(3).fill(0.5);
    const bytes = encodeWav(one, one, 44100, { bitDepth: 24, channels: 1, loop: { start: 1, end: 3 } });
    expect(bytes.length % 2).toBe(0);
    expect(text(bytes, 44 + 9 + 1)).toBe('smpl');
    expect(decodeWav(bytes)).toMatchObject({ frames: 3, loop: { start: 1, end: 3 } });
    expect(decodeWav(encodeWav(one, one, 44100)).loop).toBeUndefined();
  });
  it('rejects what is not a PCM WAV file', () => {
    expect(() => decodeWav(new Uint8Array(100))).toThrow(/WAV_FORMAT/);
    const float = encodeWav(new Float32Array(2), new Float32Array(2), 44100);
    float[20] = 3;
    expect(() => decodeWav(float)).toThrow(/Only PCM/);
  });
});

describe('plots', () => {
  const tone = Float32Array.from({ length: 22050 }, (_, i) => 0.6 * Math.sin(2 * Math.PI * 880 * i / 44100) * Math.exp(-i / 6000));
  const pixel = (canvas: { data: Uint8ClampedArray; width: number }, x: number, y: number) => Array.from(canvas.data.subarray((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 3));

  it('draws text with the pixel font', () => {
    const canvas = createCanvas(40, 10);
    drawText(canvas, 1, 1, 'A1', COLORS.text);
    expect(pixel(canvas, 2, 1)).toEqual([...COLORS.text]);            // top of the A
    expect(pixel(canvas, 1, 1)).toEqual([...COLORS.background]);
    expect(textWidth('A1')).toBe(11);
    expect(textWidth('ABC', 2)).toBe(34);
    // Chord names keep their case: a minor chord is not a major one.
    const chord = createCanvas(20, 10);
    drawText(chord, 0, 0, 'Am', COLORS.text);
    expect(pixel(chord, 6, 0)).toEqual([...COLORS.background]);       // a small m leaves its two top rows empty
    expect(pixel(chord, 6, 2)).toEqual([...COLORS.text]);
    // Unknown characters leave a gap instead of failing.
    expect(() => drawText(canvas, 1, 1, 'ä€', COLORS.text)).not.toThrow();
  });
  it('picks round axis steps and column extremes', () => {
    expect(niceStep(1, 10)).toBeCloseTo(0.1);
    expect(niceStep(0.37, 10)).toBeCloseTo(0.05);
    expect(niceStep(180, 10)).toBe(20);
    const columns = waveColumns(Float32Array.of(0.5, -0.5, 0.25, -1), Float32Array.of(0.5, -0.5, 0.25, -1), 2);
    expect(Array.from(columns.max)).toEqual([0.5, 0.25]);
    expect(Array.from(columns.min)).toEqual([-0.5, -1]);
  });
  it('renders waveform and spectrogram with the energy where the tone is', () => {
    const canvas = plotSound({ left: tone, right: tone, sampleRate: 44100, title: 'Test 0.5 S', contourHz: [880, 880, 880, 880, null, null, null, null], ghost: { left: tone.subarray(0, 11025), right: tone.subarray(0, 11025) } });
    expect([canvas.width, canvas.height]).toEqual([1000, 600]);
    // Waveform: green at the loud start, panel colour at the top edge.
    const greens = (x: number) => { let count = 0; for (let y = 34; y < 224; y++) if (pixel(canvas, x, y).join() === [...COLORS.green].join()) count++; return count; };
    expect(greens(70)).toBeGreaterThan(60);
    expect(greens(980)).toBeLessThan(greens(70) / 4);
    // Spectrogram: the brightest row of a column lies at 880 Hz on the log axis (40 Hz .. 20 kHz over 290 rows).
    // Column 450 is clear of the labels drawn into the panel.
    let brightest = 0, row = 0;
    for (let y = 262; y < 552; y++) { const sum = pixel(canvas, 450, y).reduce((a, b) => a + b, 0); if (sum > brightest) { brightest = sum; row = y; } }
    const expected = 262 + (1 - Math.log(880 / 40) / Math.log(20000 / 40)) * 289;
    expect(Math.abs(row - expected)).toBeLessThan(8);
    const png = PNG.sync.read(encodePng(canvas));
    expect([png.width, png.height]).toEqual([1000, 600]);
  });
  it('draws noise lanes with their length, also when the note began before the shown bars', () => {
    const canvas = plotScore({
      title: 'Lanes', from: 3, to: 4, ticksPerBar: 384, beatsPerBar: 4, chords: [], energyDb: [], noteLabel: pitch => `${pitch}`,
      tracks: [{ id: 'keys', notes: [{ start: 768, length: 384, pitch: 60, velocity: 100 }] }],
      lanes: [
        { label: 'rain', hits: [{ start: 0, length: 4 * 384, velocity: 100 }], sustained: true },  // held from bar 1 to bar 4
        { label: 'kick', hits: [{ start: 768, length: 384, velocity: 100 }] },                     // a drum hit stays a tick
      ],
    });
    const amber = [...COLORS.amber].join();
    const rows = Array.from({ length: canvas.height }, (_, y) => {
      let count = 0;
      for (let x = 0; x < canvas.width; x++) if (pixel(canvas, x, y).join() === amber) count++;
      return count;
    }).filter(count => count > 0);
    expect(rows).toHaveLength(14);                                  // two lanes, seven pixel rows each
    expect(rows.slice(0, 7).every(count => count > 900)).toBe(true); // the rain spans both shown bars
    expect(rows.slice(7).every(count => count === 4)).toBe(true);    // the kick is a four-pixel tick
  });
  it('scales thumbnails to the loudest point and handles silence', () => {
    const quiet = tone.map(value => value * 0.01);
    const thumbnail = plotThumbnail(quiet, quiet);
    expect([thumbnail.width, thumbnail.height]).toEqual([240, 80]);
    let green = 0;
    for (let y = 0; y < 80; y++) if (pixel(thumbnail, 2, y).join() === [...COLORS.green].join()) green++;
    expect(green).toBeGreaterThan(40);
    expect(() => encodePng(plotThumbnail(new Float32Array(100), new Float32Array(100)))).not.toThrow();
  });
});
