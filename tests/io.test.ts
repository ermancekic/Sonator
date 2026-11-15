import { beforeAll, describe, expect, it } from 'vitest';
import { encodeOgg, readOggComments, readOggInfo, writeOggComments } from '../src/encode.js';
import { parseMidi } from '../src/midi.js';
import { decodeWav } from '../src/wav.js';

const ascii = (text: string) => Array.from(text, char => char.charCodeAt(0));
/** Little-endian bytes of an integer, in two's complement when negative. */
const le = (value: number, size: number) => {
  const unsigned = value < 0 ? value + 2 ** (8 * size) : value;
  return Array.from({ length: size }, (_, i) => Math.floor(unsigned / 2 ** (8 * i)) % 256);
};

describe('Ogg Vorbis comments', () => {
  interface Page { flags: number; granule: bigint; serial: number; sequence: number; crc: number; lacing: number[]; body: Uint8Array; bytes: Uint8Array }
  const pages = (bytes: Uint8Array): Page[] => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const list: Page[] = [];
    for (let offset = 0; offset < bytes.length;) {
      expect(String.fromCharCode(...bytes.subarray(offset, offset + 4))).toBe('OggS');
      const lacing = Array.from(bytes.subarray(offset + 27, offset + 27 + bytes[offset + 26]));
      const body = offset + 27 + lacing.length, end = body + lacing.reduce((sum, value) => sum + value, 0);
      list.push({
        flags: bytes[offset + 5], granule: view.getBigInt64(offset + 6, true), serial: view.getUint32(offset + 14, true),
        sequence: view.getUint32(offset + 18, true), crc: view.getUint32(offset + 22, true), lacing, body: bytes.subarray(body, end), bytes: bytes.subarray(offset, end),
      });
      offset = end;
    }
    return list;
  };
  /** Ogg's CRC-32 bit by bit: polynomial 0x04c11db7, initial value 0, no reflection, the CRC field read as zero. */
  const crc = (page: Uint8Array) => {
    let value = 0;
    page.forEach((byte, i) => {
      value ^= (i >= 22 && i < 26 ? 0 : byte) << 24;
      for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
    });
    return value >>> 0;
  };
  /** Packets put back together from the pages: a lacing value below 255 ends one. */
  const packets = (list: Page[]) => {
    const result: Uint8Array[] = [];
    let current: number[] = [];
    for (const page of list) {
      let offset = 0;
      for (const value of page.lacing) {
        current.push(...page.body.subarray(offset, offset + value));
        offset += value;
        if (value < 255) { result.push(Uint8Array.from(current)); current = []; }
      }
    }
    return result;
  };
  const expectValidPages = (list: Page[]) => list.forEach((page, index) => {
    expect(crc(page.bytes), `CRC of page ${index}`).toBe(page.crc);
    expect(page.sequence).toBe(index);
    expect(page.serial).toBe(list[0].serial);
    expect(page.lacing.length).toBeLessThanOrEqual(255);
  });
  const audioPage = (page: Page) => ({ flags: page.flags, granule: page.granule, lacing: page.lacing, body: page.body });

  const RATE = 44100;
  const loop = { LOOPSTART: '22050', LOOPLENGTH: '44100' };
  let left: Float32Array, right: Float32Array, base: Uint8Array;
  beforeAll(async () => {
    // Two seconds of tone and noise fill several audio pages.
    left = new Float32Array(2 * RATE); right = new Float32Array(2 * RATE);
    let seed = 7;
    for (let i = 0; i < left.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 2 ** 32 - 0.5;
      left[i] = 0.3 * Math.sin(2 * Math.PI * 440 * i / RATE) + 0.4 * noise;
      right[i] = 0.4 * noise;
    }
    base = await encodeOgg(left, right, RATE);
  });

  it('writes loop points that read back, keeping frames, packets and audio pages', () => {
    const { vendor, comments } = readOggComments(base);
    expect(vendor).toMatch(/libVorbis/);
    expect(comments).toEqual({});
    // With the same vendor and no comments, the pages come out exactly as libogg wrote them.
    expect(writeOggComments(base, {})).toEqual(base);
    const tagged = writeOggComments(base, loop);
    expect(readOggComments(tagged)).toEqual({ vendor, comments: loop });
    expect(readOggInfo(tagged)).toEqual({ channels: 2, sampleRate: RATE, frames: 2 * RATE, pages: readOggInfo(base).pages });
    const before = pages(base), after = pages(tagged);
    expect(before.length).toBeGreaterThan(4);
    expectValidPages(before);
    expectValidPages(after);
    // The comment header: \x03vorbis, the vendor, the number of fields, each NAME=value after its length, framing bit.
    const field = (text: string) => { const bytes = new TextEncoder().encode(text); return [...le(bytes.length, 4), ...bytes]; };
    const [id, comment, setup, ...audio] = packets(after), original = packets(before);
    expect(Array.from(comment)).toEqual([3, ...ascii('vorbis'), ...field(vendor), ...le(2, 4), ...field('LOOPSTART=22050'), ...field('LOOPLENGTH=44100'), 1]);
    expect([id, setup, ...audio]).toEqual([original[0], original[2], ...original.slice(3)]);
    // The header still fits one page, so the identification and audio pages stay byte for byte.
    expect(after.length).toBe(before.length);
    expect([after[0], ...after.slice(2)].map(page => page.bytes)).toEqual([before[0], ...before.slice(2)].map(page => page.bytes));
    expect(readOggComments(writeOggComments(tagged, {}, 'Sonator'))).toEqual({ vendor: 'Sonator', comments: {} });
  });

  it('spreads a large comment header over several pages and renumbers the pages after it', () => {
    const notes = 'ä'.repeat(70000); // 140 000 bytes of UTF-8
    const big = writeOggComments(base, { ...loop, NOTES: notes });
    const before = pages(base), after = pages(big);
    expectValidPages(after);
    expect(after.length).toBe(before.length + 2);
    // Header pages have granule position 0; the second and third continue the comment packet.
    expect(after.slice(1, 4).map(page => [page.flags, page.granule])).toEqual([[0, 0n], [1, 0n], [1, 0n]]);
    expect(after.slice(4).map(audioPage)).toEqual(before.slice(2).map(audioPage));
    expect(after.at(-1)!.flags & 4).toBe(4); // end of stream
    expect(readOggComments(big).comments).toEqual({ ...loop, NOTES: notes });
    expect(readOggInfo(big)).toMatchObject({ channels: 2, sampleRate: RATE, frames: 2 * RATE });
    const [, , setup, ...audio] = packets(after);
    expect([setup, ...audio]).toEqual(packets(before).slice(2));
    // Small comments again move the pages back: the file equals the original tagged directly.
    expect(writeOggComments(big, loop)).toEqual(writeOggComments(base, loop));
  });

  it('ends a comment header of exactly 255 full segments with an empty segment on the next page', () => {
    const { vendor } = readOggComments(base);
    // 7 + 4 + vendor + 4 + 4 + "PAD=" + value + 1 bytes make 255 * 255.
    const value = 'x'.repeat(255 * 255 - 24 - new TextEncoder().encode(vendor).length);
    const tagged = writeOggComments(base, { PAD: value }), list = pages(tagged);
    expectValidPages(list);
    expect(list[1].lacing).toEqual(new Array(255).fill(255));
    expect([list[2].flags, list[2].lacing[0]]).toEqual([1, 0]);
    expect(packets(list)[1].length).toBe(255 * 255);
    expect(packets(list).length).toBe(packets(pages(base)).length);
    expect(readOggComments(tagged).comments.PAD).toBe(value);
  });

  it('writes comments straight from encodeOgg', async () => {
    const mono = await encodeOgg(left, right, RATE, { channels: 1, comments: loop });
    expect(readOggComments(mono).comments).toEqual(loop);
    expect(readOggInfo(mono)).toMatchObject({ channels: 1, sampleRate: RATE, frames: 2 * RATE });
    expectValidPages(pages(mono));
  });

  it('rejects what is not a complete Ogg Vorbis file and names Vorbis does not allow', () => {
    expect(() => writeOggComments(new Uint8Array(100), loop)).toThrow(/OGG_FORMAT/);
    expect(() => readOggComments(base.subarray(0, base.length - 1))).toThrow(/OGG_FORMAT/);
    const other = base.slice();
    other[29] = 0x56; // the identification header no longer says "vorbis"
    expect(() => writeOggComments(other, loop)).toThrow(/OGG_FORMAT: Not an Ogg Vorbis/);
    expect(() => writeOggComments(base, { 'LOOP=START': '1' })).toThrow(/OGG_COMMENT/);
    expect(() => writeOggComments(base, { TÍTULO: 'x' })).toThrow(/OGG_COMMENT/);
  });
});

describe('WAV import', () => {
  /** A RIFF/WAVE file from the body of a fmt chunk and the sample bytes. */
  const wav = (fmt: number[], data: number[]) => {
    const chunks = [...ascii('fmt '), ...le(fmt.length, 4), ...fmt, ...ascii('data'), ...le(data.length, 4), ...data, ...(data.length % 2 ? [0] : [])];
    return Uint8Array.from([...ascii('RIFF'), ...le(4 + chunks.length, 4), ...ascii('WAVE'), ...chunks]);
  };
  const fmt = (format: number, channels: number, bits: number, rate = 22050) => {
    const block = channels * Math.ceil(bits / 8);
    return [...le(format, 2), ...le(channels, 2), ...le(rate, 4), ...le(rate * block, 4), ...le(block, 2), ...le(bits, 2)];
  };
  /** WAVE_FORMAT_EXTENSIBLE: valid bits, channel mask and the KSDATAFORMAT_SUBTYPE GUID of the format. */
  const extensible = (subformat: number, channels: number, bits: number, valid: number) => [
    ...fmt(0xfffe, channels, bits), ...le(22, 2), ...le(valid, 2), ...le(2 ** channels - 1, 4),
    ...le(subformat, 4), 0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71,
  ];
  const floats = (values: number[], bits: 32 | 64) => values.flatMap(value => {
    const view = new DataView(new ArrayBuffer(bits / 8));
    if (bits === 32) view.setFloat32(0, value, true); else view.setFloat64(0, value, true);
    return Array.from(new Uint8Array(view.buffer));
  });
  const close = (actual: Float32Array, expected: number[]) => {
    expect(actual.length).toBe(expected.length);
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 6));
  };

  it('reads 8-bit unsigned PCM, also with an odd, padded data chunk', () => {
    const decoded = decodeWav(wav(fmt(1, 1, 8), [0, 128, 255]));
    expect(decoded).toMatchObject({ sampleRate: 22050, channels: 1, bitDepth: 8, frames: 3 });
    close(decoded.left, [-128 / 127, 0, 1]);
    expect(Array.from(decoded.right)).toEqual(Array.from(decoded.left));
  });
  it('reads 32-bit integer PCM', () => {
    const decoded = decodeWav(wav(fmt(1, 2, 32), [...le(2147483647, 4), ...le(-2147483648, 4), ...le(0, 4), ...le(1073741824, 4)]));
    expect(decoded).toMatchObject({ channels: 2, bitDepth: 32, frames: 2 });
    close(decoded.left, [1, 0]);
    close(decoded.right, [-1, 0.5]);
  });
  it('reads 32- and 64-bit IEEE float, keeping values beyond full scale and silencing NaN', () => {
    const stereo = decodeWav(wav([...fmt(3, 2, 32), 0, 0], floats([0.5, -0.25, 1.5, NaN], 32)));
    expect(stereo).toMatchObject({ channels: 2, bitDepth: 32, frames: 2 });
    expect(Array.from(stereo.left)).toEqual([0.5, 1.5]);
    expect(Array.from(stereo.right)).toEqual([-0.25, 0]);
    const double = decodeWav(wav(fmt(3, 1, 64), floats([0.125, -1], 64)));
    expect(double).toMatchObject({ channels: 1, bitDepth: 64, frames: 2 });
    expect(Array.from(double.left)).toEqual([0.125, -1]);
  });
  it('reads WAVE_FORMAT_EXTENSIBLE with PCM and float subformats, taking the first two of more channels', () => {
    // 24 valid bits, left-aligned in 32-bit samples.
    const pcm = decodeWav(wav(extensible(1, 2, 32, 24), [...le(0x7fffff00, 4), ...le(-0x80000000, 4), ...le(0x40000000, 4), ...le(-0x40000000, 4)]));
    expect(pcm).toMatchObject({ channels: 2, bitDepth: 24, frames: 2 });
    close(pcm.left, [1, 0.5]);
    close(pcm.right, [-1, -0.5]);
    const mono = decodeWav(wav(extensible(1, 1, 16, 16), [...le(16384, 2), ...le(-32767, 2)]));
    expect(mono).toMatchObject({ channels: 1, bitDepth: 16, frames: 2 });
    close(mono.left, [16384 / 32767, -1]);
    const quad = decodeWav(wav(extensible(3, 4, 32, 32), floats([0.1, 0.2, 0.3, 0.4, -0.1, -0.2, -0.3, -0.4], 32)));
    expect(quad).toMatchObject({ channels: 4, bitDepth: 32, frames: 2 });
    close(quad.left, [0.1, -0.1]);
    close(quad.right, [0.2, -0.2]);
  });
  it('reads 20-bit samples stored in three bytes', () => {
    const decoded = decodeWav(wav(fmt(1, 1, 20), [...le(0x7ffff0, 3), ...le(-0x800000, 3)]));
    expect(decoded).toMatchObject({ bitDepth: 20, frames: 2 });
    close(decoded.left, [0x7ffff0 / 8388607, -8388608 / 8388607]);
  });
  it('rejects other encodings', () => {
    expect(() => decodeWav(wav(fmt(3, 1, 24), [0, 0, 0]))).toThrow(/WAV_FORMAT: Only PCM/);
    expect(() => decodeWav(wav(fmt(1, 1, 64), new Array(8).fill(0)))).toThrow(/WAV_FORMAT: Only PCM/);
    expect(() => decodeWav(wav(fmt(7, 1, 8), [0xff]))).toThrow(/WAV_FORMAT: Only PCM/); // µ-law
    expect(() => decodeWav(wav(extensible(2, 1, 16, 16), [0, 0]))).toThrow(/WAV_FORMAT: Only PCM/); // ADPCM subformat
    const unknown = extensible(1, 1, 16, 16);
    unknown[30] = 0x11; // not a KSDATAFORMAT_SUBTYPE GUID
    expect(() => decodeWav(wav(unknown, [0, 0]))).toThrow(/WAV_FORMAT: Only PCM/);
  });
});

describe('MIDI import', () => {
  const vlq = (value: number) => {
    const bytes = [value & 0x7f];
    for (let rest = value >>> 7; rest > 0; rest >>>= 7) bytes.unshift((rest & 0x7f) | 0x80);
    return bytes;
  };
  const be = (value: number, size: number) => Array.from({ length: size }, (_, i) => (value >>> (8 * (size - 1 - i))) & 255);
  const chunk = (id: string, data: number[]) => [...ascii(id), ...be(data.length, 4), ...data];
  const smf = (format: number, division: number, ...tracks: number[][]) =>
    Uint8Array.from([...chunk('MThd', [...be(format, 2), ...be(tracks.length, 2), ...be(division, 2)]), ...tracks.flatMap(track => chunk('MTrk', track))]);
  const meta = (type: number, data: number[]) => [0xff, type, ...vlq(data.length), ...data];
  const END = [0, 0xff, 0x2f, 0];
  const note = (start: number, length: number, pitch: number, velocity: number, channel = 0) => ({ start, length, pitch, velocity, channel });

  const conductor = [
    0, ...meta(0x51, [0x07, 0xa1, 0x20]),           // 500 000 µs per quarter: 120 bpm
    0, ...meta(0x58, [3, 2, 24, 8]),                 // 3/4
    0, ...meta(0x59, [0xfd, 1]),                     // three flats, minor: C minor
    ...vlq(1440), ...meta(0x51, [0x09, 0x27, 0xc0]), // 600 000 µs from bar 2: 100 bpm
    ...END,
  ];
  const lead = [
    0, ...meta(0x03, ascii('Lead')),
    0, 0xf0, 5, 0x7e, 0x7f, 0x09, 0x01, 0xf7,        // General MIDI on, a sysex event
    0, ...meta(0x7f, [0x00, 0x00, 0x41]),            // sequencer-specific
    0, 0xc2, 5,                                      // program 5 on channel 3
    0, 0xb2, 7, 100,                                 // volume
    0, 0x92, 60, 100,
    ...vlq(240), 0x82, 60, 64,
    0, 0x92, 64, 80,
    ...vlq(240), 0xe2, 0, 0x40,                      // pitch bend
    0, 0x82, 64, 0,
    ...END,
  ];
  const twoTracks = smf(1, 480, conductor, lead);

  it('reads a format 1 file with tempo changes, time signature, key, track name and program', () => {
    expect(parseMidi(twoTracks)).toEqual({
      format: 1, ppq: 480, bpm: 120,
      tempoChanges: [{ tick: 0, bpm: 120 }, { tick: 1440, bpm: 100 }],
      timeSignature: [3, 4], meterChanges: [{ tick: 0, timeSignature: [3, 4] }], key: { fifths: -3, minor: true }, sonatorKey: null,
      tracks: [{ name: 'Lead', channel: 2, program: 5, notes: [note(0, 240, 60, 100, 2), note(240, 240, 64, 80, 2)] }],
    });
  });
  it('follows running status and takes a note-on with velocity 0 as a note-off', () => {
    const track = [
      0, 0x90, 60, 100,
      0, 64, 90,                                     // E4 on in running status
      ...vlq(96), 60, 0,                             // C4 off as velocity 0
      0, 64, 0,
      0, ...meta(0x06, ascii('marker')),             // running status survives a meta event
      0, 67, 80,
      ...vlq(96), 0x80, 67, 64,
      0, 0xc0, 1, 0, 2,                              // two program changes, the second in running status
      0, 0x90, 72, 50,
      ...vlq(48), 0x90, 72, 0,
      ...END,
    ];
    expect(parseMidi(smf(0, 96, track))).toEqual({
      format: 0, ppq: 96, bpm: 120, tempoChanges: [], timeSignature: [4, 4], meterChanges: [], key: null, sonatorKey: null,
      tracks: [{ name: '', channel: 0, program: 1, notes: [note(0, 96, 60, 100), note(0, 96, 64, 90), note(96, 96, 67, 80), note(192, 48, 72, 50)] }],
    });
  });
  it('pairs overlapping notes of one pitch first in, first out and closes notes left open at the last event', () => {
    const track = [
      0, 0x90, 60, 100,
      ...vlq(96), 0x90, 60, 50,                      // a second C4 while the first sounds
      ...vlq(96), 0x80, 60, 0,                       // ends the first
      ...vlq(96), 0x80, 60, 0,                       // ends the second
      0, 0x90, 62, 70,
      ...vlq(96), 0x90, 62, 71,                      // retriggered just before the first one's note-off
      0, 0x80, 62, 0,
      ...vlq(96), 0x80, 62, 0,
      0, 0x91, 62, 30,                               // the same pitch on another channel, never released
      ...vlq(20), 0x90, 65, 90,                      // never released
      ...vlq(100), 0x90, 67, 90,                     // never released, on the last tick
      ...END,
    ];
    expect(parseMidi(smf(1, 96, track)).tracks).toEqual([{ name: '', channel: 0, program: null, notes: [
      note(0, 192, 60, 100), note(96, 192, 60, 50), note(288, 96, 62, 70), note(384, 96, 62, 71),
      note(480, 120, 62, 30, 1), note(500, 100, 65, 90), note(600, 1, 67, 90),
    ] }]);
  });
  it('splits a format 0 file into one track per channel', () => {
    const song = [
      0, ...meta(0x03, ascii('Song')),
      0, ...meta(0x51, [0x06, 0x8a, 0x1b]),          // 428 571 µs: 140 bpm once rounded
      0, 0xc0, 0,                                    // piano on channel 1
      0, 0xc1, 33,                                   // bass on channel 2
      0, 0x90, 60, 100,
      0, 0x91, 36, 110,
      0, 0x99, 36, 120,                              // kick on channel 10
      ...vlq(96), 0x89, 36, 0,
      0, 0x80, 60, 0,
      0, 0x81, 36, 0,
      ...END,
    ];
    expect(parseMidi(smf(0, 96, song))).toEqual({
      format: 0, ppq: 96, bpm: 140, tempoChanges: [{ tick: 0, bpm: 140 }], timeSignature: [4, 4], meterChanges: [], key: null, sonatorKey: null,
      tracks: [
        { name: 'Channel 1', channel: 0, program: 0, notes: [note(0, 96, 60, 100, 0)] },
        { name: 'Channel 2', channel: 1, program: 33, notes: [note(0, 96, 36, 110, 1)] },
        { name: 'Channel 10', channel: 9, program: null, notes: [note(0, 96, 36, 120, 9)] },
      ],
    });
    // A format 0 file on one channel keeps its track name.
    const solo = smf(0, 96, [0, ...meta(0x03, ascii('Solo')), 0, 0x90, 60, 100, ...vlq(96), 0x80, 60, 0, ...END]);
    expect(parseMidi(solo).tracks.map(track => track.name)).toEqual(['Solo']);
  });
  it('picks the channel most notes use, finds its program in another track, reads Latin-1 names and skips unknown chunks', () => {
    const setup = [0, 0xc3, 24, ...END];                       // nylon guitar on channel 4, in a track without notes
    const flute = [
      0, ...meta(0x03, [0x46, 0x6c, 0xf6, 0x74, 0x65]),        // "Flöte" in Latin-1
      0, 0x93, 72, 90, ...vlq(96), 0x83, 72, 0,
      0, 0x93, 74, 90, ...vlq(96), 0x83, 74, 0,
      0, 0x95, 76, 90, ...vlq(96), 0x85, 76, 0,
      ...END,
    ];
    const tie = [
      0, ...meta(0x03, [0x46, 0x6c, 0xc3, 0xb6, 0x74, 0x65]),  // "Flöte" in UTF-8
      0, 0x97, 60, 90, ...vlq(96), 0x87, 60, 0,
      0, 0x96, 62, 90, ...vlq(96), 0x86, 62, 0,
      ...END,
    ];
    const file = Uint8Array.from([...chunk('MThd', [0, 1, 0, 3, 0, 96]), ...chunk('MTrk', setup), ...chunk('XFIH', [1, 2, 3]), ...chunk('MTrk', flute), ...chunk('MTrk', tie)]);
    expect(parseMidi(file).tracks.map(({ name, channel, program, notes }) => ({ name, channel, program, notes: notes.length }))).toEqual([
      { name: 'Flöte', channel: 3, program: 24, notes: 3 },
      { name: 'Flöte', channel: 6, program: null, notes: 2 }, // a tie goes to the lower channel
    ]);
  });
  it('rejects truncated files and damaged tracks without hanging', () => {
    for (let length = 0; length < twoTracks.length; length++) expect(() => parseMidi(twoTracks.subarray(0, length)), `${length} bytes`).toThrow(/MIDI_FORMAT/);
    // The chunk ends inside an event.
    expect(() => parseMidi(Uint8Array.from([...chunk('MThd', [0, 0, 0, 1, 0, 96]), ...chunk('MTrk', [0, 0x90, 60])]))).toThrow(/MIDI_FORMAT: A track is truncated/);
    // A delta time of five bytes, a data byte without status, a meta event longer than its track.
    expect(() => parseMidi(smf(0, 96, [0x81, 0x81, 0x81, 0x81, 0x01, 0x90, 60, 100, ...END]))).toThrow(/MIDI_FORMAT/);
    expect(() => parseMidi(smf(0, 96, [0, 60, 100, ...END]))).toThrow(/MIDI_FORMAT/);
    expect(() => parseMidi(smf(0, 96, [0, 0xff, 0x01, 0x7f, 0x41]))).toThrow(/MIDI_FORMAT/);
  });
  it('rejects SMPTE time division and files that are not MIDI', () => {
    expect(() => parseMidi(smf(1, 0xe728, conductor))).toThrow(/MIDI_FORMAT: SMPTE/); // 25 frames per second, 40 ticks each
    expect(() => parseMidi(new TextEncoder().encode('RIFF....not a MIDI file'))).toThrow(/MIDI_FORMAT/);
  });
});
