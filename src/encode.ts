// Node-only. Compressed formats are loaded on first use, so the server starts without the WASM encoder.

/** Ogg Vorbis quality from 0 (small) to 10 (best); 5 is transparent for game audio at about 160 kbit/s stereo. */
export const DEFAULT_OGG_QUALITY = 5;

/**
 * Encodes float samples as Ogg Vorbis. Vorbis stores the exact sample count in its granule positions, so a decoded
 * loop has precisely the length it was rendered with, which MP3 cannot promise. `comments` are written as Vorbis
 * comments, such as LOOPSTART and LOOPLENGTH in samples for engines that read loop points from them.
 */
export async function encodeOgg(left: Float32Array, right: Float32Array, sampleRate: number, options: { quality?: number; channels?: 1 | 2; comments?: Record<string, string> } = {}): Promise<Uint8Array> {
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
  // The encoder cannot write comments, so they are put into its output afterwards.
  return options.comments ? writeOggComments(concat(parts), options.comments) : concat(parts);
}

export interface OggInfo { channels: number; sampleRate: number; frames: number; pages: number }

/** Reads the facts of an Ogg Vorbis file from its pages: channel count, sample rate and exact length in frames. */
export function readOggInfo(bytes: Uint8Array): OggInfo {
  const pages = oggPages(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let frames = 0;
  for (const page of pages) {
    const granule = Number(view.getBigInt64(page.start + 6, true));
    if (granule > 0) frames = granule;
  }
  // The first page holds the Vorbis identification header: \x01vorbis, version, channels, rate.
  const id = pages[0].body;
  return { channels: bytes[id + 11], sampleRate: view.getUint32(id + 12, true), frames, pages: pages.length };
}

export interface OggComments { vendor: string; comments: Record<string, string> }

/**
 * Reads the vendor string and comments of an Ogg Vorbis file. Vorbis compares names without case, so they come back
 * upper-cased; a name that occurs twice keeps its first value.
 */
export function readOggComments(bytes: Uint8Array): OggComments {
  const [, comment] = headerPackets(bytes, oggPages(bytes), 2);
  return parseComments(comment.data);
}

/**
 * Replaces all comments of an Ogg Vorbis file, keeping its vendor string unless one is given. Names are ASCII without
 * "=", values any text. The comment and setup headers move to fresh pages; later pages keep their granule positions and
 * payloads and change only in sequence number and CRC. In a file of several streams, the first one is changed.
 */
export function writeOggComments(bytes: Uint8Array, comments: Record<string, string>, vendor?: string): Uint8Array {
  const pages = oggPages(bytes);
  const [id, comment, setup] = headerPackets(bytes, pages, 3);
  // Vorbis puts the identification header alone on the first page and starts the audio on a fresh page.
  if (id.page !== 0 || !id.endsPage || !setup.endsPage) throw new Error('OGG_FORMAT: The Vorbis headers do not end with their pages.');
  const serial = pages[0].serial, last = pages[setup.page];
  const packet = commentPacket(vendor ?? parseComments(comment.data).vendor, comments);
  const fresh = headerPages([packet, setup.data], serial, pages[0].sequence + 1, last.flags & END_OF_STREAM);
  const shift = pages[0].sequence + fresh.length - last.sequence;
  const out: Uint8Array[] = [];
  let placed = false;
  pages.forEach((page, index) => {
    const raw = bytes.subarray(page.start, page.end);
    if (index === 0 || page.serial !== serial) out.push(raw);
    else if (index > setup.page) out.push(shift ? withSequence(raw, page.sequence + shift) : raw);
    else if (!placed) { out.push(...fresh); placed = true; }
  });
  return concat(out);
}

const CONTINUED = 1, END_OF_STREAM = 4;

interface OggPage { start: number; body: number; end: number; flags: number; serial: number; sequence: number; lacing: Uint8Array }

/** Splits a file into its pages; anything but a run of complete Ogg pages is rejected. */
function oggPages(bytes: Uint8Array): OggPage[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pages: OggPage[] = [];
  let start = 0;
  while (start + 27 <= bytes.length && view.getUint32(start) === 0x4f676753 && bytes[start + 4] === 0) {
    const body = start + 27 + bytes[start + 26];
    if (body > bytes.length) break;
    const lacing = bytes.subarray(start + 27, body);
    const end = lacing.reduce((sum, value) => sum + value, body);
    if (end > bytes.length) break;
    pages.push({ start, body, end, flags: bytes[start + 5], serial: view.getUint32(start + 14, true), sequence: view.getUint32(start + 18, true), lacing });
    start = end;
  }
  if (!pages.length || start !== bytes.length) throw new Error('OGG_FORMAT: Not a complete Ogg file.');
  return pages;
}

/**
 * Reassembles the first packets of the stream that opens the file. A lacing value below 255 ends a packet, so one can
 * span pages; other streams' pages are passed over. `page` is the index of the page a packet ends on.
 */
function headerPackets(bytes: Uint8Array, pages: OggPage[], count: number) {
  const serial = pages[0].serial;
  const packets: { data: Uint8Array; page: number; endsPage: boolean }[] = [];
  let parts: Uint8Array[] = [];
  for (let index = 0; index < pages.length && packets.length < count; index++) {
    const page = pages[index];
    if (page.serial !== serial) continue;
    let start = page.body, position = page.body;
    for (const value of page.lacing) {
      position += value;
      if (value === 255) continue;
      parts.push(bytes.subarray(start, position));
      packets.push({ data: concat(parts), page: index, endsPage: position === page.end });
      parts = []; start = position;
      if (packets.length === count) break;
    }
    parts.push(bytes.subarray(start, position));
  }
  // Identification, comment and setup headers: packet types 1, 3 and 5, each followed by "vorbis".
  packets.forEach((packet, index) => {
    if (packet.data.length < 7 || packet.data[0] !== 2 * index + 1 || String.fromCharCode(...packet.data.subarray(1, 7)) !== 'vorbis') throw new Error('OGG_FORMAT: Not an Ogg Vorbis file.');
  });
  if (packets.length < count) throw new Error('OGG_FORMAT: The Vorbis headers are incomplete.');
  return packets;
}

/** Reads a comment header: vendor, then a list of NAME=value fields, each with a 32-bit length before it. */
function parseComments(packet: Uint8Array): OggComments {
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const decoder = new TextDecoder();
  let offset = 7;
  const length = () => {
    if (offset + 4 > packet.length) throw new Error('OGG_FORMAT: The Vorbis comment header is damaged.');
    offset += 4;
    return view.getUint32(offset - 4, true);
  };
  const text = () => {
    const size = length();
    if (offset + size > packet.length) throw new Error('OGG_FORMAT: The Vorbis comment header is damaged.');
    offset += size;
    return decoder.decode(packet.subarray(offset - size, offset));
  };
  const vendor = text(), comments: Record<string, string> = {};
  for (let count = length(); count > 0; count--) {
    const field = text(), equals = field.indexOf('=');
    const name = field.slice(0, equals).toUpperCase();
    if (equals > 0 && !Object.hasOwn(comments, name)) comments[name] = field.slice(equals + 1);
  }
  return { vendor, comments };
}

/** Builds a comment header: \x03vorbis, vendor, the NAME=value fields as UTF-8 and the framing bit. */
function commentPacket(vendor: string, comments: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const u32 = (value: number) => { const bytes = new Uint8Array(4); new DataView(bytes.buffer).setUint32(0, value, true); return bytes; };
  const text = (value: string) => { const bytes = encoder.encode(value); return [u32(bytes.length), bytes]; };
  const entries = Object.entries(comments);
  const fields = entries.flatMap(([name, value]) => {
    if (!/^[\x20-\x3c\x3e-\x7d]+$/.test(name)) throw new Error(`OGG_COMMENT: "${name}" is not a Vorbis comment name: use ASCII without "=".`);
    return text(`${name}=${value}`);
  });
  return concat([Uint8Array.of(3, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73), ...text(vendor), u32(entries.length), ...fields, Uint8Array.of(1)]);
}

/** Lays packets out on fresh pages of at most 255 segments, with granule position 0 as Vorbis wants for headers. */
function headerPages(packets: Uint8Array[], serial: number, sequence: number, lastFlags: number): Uint8Array[] {
  // A packet is cut into 255-byte segments; a shorter one, possibly empty, ends it.
  const lacing: number[] = [];
  for (const packet of packets) {
    for (let rest = packet.length; rest >= 255; rest -= 255) lacing.push(255);
    lacing.push(packet.length % 255);
  }
  const data = concat(packets), pages: Uint8Array[] = [];
  for (let first = 0, offset = 0; first < lacing.length; first += 255) {
    const segments = lacing.slice(first, first + 255);
    const size = segments.reduce((sum, value) => sum + value, 0);
    const page = new Uint8Array(27 + segments.length + size), view = new DataView(page.buffer);
    page.set([0x4f, 0x67, 0x67, 0x53]); // OggS, version 0
    page[5] = (first > 0 && lacing[first - 1] === 255 ? CONTINUED : 0) | (first + 255 >= lacing.length ? lastFlags : 0);
    view.setUint32(14, serial, true);
    view.setUint32(18, (sequence + pages.length) >>> 0, true);
    page[26] = segments.length;
    page.set(segments, 27);
    page.set(data.subarray(offset, offset + size), 27 + segments.length);
    offset += size;
    pages.push(sealPage(page));
  }
  return pages;
}

/** A copy of a page with another sequence number. */
function withSequence(page: Uint8Array, sequence: number): Uint8Array {
  const copy = page.slice();
  new DataView(copy.buffer).setUint32(18, sequence >>> 0, true);
  return sealPage(copy);
}

let crcTable: Uint32Array | undefined;

/** Stores the page's CRC: Ogg's CRC-32 (polynomial 0x04c11db7, initial value 0, unreflected) with the field zeroed. */
function sealPage(page: Uint8Array): Uint8Array {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let value = i << 24;
      for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
      crcTable[i] = value;
    }
  }
  page.fill(0, 22, 26);
  let crc = 0;
  for (const byte of page) crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ byte];
  new DataView(page.buffer, page.byteOffset).setUint32(22, crc >>> 0, true);
  return page;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}
