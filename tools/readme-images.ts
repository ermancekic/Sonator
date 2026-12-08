// Draws the README banners and the inspection images in docs/assets with Sonator itself: a demo song and a demo coin
// are written here, mixed and inspected through Studio as an agent's would be, and the banners show the song's own
// spectrogram and waveform in the analysis plots' palette and pixel font. Deterministic: the same code gives the same
// files. Run from the repository: npx tsx tools/readme-images.ts
import { writeFileSync } from 'node:fs';
import { powerSpectrum } from '../src/dsp/fft.js';
import { powerToDb } from '../src/dsp/math.js';
import { createRenderer, renderAll } from '../src/dsp/render.js';
import { applyOperations, createDocument, fullScope } from '../src/engine.js';
import { encodePng } from '../src/images.js';
import { COLORS, createCanvas, drawText, fillRect, heat, textWidth, waveColumns, type Canvas, type Color } from '../src/plots.js';
import { Store } from '../src/store.js';
import { Studio } from '../src/studio.js';
import type { Operation } from '../src/types.js';

/** The banners are pixel art: everything sits on this grid. */
const UNIT = 4;
const snap = (value: number) => Math.round(value / UNIT) * UNIT;
const save = (name: string, png: Buffer) => writeFileSync(new URL(`../docs/assets/${name}`, import.meta.url), png);

// --- the demo assets ------------------------------------------------------------------------------------------------

const store = new Store(':memory:');
const studio = new Studio(store);
const project = store.createProject({ name: 'README', preset: 'chiptune-16bit' });

/** A 16-bar level theme in A minor: a chip lead, a pulse arpeggio and a triangle bass that follow the chord track, chip drums. */
const song = store.createAsset({
  projectId: project.id, name: 'Demo level theme', kind: 'music', bpm: 132, key: { tonic: 'A', scale: 'minor' }, bars: 16,
  tracks: [{ id: 'lead', preset: 'chip-lead' }, { id: 'arp', preset: 'chip-pulse-12' }, { id: 'bass', preset: 'chip-triangle' }, { id: 'drums', kind: 'drums', kit: 'chip' }],
});
const melody = [
  'E5:6 D5:2 C5:4 E5:4', 'F5:6 E5:2 F5:4 A5:4', 'G5:6 F5:2 E5:4 G5:4', 'D5:8 B4:4 r:4',
  'E5:4 A5:4 A5:2 G5:2 E5:4', 'F5:4 C5:4 A4:4 C5:4', 'E5:4 G5:4 C6:4 B5:2 A5:2', 'B5:8 G5:4 r:4',
  'A5:6 G5:2 F5:4 C5:4', 'B5:6 A5:2 G5:4 D5:4', 'G5:6 F5:2 E5:4 B4:4', 'A4:6 B4:2 G#4:4 r:4',
  'E5:6 D5:2 C5:4 E5:4', 'F5:6 E5:2 F5:4 A5:4', 'G5:4 E5:4 C5:4 E5:4', 'D5:4 B4:4 G4:4 r:4',
];
const every = (token: string) => Array<string>(16).fill(token).join(' ');
const operations: Operation[] = [
  {
    op: 'set_plan', sections: [{ name: 'A', from: 1, to: 8, energy: 3 }, { name: 'B', from: 9, to: 16, energy: 4 }],
    roles: [{ trackId: 'lead', role: 'melody' }, { trackId: 'arp', role: 'arp' }, { trackId: 'bass', role: 'bass' }],
    chords: 'Am | F | C | G | Am | F | C | G | F | G | Em | Am E | Am | F | C | G',
  },
  { op: 'add_pattern', trackId: 'lead', id: 'L', bars: 16 },
  { op: 'write_notes', trackId: 'lead', patternId: 'L', lines: [melody.join(' | ')] },
  { op: 'arrange', trackId: 'lead', sequence: `L ${Array<string>(15).fill('_').join(' ')}` },
  { op: 'add_pattern', trackId: 'arp', id: 'P', follow: 'chord' },
  { op: 'write_notes', trackId: 'arp', patternId: 'P', relativeTo: 'chord', octave: 4, lines: ['1:2 3:2 5:2 3:2 1:2 3:2 5:2 3:2'] },
  { op: 'arrange', trackId: 'arp', sequence: every('P') },
  { op: 'add_pattern', trackId: 'bass', id: 'B', follow: 'chord' },
  { op: 'write_notes', trackId: 'bass', patternId: 'B', relativeTo: 'chord', octave: 2, lines: ['1:2 r:2 1:2 8:2 1:2 r:2 1:2 8:2'] },
  { op: 'arrange', trackId: 'bass', sequence: every('B') },
  { op: 'add_pattern', trackId: 'drums', id: 'D' },
  { op: 'write_drums', trackId: 'drums', patternId: 'D', lanes: { kick: 'x-------x-x-----', snare: '----x-------x---', hat: 'x-x-x-x-x-x-x-x-' } },
  { op: 'add_pattern', trackId: 'drums', id: 'F' },
  { op: 'write_drums', trackId: 'drums', patternId: 'F', lanes: { kick: 'x-------x-------', snare: '----x-----xx----', hat: 'x-x-x-x-x-x-----', 'tom-high': '------------x-x-', 'tom-low': '-------------x-x' } },
  { op: 'arrange', trackId: 'drums', sequence: 'D D D D D D D F D D D D D D D F' },
];
const written = store.apply(song.asset.id, {
  expectedRevision: song.revision.id, requestId: 'write', editScope: { allowStructureChanges: true, allowSongSettings: true, allowMixChanges: true }, operations,
});
await studio.balance(song.asset.id, { expectedRevision: written.revision.id, requestId: 'balance' });
const coin = store.createAsset({ projectId: project.id, name: 'Demo coin', kind: 'sfx', category: 'coin', seed: 1 });
await studio.normalize(coin.asset.id, { expectedRevision: coin.revision.id, requestId: 'normalize' });

// --- drawing helpers ------------------------------------------------------------------------------------------------

/** Which pixels a text in the plots' 5x7 font covers at `scale` (nearest neighbour), as a mask the size of the canvas. */
function textMask(canvas: Canvas, x: number, y: number, text: string, scale: number): Uint8Array {
  const stencil = createCanvas(canvas.width, canvas.height, [0, 0, 0]);
  drawText(stencil, x, y, text, [255, 255, 255], scale);
  const mask = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < mask.length; i++) mask[i] = stencil.data[i * 4] > 0 ? 1 : 0;
  return mask;
}
/** The mask grown by `radius` pixels in every direction (a square brush), for outlines. */
function grow(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const wide = new Uint8Array(mask.length), out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let on = 0;
    for (let dx = -radius; dx <= radius && !on; dx++) { const px = x + dx; if (px >= 0 && px < width && mask[y * width + px]) on = 1; }
    wide[y * width + x] = on;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let on = 0;
    for (let dy = -radius; dy <= radius && !on; dy++) { const py = y + dy; if (py >= 0 && py < height && wide[py * width + x]) on = 1; }
    out[y * width + x] = on;
  }
  return out;
}
function paint(canvas: Canvas, mask: Uint8Array, color: (x: number, y: number) => Color, offset: [number, number] = [0, 0], alpha = 1) {
  const { width, height, data } = canvas;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!mask[y * width + x]) continue;
    const px = x + offset[0], py = y + offset[1];
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const [r, g, b] = color(x, y), i = (py * width + px) * 4;
    data[i] += (r - data[i]) * alpha; data[i + 1] += (g - data[i + 1]) * alpha; data[i + 2] += (b - data[i + 2]) * alpha;
  }
}
const OUTLINE: Color = [12, 6, 24];
/** A text with a dark outline and a drop shadow; color picks the fill per pixel. */
function label(canvas: Canvas, y: number, text: string, scale: number, color: (x: number, y: number, x0: number) => Color) {
  const x0 = snap((canvas.width - textWidth(text, scale)) / 2);
  const mask = textMask(canvas, x0, y, text, scale);
  const outline = grow(mask, canvas.width, canvas.height, UNIT);
  paint(canvas, outline, () => OUTLINE, [UNIT, UNIT], 0.8);
  paint(canvas, outline, () => OUTLINE);
  paint(canvas, mask, (x, py) => color(x, py, x0));
}
/** The colour of each character of a text, by the character a pixel falls into. */
const byCharacter = (text: string, scale: number, colorOf: (char: string, index: number, y: number) => Color) =>
  (x: number, y: number, x0: number) => { const index = Math.min(text.length - 1, Math.max(0, Math.floor((x - x0) / (6 * scale)))); return colorOf(text[index], index, y); };
const NAME_TOP: Color = [252, 253, 191], NAME_BOTTOM: Color = [240, 110, 108];
/** The name's fill: row by row of the font from the palette's pale yellow into coral, the bright end of the spectrogram. */
const nameGradient = (top: number, scale: number) => (y: number): Color => {
  const t = Math.min(1, Math.max(0, Math.floor((y - top) / scale) / 6));
  return [NAME_TOP[0] + (NAME_BOTTOM[0] - NAME_TOP[0]) * t, NAME_TOP[1] + (NAME_BOTTOM[1] - NAME_TOP[1]) * t, NAME_TOP[2] + (NAME_BOTTOM[2] - NAME_TOP[2]) * t];
};

// --- the banners ----------------------------------------------------------------------------------------------------

/**
 * A spectrogram of the first `seconds` filling the canvas in cells of UNIT pixels: time to the right, log frequency
 * upwards, in the plots' palette with `floorDb` as black. The audio is scaled to a full-scale peak first.
 */
function spectrogram(canvas: Canvas, mono: Float32Array, sampleRate: number, seconds: number, fMin: number, fMax: number, floorDb: number) {
  const columns = canvas.width / UNIT, rows = canvas.height / UNIT, size = 4096;
  let peak = 0;
  for (const sample of mono) peak = Math.max(peak, Math.abs(sample));
  const audio = mono.map(sample => sample / peak);
  const re = new Float64Array(size), im = new Float64Array(size), spectrum = new Float64Array(size / 2 + 1);
  for (let column = 0; column < columns; column++) {
    powerSpectrum(audio, Math.round((column + 0.5) / columns * seconds * sampleRate) - size / 2, size, re, im, spectrum);
    for (let row = 0; row < rows; row++) {
      const high = fMin * (fMax / fMin) ** (1 - row / rows) * size / sampleRate, low = fMin * (fMax / fMin) ** (1 - (row + 1) / rows) * size / sampleRate;
      let power = 0;
      if (high - low < 1) { const position = (low + high) / 2, bin = Math.floor(position), f = position - bin; power = spectrum[bin] * (1 - f) + spectrum[bin + 1] * f; }
      else for (let bin = Math.ceil(low); bin <= Math.floor(high); bin++) power = Math.max(power, spectrum[bin]);
      // A steeper curve than the inspection images: quiet partials sink into the dark, the melody glows.
      fillRect(canvas, column * UNIT, row * UNIT, UNIT, UNIT, heat(Math.min(1, Math.max(0, (powerToDb(power) - floorDb) / -floorDb)) ** 1.15));
    }
  }
}

// The header plays the theme's first eight bars on a soft lead over a quieter warm pad: the lead's clean partials draw
// the melody, the pad's chords lie below it.
const banner = applyOperations(createDocument({
  kind: 'music', bpm: 132, key: { tonic: 'A', scale: 'minor' }, bars: 8, tracks: [{ id: 'lead', preset: 'soft-lead' }, { id: 'pad', preset: 'warm-pad' }],
}), [
  { op: 'set_chords', progression: 'Am | F | C | G | Am | F | C | G' },
  { op: 'add_pattern', trackId: 'lead', id: 'L', bars: 8 },
  { op: 'write_notes', trackId: 'lead', patternId: 'L', lines: [melody.slice(0, 8).join(' | ')] },
  { op: 'arrange', trackId: 'lead', sequence: 'L _ _ _ _ _ _ _' },
  { op: 'add_pattern', trackId: 'pad', id: 'C', follow: 'chord' },
  { op: 'write_notes', trackId: 'pad', patternId: 'C', relativeTo: 'chord', octave: 3, lines: ['[1 3 5]:16'] },
  { op: 'arrange', trackId: 'pad', sequence: 'C C C C C C C C' },
  { op: 'update_track', trackId: 'pad', volume: -12 },
], fullScope()).document;
const bannerAudio = renderAll(createRenderer(banner, 44100));
const header = createCanvas(1280, 384, [0, 0, 4]);
spectrogram(header, bannerAudio.left.map((sample, i) => (sample + bannerAudio.right[i]) * 0.5), 44100, 8 * 4 * 60 / 132, 150, 7000, -64);
// Shade the sky behind the title so the letters read over the overtones.
for (let y = 0; y < 200; y++) fillRect(header, 0, y, header.width, 1, [0, 0, 4], 0.7 * (1 - y / 200) ** 1.2);
const title = nameGradient(36, 12);
label(header, 36, 'SONATOR', 12, (_x, y) => title(y));
const subtitle = 'LOCAL SOUND & MUSIC STUDIO + MCP';
label(header, 148, subtitle, 4, byCharacter(subtitle, 4, (char, index) => char === '+' ? COLORS.amber : index >= subtitle.length - 3 ? COLORS.cyan : COLORS.text));
save('readme-header.png', encodePng(header));

const footer = createCanvas(1280, 192, [0, 0, 4]);
// The whole song as a waveform strip in cells of UNIT pixels, coloured by its loudness.
const theme = await studio.render(song.asset.id);
const columns = footer.width / UNIT, wave = waveColumns(theme.left, theme.right, columns), middle = 124, reach = 56;
let peak = 0;
for (let column = 0; column < columns; column++) peak = Math.max(peak, wave.max[column], -wave.min[column]);
for (let column = 0; column < columns; column++) {
  const amplitude = Math.max(wave.max[column], -wave.min[column]) / peak;
  const cells = Math.max(1, Math.round(amplitude * reach / UNIT));
  for (let cell = -cells; cell < cells; cell++) fillRect(footer, column * UNIT, middle + cell * UNIT, UNIT, UNIT, heat(0.35 + 0.6 * (1 - Math.abs(cell + 0.5) / cells) * amplitude));
}
const credit = 'MADE WITH SONATOR', name = nameGradient(24, 4);
label(footer, 24, credit, 4, byCharacter(credit, 4, (_char, index, y) => index >= 10 ? name(y) : COLORS.muted));
save('readme-footer.png', encodePng(footer));

// --- what agents see ------------------------------------------------------------------------------------------------

// The first image of inspect_asset, exactly as an agent receives it: the score of the song, the sound plot of the coin.
save('inspect-score.png', (await studio.inspect(song.asset.id)).images[0].png);
save('inspect-sound.png', (await studio.inspect(coin.asset.id)).images[0].png);
store.close();
