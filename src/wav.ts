// Browser-safe WAV (RIFF) writer and reader.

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

const PCM = 1, FLOAT = 3, EXTENSIBLE = 0xfffe;
/** Bytes 4-15 of the KSDATAFORMAT_SUBTYPE GUIDs; the first four hold the format code (1 PCM, 3 float). */
const SUBTYPE_TAIL = [0x00, 0x00, 0x10, 0x00, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];

/**
 * Reads PCM (8-bit unsigned up to 32-bit) and IEEE float (32 or 64 bit) WAV files, also as WAVE_FORMAT_EXTENSIBLE.
 * Integers are scaled so full positive scale is 1, as encodeWav writes it; floats pass through, NaN and infinity as 0.
 * Of more than two channels the first two are read. channels and bitDepth report the source.
 */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  if (bytes.length < 44 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('WAV_FORMAT: Not a RIFF/WAVE file.');
  let format = 0, sampleRate = 0, channels = 0, container = 0, bitDepth = 0, dataOffset = -1, dataBytes = 0;
  let loop: DecodedWav['loop'];
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = tag(offset), size = view.getUint32(offset + 4, true), body = offset + 8;
    if (id === 'fmt ' && size >= 16 && body + 16 <= bytes.length) {
      format = view.getUint16(body, true); channels = view.getUint16(body + 2, true); sampleRate = view.getUint32(body + 4, true);
      // Samples fill whole bytes, so 20-bit samples sit left-aligned in three.
      bitDepth = view.getUint16(body + 14, true); container = Math.ceil(bitDepth / 8) * 8;
      if (format === EXTENSIBLE) {
        // The extension names the format in a GUID and may count fewer valid bits than each sample holds.
        const known = size >= 40 && body + 40 <= bytes.length && SUBTYPE_TAIL.every((value, i) => bytes[body + 28 + i] === value);
        format = known ? view.getUint32(body + 24, true) : 0;
        const valid = known ? view.getUint16(body + 18, true) : 0;
        if (valid > 0 && valid < bitDepth) bitDepth = valid;
      }
    } else if (id === 'data') { dataOffset = body; dataBytes = Math.min(size, bytes.length - body); }
    else if (id === 'smpl' && size >= 60 && body + 52 <= bytes.length && view.getUint32(body + 28, true) > 0) loop = { start: view.getUint32(body + 44, true), end: view.getUint32(body + 48, true) + 1 };
    offset = body + size + (size & 1);
  }
  if (dataOffset < 0 || !channels) throw new Error('WAV_FORMAT: Missing fmt or data chunk.');
  const float = format === FLOAT && (container === 32 || container === 64);
  if (!float && !(format === PCM && container >= 8 && container <= 32)) throw new Error('WAV_FORMAT: Only PCM (8 to 32 bit) and IEEE float (32 or 64 bit) WAV files are supported.');
  const bytesPerSample = container / 8;
  const frames = Math.floor(dataBytes / (channels * bytesPerSample));
  const left = new Float32Array(frames), right = new Float32Array(frames);
  const finite = (value: number) => Number.isFinite(value) ? value : 0;
  const read: (offset: number) => number = float
    ? container === 32 ? offset => finite(view.getFloat32(offset, true)) : offset => finite(view.getFloat64(offset, true))
    : container === 8 ? offset => (bytes[offset] - 128) / 127 // 8-bit WAV is unsigned around 128
    : container === 16 ? offset => view.getInt16(offset, true) / 32767
    : container === 24 ? offset => ((bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)) << 8 >> 8) / 8388607
    : offset => view.getInt32(offset, true) / 2147483647;
  for (let i = 0; i < frames; i++) {
    const base = dataOffset + i * channels * bytesPerSample;
    left[i] = read(base);
    right[i] = channels > 1 ? read(base + bytesPerSample) : left[i];
  }
  return { sampleRate, channels, bitDepth, frames, left, right, ...(loop ? { loop } : {}) };
}
