// Node-only. Compressed formats are loaded on first use, so the server starts without the WASM encoder.

/** Ogg Vorbis quality from 0 (small) to 10 (best); 5 is transparent for game audio at about 160 kbit/s stereo. */
export const DEFAULT_OGG_QUALITY = 5;

/**
 * Encodes float samples as Ogg Vorbis. Vorbis stores the exact sample count in its granule positions, so a decoded
 * loop has precisely the length it was rendered with, which MP3 cannot promise.
 */
export async function encodeOgg(left: Float32Array, right: Float32Array, sampleRate: number, options: { quality?: number; channels?: 1 | 2 } = {}): Promise<Uint8Array> {
  const { createOggEncoder } = await import('wasm-media-encoders');
  const encoder = await createOggEncoder();
  const channels = options.channels ?? 2;
  encoder.configure({ channels, sampleRate, vbrQuality: options.quality ?? DEFAULT_OGG_QUALITY });
  let mono: Float32Array | null = null;
  if (channels === 1) {
    mono = new Float32Array(left.length);
    for (let i = 0; i < left.length; i++) mono[i] = (left[i] + right[i]) * 0.5;
  }
  const parts: Uint8Array[] = [];
  const chunk = 16384;
  for (let i = 0; i < left.length; i += chunk) {
    const block = mono ? [mono.subarray(i, i + chunk)] : [left.subarray(i, i + chunk), right.subarray(i, i + chunk)];
    // The bytes live in the encoder's memory and are overwritten by the next call, so they are copied out.
    parts.push(encoder.encode(block).slice());
  }
  parts.push(encoder.finalize().slice());
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}

export interface OggInfo { channels: number; sampleRate: number; frames: number; pages: number }

/** Reads the facts of an Ogg Vorbis file from its pages: channel count, sample rate and exact length in frames. */
export function readOggInfo(bytes: Uint8Array): OggInfo {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  let offset = 0, pages = 0, frames = 0, channels = 0, sampleRate = 0;
  while (offset + 27 <= bytes.length && tag(offset) === 'OggS') {
    const granule = Number(view.getBigInt64(offset + 6, true));
    const segments = bytes[offset + 26];
    let size = 0;
    for (let s = 0; s < segments; s++) size += bytes[offset + 27 + s];
    const body = offset + 27 + segments;
    // The first page holds the Vorbis identification header: \x01vorbis, version, channels, rate.
    if (pages === 0) { channels = bytes[body + 11]; sampleRate = view.getUint32(body + 12, true); }
    if (granule > 0) frames = granule;
    pages++;
    offset = body + size;
  }
  if (!pages || offset !== bytes.length) throw new Error('OGG_FORMAT: Not a complete Ogg file.');
  return { channels, sampleRate, frames, pages };
}
