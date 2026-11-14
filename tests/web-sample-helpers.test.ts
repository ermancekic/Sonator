import { describe, expect, it } from 'vitest';
import { prepareSample } from '../src/samples.js';
import type { SampleInfo } from '../src/types.js';
import {
  base64ToBytes, base64ToFloat32, bytesToBase64, decodePreparedSamples, fileStem, parseRoot, rootText, sampleChanges, sampleDraft, sampleSeconds,
} from '../web/sample-helpers.js';

const info = (extra: Partial<SampleInfo> = {}): SampleInfo => ({
  id: 'sample-1', projectId: 'p', name: 'Kick', sampleRate: 44100, frames: 44100, root: 60, trim: { start: 0, end: 44100 }, loop: null,
  fadeIn: 0, fadeOut: 0.005, gain: 0, source: 'own recording', license: 'CC0', createdAt: '2026-01-01T00:00:00Z', ...extra,
});

describe('sample transport', () => {
  it('round-trips bytes through base64, also for long buffers', () => {
    const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) % 256);
    const text = bytesToBase64(bytes);
    expect(text).toBe(Buffer.from(bytes).toString('base64'));
    expect(base64ToBytes(text)).toEqual(bytes);
  });

  it('decodes little-endian floats the way the server encodes them, each in a buffer of its own', () => {
    const floats = new Float32Array([0, 0.5, -1, 0.25, 1e-3]);
    const text = Buffer.from(floats.buffer).toString('base64');
    const decoded = base64ToFloat32(text);
    expect([...decoded]).toEqual([...floats]);
    expect(decoded.byteOffset).toBe(0);
    expect(decoded.buffer.byteLength).toBe(floats.byteLength);
  });

  it('turns the prepared samples of a project into what the renderer plays', () => {
    const sample = prepareSample(info({ frames: 4, trim: { start: 0, end: 4 }, fadeOut: 0, loop: { start: 1, end: 3 } }), new Float32Array([0.1, 0.2, 0.3, 0.4]));
    const data = Buffer.from(sample.data.buffer, sample.data.byteOffset, sample.data.byteLength).toString('base64');
    const decoded = decodePreparedSamples({ signature: 'abc', samples: { 'sample-1': { sampleRate: 44100, root: 60, loopStart: 1, loopEnd: 3, data } } });
    expect([...decoded.keys()]).toEqual(['sample-1']);
    const entry = decoded.get('sample-1')!;
    expect({ ...entry, data: [...entry.data] }).toEqual({ ...sample, data: [...sample.data] });
    expect(decodePreparedSamples({ signature: '', samples: {} }).size).toBe(0);
  });
});

describe('sample names and root notes', () => {
  it('takes the file name without folders and extension as the name', () => {
    expect(fileStem('kick_01.wav')).toBe('kick_01');
    expect(fileStem('C:\\Sounds\\Drums\\snare.WAV')).toBe('snare');
    expect(fileStem('loops/bass line.final.wav')).toBe('bass line.final');
    expect(fileStem('song.mid')).toBe('song');
  });

  it('reads root notes as names or MIDI numbers', () => {
    expect(parseRoot('C4')).toBe(60);
    expect(parseRoot(' a4 ')).toBe(69);
    expect(parseRoot('Bb2')).toBe(46);
    expect(parseRoot('62')).toBe(62);
    expect(parseRoot('61,5')).toBe(61.5);
    expect(parseRoot('128')).toBeNull();
    expect(parseRoot('-1')).toBeNull();
    expect(parseRoot('H4')).toBeNull();
    expect(parseRoot('')).toBeNull();
    expect(rootText(60)).toBe('C4');
    expect(rootText(61.5)).toBe('61.5');
    expect(parseRoot(rootText(70))).toBe(70);
  });

  it('measures how long a trimmed sample plays', () => {
    expect(sampleSeconds(info({ trim: { start: 22050, end: 44100 } }))).toBe(0.5);
    expect(sampleSeconds(info())).toBe(1);
  });
});

describe('sample settings form', () => {
  it('changes nothing for an untouched form, even where seconds do not divide into frames', () => {
    const odd = info({ frames: 44099, trim: { start: 7, end: 44099 }, loop: { start: 3, end: 30001 } });
    expect(sampleChanges(odd, sampleDraft(odd))).toEqual({ changes: {} });
  });

  it('sends only what changed, with typed seconds as frames', () => {
    const sample = info();
    const draft = { ...sampleDraft(sample), name: ' Kick 2 ', root: 'A3', gain: '-3', trimStart: '0.1', loop: true, loopStart: '0.2', loopEnd: '0.5' };
    expect(sampleChanges(sample, draft)).toEqual({ changes: { name: 'Kick 2', root: 57, gain: -3, trim: { start: 4410, end: 44100 }, loop: { start: 8820, end: 22050 } } });
    expect(sampleChanges(info({ loop: { start: 0, end: 100 } }), { ...sampleDraft(info({ loop: { start: 0, end: 100 } })), loop: false })).toEqual({ changes: { loop: null } });
  });

  it('snaps an end typed a hair past the sample to its end', () => {
    const sample = info({ frames: 44099, trim: { start: 0, end: 22050 } });
    expect(sampleChanges(sample, { ...sampleDraft(sample), trimEnd: '1' })).toEqual({ changes: { trim: { start: 0, end: 44099 } } });
  });

  it('refuses settings the server would reject', () => {
    const sample = info();
    const draft = sampleDraft(sample);
    expect(sampleChanges(sample, { ...draft, name: ' ' })).toHaveProperty('error');
    expect(sampleChanges(sample, { ...draft, root: 'X9' })).toHaveProperty('error');
    expect(sampleChanges(sample, { ...draft, gain: '30' })).toHaveProperty('error');
    expect(sampleChanges(sample, { ...draft, trimStart: '0.8', trimEnd: '0.5' })).toMatchObject({ params: { seconds: '1' } });
    expect(sampleChanges(sample, { ...draft, trimEnd: '2' })).toHaveProperty('error');
    expect(sampleChanges(sample, { ...draft, loop: true, loopStart: '0.5', loopEnd: '0.4' })).toHaveProperty('error');
    expect(sampleChanges(sample, { ...draft, trimEnd: '0.5', loop: true, loopEnd: '0.8' })).toMatchObject({ params: { seconds: '0.5' } });
    expect(sampleChanges(sample, { ...draft, fadeIn: '0.6', fadeOut: '0.6' })).toHaveProperty('error');
    expect(sampleChanges(sample, { ...draft, source: '' })).toHaveProperty('error');
    expect(sampleChanges(sample, { ...draft, license: ' ' })).toHaveProperty('error');
  });
});
