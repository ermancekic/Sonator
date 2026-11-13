// Browser-safe WAV (RIFF PCM) writer and reader.

export interface WavOptions {
  bitDepth?: 16 | 24;
  /** 1 mixes left and right down to mono. */
  channels?: 1 | 2;
  /** Sample range that repeats, written as a `smpl` chunk for engines that read loop points. end is exclusive. */
  loop?: { start: number; end: number };
}

/** Encodes float samples (-1..1) as PCM. Values beyond full scale are clipped. Rounding is deterministic: no dither. */
export function encodeWav(left: Float32Array, right: Float32Array, sampleRate: number, options: WavOptions = {}): Uint8Array {
  const bitDepth = options.bitDepth ?? 16;
  const channels = options.channels ?? 2;
  const frames = left.length;
  const bytesPerSample = bitDepth / 8;
  const dataBytes = frames * channels * bytesPerSample;
  const smplBytes = options.loop ? 8 + 36 + 24 : 0;
  const bytes = new Uint8Array(44 + dataBytes + (dataBytes & 1) + smplBytes);
  const view = new DataView(bytes.buffer);
  const tag = (offset: number, text: string) => { for (let i = 0; i < 4; i++) bytes[offset + i] = text.charCodeAt(i); };
  tag(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); tag(8, 'WAVE');
  tag(12, 'fmt '); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true); view.setUint16(34, bitDepth, true);
  tag(36, 'data'); view.setUint32(40, dataBytes, true);
  const scale = bitDepth === 16 ? 32767 : 8388607;
  let offset = 44;
  const put = (value: number) => {
    const clipped = value > 1 ? 1 : value < -1 ? -1 : value;
    const sample = Math.round(clipped * scale);
    if (bitDepth === 16) { view.setInt16(offset, sample, true); offset += 2; }
    else { bytes[offset] = sample & 255; bytes[offset + 1] = (sample >> 8) & 255; bytes[offset + 2] = (sample >> 16) & 255; offset += 3; }
  };
  for (let i = 0; i < frames; i++) {
    if (channels === 1) put((left[i] + right[i]) * 0.5);
    else { put(left[i]); put(right[i]); }
  }
  if (options.loop) {
    offset = 44 + dataBytes + (dataBytes & 1);
    tag(offset, 'smpl'); view.setUint32(offset + 4, 60, true);
    view.setUint32(offset + 16, Math.round(1e9 / sampleRate), true); // sample period in ns
    view.setUint32(offset + 20, 60, true);                            // MIDI unity note
    view.setUint32(offset + 36, 1, true);                             // one loop
    const loop = offset + 44;
    view.setUint32(loop + 8, options.loop.start, true);
    view.setUint32(loop + 12, Math.max(options.loop.start, options.loop.end - 1), true); // inclusive end
  }
  return bytes;
}

export interface DecodedWav { sampleRate: number; channels: number; bitDepth: number; frames: number; left: Float32Array; right: Float32Array; loop?: { start: number; end: number } }

/** Reads 16- and 24-bit PCM WAV files as written by encodeWav (and most other tools). */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('WAV_FORMAT: Not a RIFF/WAVE file.');
  let sampleRate = 0, channels = 0, bitDepth = 0, dataOffset = -1, dataBytes = 0;
  let loop: DecodedWav['loop'];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = tag(offset), size = view.getUint32(offset + 4, true), body = offset + 8;
    if (id === 'fmt ') {
      if (view.getUint16(body, true) !== 1) throw new Error('WAV_FORMAT: Only PCM WAV files are supported.');
      channels = view.getUint16(body + 2, true); sampleRate = view.getUint32(body + 4, true); bitDepth = view.getUint16(body + 14, true);
    } else if (id === 'data') { dataOffset = body; dataBytes = Math.min(size, bytes.length - body); }
    else if (id === 'smpl' && size >= 60 && view.getUint32(body + 28, true) > 0) loop = { start: view.getUint32(body + 44, true), end: view.getUint32(body + 48, true) + 1 };
    offset = body + size + (size & 1);
  }
  if (dataOffset < 0 || !channels || (bitDepth !== 16 && bitDepth !== 24)) throw new Error('WAV_FORMAT: Missing fmt or data chunk, or unsupported bit depth.');
  const bytesPerSample = bitDepth / 8;
  const frames = Math.floor(dataBytes / (channels * bytesPerSample));
  const left = new Float32Array(frames), right = new Float32Array(frames);
  const read = (offset: number) => bitDepth === 16
    ? view.getInt16(offset, true) / 32767
    : ((bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)) << 8 >> 8) / 8388607;
  for (let i = 0; i < frames; i++) {
    const base = dataOffset + i * channels * bytesPerSample;
    left[i] = read(base);
    right[i] = channels > 1 ? read(base + bytesPerSample) : left[i];
  }
  return { sampleRate, channels, bitDepth, frames, left, right, ...(loop ? { loop } : {}) };
}
