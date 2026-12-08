// Browser-safe drawing of analysis images into plain RGBA buffers: a labelled waveform and spectrogram for agents
// (who cannot hear) and small waveform thumbnails for lists. src/images.ts turns the buffers into PNG files.
import { powerSpectrum } from './dsp/fft.js';
import { powerToDb } from './dsp/math.js';

export interface Canvas { width: number; height: number; data: Uint8ClampedArray }
export type Color = readonly [number, number, number];

// The studio tokens of web/studio.css (surface-sunken, surface-panel, line, line-strong, text, text-muted, text-faint,
// accent, warn, danger), so the picture an agent reads looks like the editor that shows it. Cyan is a data colour, the
// third track colour, and stays clear of the spectrogram's magma.
export const COLORS = {
  background: [14, 20, 22], panel: [22, 27, 30], grid: [40, 47, 51], gridStrong: [54, 64, 69], text: [211, 218, 222], muted: [156, 172, 181],
  green: [194, 231, 155], amber: [232, 178, 112], cyan: [120, 220, 232], ghost: [132, 151, 159], red: [240, 164, 153],
} as const satisfies Record<string, Color>;

export function createCanvas(width: number, height: number, color: Color = COLORS.background): Canvas {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = color[0]; data[i + 1] = color[1]; data[i + 2] = color[2]; data[i + 3] = 255; }
  return { width, height, data };
}
export function setPixel(canvas: Canvas, x: number, y: number, color: Color, alpha = 1) {
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const i = (y * canvas.width + x) * 4; const { data } = canvas;
  if (alpha >= 1) { data[i] = color[0]; data[i + 1] = color[1]; data[i + 2] = color[2]; return; }
  data[i] += (color[0] - data[i]) * alpha; data[i + 1] += (color[1] - data[i + 1]) * alpha; data[i + 2] += (color[2] - data[i + 2]) * alpha;
}
export function fillRect(canvas: Canvas, x: number, y: number, width: number, height: number, color: Color, alpha = 1) {
  const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(canvas.width, Math.round(x + width)), y1 = Math.min(canvas.height, Math.round(y + height));
  for (let py = y0; py < y1; py++) for (let px = x0; px < x1; px++) setPixel(canvas, px, py, color, alpha);
}
export function strokeRect(canvas: Canvas, x: number, y: number, width: number, height: number, color: Color) {
  fillRect(canvas, x, y, width, 1, color); fillRect(canvas, x, y + height - 1, width, 1, color);
  fillRect(canvas, x, y, 1, height, color); fillRect(canvas, x + width - 1, y, 1, height, color);
}
export function drawLine(canvas: Canvas, x0: number, y0: number, x1: number, y1: number, color: Color, alpha = 1) {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  for (;;) {
    setPixel(canvas, x0, y0, color, alpha);
    if (x0 === x1 && y0 === y1) break;
    const twice = 2 * error;
    if (twice >= dy) { error += dy; x0 += sx; }
    if (twice <= dx) { error += dx; y0 += sy; }
  }
}

// 5x7 pixel font: capitals, digits, punctuation and the few lowercase letters chord names need (Bb, Am, Cmaj7, Gsus4,
// Bdim, Caug, Fadd9). Other lowercase letters fall back to capitals; callers upper-case free text themselves so it
// does not mix cases.
const GLYPHS: Record<string, string> = {
  '0': '01110 10001 10011 10101 11001 10001 01110', '1': '00100 01100 00100 00100 00100 00100 01110',
  '2': '01110 10001 00001 00010 00100 01000 11111', '3': '11111 00010 00100 00010 00001 10001 01110',
  '4': '00010 00110 01010 10010 11111 00010 00010', '5': '11111 10000 11110 00001 00001 10001 01110',
  '6': '00110 01000 10000 11110 10001 10001 01110', '7': '11111 00001 00010 00100 01000 01000 01000',
  '8': '01110 10001 10001 01110 10001 10001 01110', '9': '01110 10001 10001 01111 00001 00010 01100',
  A: '01110 10001 10001 10001 11111 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110', D: '11100 10010 10001 10001 10001 10010 11100',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 10001 01010 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  b: '10000 10000 10110 11001 10001 10001 11110', a: '00000 00000 01110 00001 01111 10001 01111',
  d: '00001 00001 01101 10011 10001 10001 01111', g: '00000 01111 10001 10001 01111 00001 01110',
  i: '00100 00000 01100 00100 00100 00100 01110', j: '00010 00000 00110 00010 00010 10010 01100',
  m: '00000 00000 11010 10101 10101 10001 10001', s: '00000 00000 01110 10000 01110 00001 11110',
  u: '00000 00000 10001 10001 10001 10011 01101',
  '.': '00000 00000 00000 00000 00000 01100 01100', ',': '00000 00000 00000 00000 01100 00100 01000',
  ':': '00000 01100 01100 00000 01100 01100 00000', '-': '00000 00000 00000 11111 00000 00000 00000',
  '+': '00000 00100 00100 11111 00100 00100 00000', '/': '00000 00001 00010 00100 01000 10000 00000',
  '%': '11000 11001 00010 00100 01000 10011 00011', '#': '01010 01010 11111 01010 11111 01010 01010',
  '(': '00010 00100 01000 01000 01000 00100 00010', ')': '01000 00100 00010 00010 00010 00100 01000',
  '>': '01000 00100 00010 00001 00010 00100 01000', '<': '00010 00100 01000 10000 01000 00100 00010',
  '=': '00000 00000 11111 00000 11111 00000 00000', _: '00000 00000 00000 00000 00000 00000 11111',
  "'": '00100 00100 01000 00000 00000 00000 00000', '!': '00100 00100 00100 00100 00100 00000 00100',
  '?': '01110 10001 00001 00010 00100 00000 00100', '*': '00000 00100 10101 01110 10101 00100 00000',
  '|': '00100 00100 00100 00100 00100 00100 00100', '&': '01100 10010 10100 01000 10101 10010 01101',
};
const FONT = new Map(Object.entries(GLYPHS).map(([char, rows]) => [char, rows.split(' ').map(row => parseInt(row, 2))]));
const glyph = (char: string) => FONT.get(char) ?? FONT.get(char.toUpperCase()) ?? null;
export const textWidth = (text: string, scale = 1) => text.length * 6 * scale - scale;
export function drawText(canvas: Canvas, x: number, y: number, text: string, color: Color = COLORS.text, scale = 1) {
  let cursor = Math.round(x); const top = Math.round(y);
  for (const char of text) {
    const rows = glyph(char);
    if (rows) for (let row = 0; row < 7; row++) for (let col = 0; col < 5; col++) {
      if (rows[row] & (16 >> col)) fillRect(canvas, cursor + col * scale, top + row * scale, scale, scale, color);
    }
    cursor += 6 * scale;
  }
}

/** Largest and smallest sample of the mono mix per pixel column. */
export function waveColumns(left: Float32Array, right: Float32Array, columns: number): { min: Float32Array; max: Float32Array } {
  const min = new Float32Array(columns), max = new Float32Array(columns);
  const frames = left.length;
  for (let column = 0; column < columns; column++) {
    const begin = Math.floor(column * frames / columns), end = Math.max(begin + 1, Math.floor((column + 1) * frames / columns));
    let low = 0, high = 0;
    for (let i = begin; i < end && i < frames; i++) { const v = (left[i] + right[i]) * 0.5; if (v < low) low = v; if (v > high) high = v; }
    min[column] = low; max[column] = high;
  }
  return { min, max };
}

/** A step from 1, 2, 5 times a power of ten that gives about `target` ticks over `span`. */
export function niceStep(span: number, target: number): number {
  const rough = span / Math.max(1, target);
  const power = 10 ** Math.floor(Math.log10(rough));
  const fraction = rough / power;
  return (fraction < 1.5 ? 1 : fraction < 3.5 ? 2 : fraction < 7.5 ? 5 : 10) * power;
}
const timeLabel = (seconds: number, step: number) => step < 1 ? `${Math.round(seconds * 1000)}MS` : `${Math.round(seconds * 100) / 100}S`;

function timeAxis(canvas: Canvas, x: number, y: number, width: number, height: number, duration: number, labels: boolean, scale = 1) {
  const step = niceStep(duration, 10);
  let free = -Infinity; // first column after the previous label
  for (let t = 0; t <= duration + 1e-9; t += step) {
    const px = x + Math.round(t / duration * (width - 1));
    fillRect(canvas, px, y, 1, height, COLORS.grid, 0.8);
    if (!labels) continue;
    // The last label is pushed left to stay inside the plot; one that would touch its neighbour is left out.
    const label = timeLabel(t, step), left = Math.min(px + 2, x + width - textWidth(label, scale));
    if (left < free) continue;
    drawText(canvas, left, y + height + 4, label, COLORS.muted, scale);
    free = left + textWidth(label, scale) + 6 * scale;
  }
}

/** Axis numbers of the sound plot are drawn at twice the size: they stay legible where the editor scales the picture down. */
const AXIS_SCALE = 2;

const MAGMA: Color[] = [[0, 0, 4], [59, 15, 112], [182, 54, 121], [251, 136, 97], [252, 253, 191]];
/** The spectrogram palette (magma): 0 is black, 1 pale yellow. */
export function heat(value: number): Color {
  const v = Math.min(1, Math.max(0, value)) * (MAGMA.length - 1);
  const i = Math.min(MAGMA.length - 2, Math.floor(v)), f = v - i;
  const a = MAGMA[i], b = MAGMA[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export interface SoundPlot {
  left: Float32Array; right: Float32Array; sampleRate: number;
  /** One line above the plots, e.g. name, length and levels. */
  title: string;
  /** Eight pitch readings over the audible part (Hz or null), drawn on the spectrogram. */
  contourHz?: (number | null)[];
  /** The previous revision, drawn as a grey outline behind the waveform. */
  ghost?: { left: Float32Array; right: Float32Array };
}
const F_MIN = 40;
const DB_FLOOR = -84;

/** Where the time axis of plotSound lies, so a viewer can lay a playhead over the picture. */
export const SOUND_PLOT = { width: 1000, height: 600, plotX: 56, plotW: 928 };

/** Waveform over a log-frequency spectrogram on a shared time axis, with labelled axes. */
export function plotSound(input: SoundPlot): Canvas {
  const { width, height, plotX, plotW } = SOUND_PLOT;
  const waveY = 34, waveH = 190, specY = 262, specH = 290;
  const canvas = createCanvas(width, height);
  const { left, right, sampleRate } = input;
  const frames = left.length, duration = frames / sampleRate;
  drawText(canvas, 12, 10, input.title.slice(0, 160).toUpperCase(), COLORS.text);

  // Waveform
  fillRect(canvas, plotX, waveY, plotW, waveH, COLORS.panel);
  const middle = waveY + waveH / 2, half = waveH / 2 - 4;
  for (const level of [1, 0.5, 0, -0.5, -1]) {
    const y = Math.round(middle - level * half);
    fillRect(canvas, plotX, y, plotW, 1, level === 0 ? COLORS.gridStrong : COLORS.grid);
    const label = level === 0 ? '0' : level > 0 ? `+${level}` : `${level}`;
    drawText(canvas, plotX - 6 - textWidth(label, AXIS_SCALE), y - 7, label, COLORS.muted, AXIS_SCALE);
  }
  timeAxis(canvas, plotX, waveY, plotW, waveH, duration, true, AXIS_SCALE);
  const clampY = (v: number) => Math.round(middle - Math.min(1, Math.max(-1, v)) * half);
  if (input.ghost) {
    // Same time scale as the current sound, so a longer or shorter previous version shows as such.
    const span = Math.min(plotW, Math.max(1, Math.round(input.ghost.left.length / frames * plotW)));
    const ghost = waveColumns(input.ghost.left, input.ghost.right, span);
    for (let c = 0; c < span; c++) {
      setPixel(canvas, plotX + c, clampY(ghost.max[c]), COLORS.ghost);
      setPixel(canvas, plotX + c, clampY(ghost.min[c]), COLORS.ghost);
    }
  }
  const wave = waveColumns(left, right, plotW);
  for (let c = 0; c < plotW; c++) {
    const top = clampY(wave.max[c]), bottom = clampY(wave.min[c]);
    fillRect(canvas, plotX + c, top, 1, Math.max(1, bottom - top + 1), COLORS.green);
  }
  drawText(canvas, plotX + 4, waveY + 4, 'WAVEFORM (FULL SCALE = +-1)', COLORS.muted);
  if (input.ghost) drawText(canvas, plotX + plotW - textWidth('GREY = PREVIOUS REVISION') - 4, waveY + 4, 'GREY = PREVIOUS REVISION', COLORS.ghost);

  // Spectrogram: one FFT per pixel column; rows follow a logarithmic frequency axis.
  const size = duration < 0.3 ? 512 : duration < 1.5 ? 1024 : 2048;
  const fMax = Math.min(20000, sampleRate / 2);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) mono[i] = (left[i] + right[i]) * 0.5;
  const re = new Float64Array(size), im = new Float64Array(size), spectrum = new Float64Array(size / 2 + 1);
  const rowHz = new Float64Array(specH + 1);
  for (let row = 0; row <= specH; row++) rowHz[row] = F_MIN * (fMax / F_MIN) ** (1 - row / specH);
  const yOf = (hz: number) => specY + Math.round((1 - Math.log(hz / F_MIN) / Math.log(fMax / F_MIN)) * (specH - 1));
  for (let c = 0; c < plotW; c++) {
    const centre = Math.floor((c + 0.5) * frames / plotW);
    powerSpectrum(mono, centre - (size >> 1), size, re, im, spectrum);
    for (let row = 0; row < specH; row++) {
      const high = rowHz[row] * size / sampleRate, low = rowHz[row + 1] * size / sampleRate;
      let power: number;
      if (high - low < 1) {
        // Fewer than one bin per row: interpolate between the neighbouring bins.
        const position = (low + high) * 0.5, bin = Math.min(size / 2 - 1, Math.floor(position)), f = position - bin;
        power = spectrum[bin] * (1 - f) + spectrum[bin + 1] * f;
      } else {
        power = 0;
        for (let bin = Math.max(1, Math.ceil(low)); bin <= Math.min(size / 2, Math.floor(high)); bin++) if (spectrum[bin] > power) power = spectrum[bin];
      }
      setPixel(canvas, plotX + c, specY + row, heat((powerToDb(power) - DB_FLOOR) / -DB_FLOOR));
    }
  }
  for (const hz of [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
    if (hz > fMax) continue;
    const y = yOf(hz);
    const strong = hz === 100 || hz === 1000 || hz === 10000;
    for (let px = plotX; px < plotX + plotW; px += strong ? 2 : 6) setPixel(canvas, px, y, COLORS.text, strong ? 0.35 : 0.2);
    const label = hz >= 1000 ? `${hz / 1000}K` : `${hz}`;
    drawText(canvas, plotX - 6 - textWidth(label, AXIS_SCALE), y - 7, label, COLORS.muted, AXIS_SCALE);
  }
  timeAxis(canvas, plotX, specY + specH, plotW, 0, duration, true, AXIS_SCALE);
  drawText(canvas, plotX + 4, specY + 4, `SPECTROGRAM (HZ, LOG) ${DB_FLOOR} DB = BLACK, 0 DB = YELLOW`, COLORS.text);

  if (input.contourHz?.length) {
    let first = -1, last = -1;
    for (let i = 0; i < frames; i++) if (Math.abs(mono[i]) >= 0.001) { if (first < 0) first = i; last = i; }
    if (first >= 0) {
      const span = Math.max(1, last - first + 1);
      let previous: [number, number] | null = null;
      input.contourHz.forEach((hz, index) => {
        if (hz === null || hz < F_MIN || hz > fMax) { previous = null; return; }
        const x = plotX + Math.round((first + span * (index + 0.5) / input.contourHz!.length) / frames * (plotW - 1));
        const y = yOf(hz);
        if (previous) drawLine(canvas, previous[0], previous[1], x, y, COLORS.cyan);
        fillRect(canvas, x - 2, y - 2, 5, 5, COLORS.cyan);
        previous = [x, y];
      });
      drawText(canvas, plotX + plotW - textWidth('CYAN = DETECTED PITCH') - 4, specY + 4, 'CYAN = DETECTED PITCH', COLORS.cyan);
    }
  }
  strokeRect(canvas, plotX - 1, waveY - 1, plotW + 2, waveH + 2, COLORS.gridStrong);
  strokeRect(canvas, plotX - 1, specY - 1, plotW + 2, specH + 2, COLORS.gridStrong);
  return canvas;
}

export const TRACK_COLORS: Color[] = [
  [194, 231, 155], [232, 178, 112], [120, 220, 232], [255, 143, 177], [179, 157, 243], [245, 225, 122], [127, 180, 245], [255, 158, 100],
];

export interface ScoreNote { start: number; length: number; pitch: number; velocity: number }
export interface ScorePlot {
  title: string;
  /** First and last bar shown (1-based, inclusive). */
  from: number; to: number;
  ticksPerBar: number; beatsPerBar: number;
  /** Pitched tracks: notes at absolute song ticks. */
  tracks: { id: string; notes: ScoreNote[] }[];
  /** Drum and noise lanes in display order: hits at absolute song ticks; sustained lanes draw each hit's length. */
  lanes: { label: string; hits: { start: number; velocity: number; length?: number }[]; sustained?: boolean }[];
  /** Per bar of the whole song (index 0 = bar 1). */
  chords: string[]; energyDb: number[];
  /** Pitch classes of the key, shaded in the roll. */
  scale?: Set<number>;
  /** Looped bar range, marked on the ruler. */
  loop?: { from: number; to: number } | null;
  /** Bars whose sounding chord departs from the planned one; their chord names turn red. */
  flagged?: Set<number>;
  noteLabel(pitch: number): string;
}

/** A piano roll of several tracks over a bar range, with chord names, drum lanes and the energy of every bar. */
export function plotScore(input: ScorePlot): Canvas {
  const width = 1000, plotX = 56, plotW = width - plotX - 16;
  const bars = input.to - input.from + 1;
  const fromTick = (input.from - 1) * input.ticksPerBar, toTick = input.to * input.ticksPerBar;
  const visible = input.tracks.map(track => ({ ...track, notes: track.notes.filter(note => note.start < toTick && note.start + note.length > fromTick) }));
  const pitches = visible.flatMap(track => track.notes.map(note => note.pitch));
  // At least two octaves, with a little room above and below what is played.
  let low = pitches.length ? Math.min(...pitches) - 2 : 58, high = pitches.length ? Math.max(...pitches) + 2 : 74;
  while (high - low < 24) { if (low > 0) low--; if (high - low < 24 && high < 127) high++; }
  const rows = high - low + 1;
  const rowH = Math.max(3, Math.min(10, Math.floor(340 / rows)));
  const rulerY = 30, rollY = 64, rollH = rows * rowH;
  // A sustained hit shows wherever it overlaps the bars; a drum hit only where it starts.
  const shown = (lane: ScorePlot['lanes'][number], hit: ScorePlot['lanes'][number]['hits'][number]) =>
    lane.sustained && hit.length ? hit.start < toTick && hit.start + hit.length > fromTick : hit.start >= fromTick && hit.start < toTick;
  const lanes = input.lanes.filter(lane => lane.hits.some(hit => shown(lane, hit)));
  const laneH = 9, drumY = rollY + rollH + 14, drumH = lanes.length * laneH;
  const energyY = drumY + (lanes.length ? drumH + 14 : 0), energyH = 44;
  const legendY = energyY + energyH + 22;
  const height = legendY + 22;
  const canvas = createCanvas(width, height);
  drawText(canvas, 12, 10, input.title.slice(0, 160).toUpperCase(), COLORS.text);

  const xOf = (tick: number) => plotX + (tick - fromTick) / (toTick - fromTick) * plotW;
  const yOf = (pitch: number) => rollY + (high - pitch) * rowH;
  fillRect(canvas, plotX, rollY, plotW, rollH, COLORS.panel);
  for (let pitch = low; pitch <= high; pitch++) {
    const y = yOf(pitch), pc = pitch % 12;
    if (input.scale && !input.scale.has(pc)) fillRect(canvas, plotX, y, plotW, rowH, COLORS.background, 0.55);
    if (pc === 0) {
      fillRect(canvas, plotX, y + rowH - 1, plotW, 1, COLORS.gridStrong);
      drawText(canvas, plotX - 8 - textWidth(input.noteLabel(pitch)), y + Math.floor((rowH - 7) / 2), input.noteLabel(pitch), COLORS.muted);
    }
  }
  // Bars, beats and the ruler with bar numbers and chords.
  for (let bar = 0; bar <= bars; bar++) {
    const x = Math.round(xOf(fromTick + bar * input.ticksPerBar));
    const bottom = lanes.length ? drumY + drumH : rollY + rollH;
    fillRect(canvas, Math.min(x, plotX + plotW - 1), rulerY, 1, bottom - rulerY, COLORS.gridStrong);
    if (bar === bars) break;
    for (let beat = 1; beat < input.beatsPerBar; beat++) {
      const bx = Math.round(xOf(fromTick + (bar + beat / input.beatsPerBar) * input.ticksPerBar));
      fillRect(canvas, bx, rollY, 1, rollH, COLORS.grid, 0.7);
      if (lanes.length) fillRect(canvas, bx, drumY, 1, drumH, COLORS.grid, 0.7);
    }
    const number = input.from + bar;
    const looped = input.loop && number >= input.loop.from && number <= input.loop.to;
    drawText(canvas, x + 4, rulerY + 2, `${number}`, looped ? COLORS.amber : COLORS.muted);
    const chord = input.chords[number - 1] ?? '';
    const room = Math.floor((plotW / bars - 8) / 6);
    drawText(canvas, x + 4, rulerY + 16, chord.slice(0, Math.max(1, room)), input.flagged?.has(number) ? COLORS.red : COLORS.text);
  }
  if (input.loop) {
    const a = Math.max(input.loop.from, input.from), b = Math.min(input.loop.to, input.to);
    if (a <= b) fillRect(canvas, xOf((a - 1) * input.ticksPerBar), rulerY - 3, xOf(b * input.ticksPerBar) - xOf((a - 1) * input.ticksPerBar), 2, COLORS.amber);
  }
  visible.forEach((track, index) => {
    const color = TRACK_COLORS[index % TRACK_COLORS.length];
    for (const note of track.notes) {
      const x0 = Math.max(plotX, xOf(note.start)), x1 = Math.min(plotX + plotW, xOf(note.start + note.length));
      const y = yOf(note.pitch);
      fillRect(canvas, x0, y, Math.max(2, x1 - x0 - 1), Math.max(2, rowH - 1), color, 0.45 + 0.55 * note.velocity / 127);
      // A dark left edge keeps repeated notes apart.
      if (note.start >= fromTick) fillRect(canvas, x0, y, 1, Math.max(2, rowH - 1), COLORS.background, 0.6);
    }
  });
  strokeRect(canvas, plotX - 1, rollY - 1, plotW + 2, rollH + 2, COLORS.gridStrong);

  if (lanes.length) {
    fillRect(canvas, plotX, drumY, plotW, drumH, COLORS.panel);
    lanes.forEach((lane, row) => {
      const y = drumY + row * laneH;
      const label = lane.label.slice(0, 7).toUpperCase();
      drawText(canvas, plotX - 8 - textWidth(label), y + 1, label, COLORS.muted);
      for (const hit of lane.hits) {
        if (!shown(lane, hit)) continue;
        const x0 = Math.max(plotX, xOf(hit.start));
        const w = lane.sustained && hit.length ? Math.max(4, Math.min(plotX + plotW, xOf(hit.start + hit.length)) - x0 - 1) : 4;
        fillRect(canvas, x0, y + 1, w, laneH - 2, hit.velocity >= 115 ? COLORS.text : COLORS.amber, hit.velocity <= 70 ? 0.5 : 1);
      }
    });
    strokeRect(canvas, plotX - 1, drumY - 1, plotW + 2, drumH + 2, COLORS.gridStrong);
  }

  // Energy of the mix per bar: -60 dB at the bottom, 0 dB at the top.
  fillRect(canvas, plotX, energyY, plotW, energyH, COLORS.panel);
  drawText(canvas, plotX - 8 - textWidth('0'), energyY, '0', COLORS.muted);
  drawText(canvas, plotX - 8 - textWidth('-60'), energyY + energyH - 7, '-60', COLORS.muted);
  for (let bar = 0; bar < bars; bar++) {
    const db = input.energyDb[input.from - 1 + bar] ?? -200;
    const level = Math.min(1, Math.max(0, (db + 60) / 60));
    const x = Math.round(xOf(fromTick + bar * input.ticksPerBar)), w = Math.round(plotW / bars) - 3;
    fillRect(canvas, x + 2, energyY + energyH - Math.round(level * energyH), w, Math.round(level * energyH), COLORS.green, 0.75);
    if (w > 40) drawText(canvas, x + 5, energyY + energyH - 10, `${Math.round(db)}`, COLORS.background);
  }
  strokeRect(canvas, plotX - 1, energyY - 1, plotW + 2, energyH + 2, COLORS.gridStrong);
  drawText(canvas, plotX, energyY + energyH + 5, 'RMS LEVEL PER BAR (DB)', COLORS.muted);

  let cursor = plotX;
  input.tracks.forEach((track, index) => {
    const label = track.id.slice(0, 18).toUpperCase();
    if (cursor + textWidth(label) + 26 > width - 16) return;
    fillRect(canvas, cursor, legendY, 10, 7, TRACK_COLORS[index % TRACK_COLORS.length]);
    drawText(canvas, cursor + 14, legendY, label, COLORS.text);
    cursor += textWidth(label) + 30;
  });
  return canvas;
}

export interface OverviewPlot {
  title: string;
  bars: number;
  /** Per track and bar (index 0 = bar 1): how many notes start there, whether a note sounds there, and whether the track is pitched. */
  tracks: { id: string; notes: number[]; sounding?: boolean[]; pitched: boolean }[];
  sections: { name: string; from: number; to: number; energy?: number }[];
  /** Chord names per bar as heard, and the bars that depart from the plan. */
  chords: string[];
  flagged: Set<number>;
  energyDb: number[];
  loop?: { from: number; to: number } | null;
}

/**
 * The whole song at a glance, for songs longer than one score image: sections, where each track plays and how busy it
 * is, heard chords (red where they depart from the plan) and the level of every bar.
 */
export function plotOverview(input: OverviewPlot): Canvas {
  const width = 1000, plotX = 92, plotW = width - plotX - 16;
  const rowH = 14, sectionY = 30, chordY = sectionY + 18, gridY = chordY + 16;
  const gridH = input.tracks.length * rowH, energyY = gridY + gridH + 14, energyH = 40;
  const height = energyY + energyH + 26;
  const canvas = createCanvas(width, height);
  drawText(canvas, 12, 10, input.title.slice(0, 160).toUpperCase(), COLORS.text);
  const barW = plotW / input.bars;
  const xOf = (bar: number) => plotX + (bar - 1) * barW;
  /** A label cut to fit a width in pixels; empty when not even one character fits. */
  const fit = (label: string, room: number) => { let text = label; while (text && textWidth(text) > room) text = text.slice(0, -1); return text; };
  // Sections as labelled bands; their planned energy as a small number.
  input.sections.forEach((section, index) => {
    const x0 = xOf(section.from), x1 = xOf(section.to + 1);
    fillRect(canvas, x0 + 1, sectionY, x1 - x0 - 2, 14, index % 2 ? COLORS.grid : COLORS.gridStrong);
    const label = fit(`${section.name}${section.energy ? ` ${section.energy}` : ''}`.toUpperCase(), x1 - x0 - 6);
    if (label) drawText(canvas, x0 + 4, sectionY + 4, label, COLORS.text);
  });
  if (input.loop) fillRect(canvas, xOf(input.loop.from), sectionY - 4, xOf(input.loop.to + 1) - xOf(input.loop.from), 2, COLORS.amber);
  const step = barW >= 30 ? 1 : barW >= 15 ? 2 : barW >= 8 ? 4 : 8;
  // Bar lines first, so no line runs through a chord name.
  for (let bar = 1; bar <= input.bars; bar++) fillRect(canvas, Math.round(xOf(bar)), chordY, 1, gridH + (gridY - chordY), (bar - 1) % 4 === 0 ? COLORS.gridStrong : COLORS.grid);
  for (let bar = 1; bar <= input.bars; bar += step) {
    const chord = input.chords[bar - 1] ?? '';
    const room = barW * step - 5;
    // Both halves of a bar when they fit, else the first, cut to the room there is.
    const label = textWidth(chord) <= room ? chord : fit(chord.split(' ')[0], room);
    if (label) drawText(canvas, Math.round(xOf(bar)) + 3, chordY + 2, label, input.flagged.has(bar) ? COLORS.red : COLORS.muted);
  }
  const most = Math.max(1, ...input.tracks.flatMap(track => track.notes));
  input.tracks.forEach((track, row) => {
    const y = gridY + row * rowH;
    const label = track.id.slice(0, 13).toUpperCase();
    drawText(canvas, plotX - 8 - textWidth(label), y + 3, label, COLORS.muted);
    const color = TRACK_COLORS[row % TRACK_COLORS.length];
    for (let bar = 1; bar <= input.bars; bar++) {
      const count = track.notes[bar - 1] ?? 0;
      // A bar where a held note sounds but none starts is drawn faint, so a long pad does not look like a gap.
      if (!count && !track.sounding?.[bar - 1]) continue;
      fillRect(canvas, xOf(bar) + 1, y + 2, Math.max(1, barW - 2), rowH - 4, color, count ? 0.25 + 0.75 * Math.min(1, count / most) : 0.15);
    }
  });
  strokeRect(canvas, plotX - 1, gridY - 1, plotW + 2, gridH + 2, COLORS.gridStrong);
  fillRect(canvas, plotX, energyY, plotW, energyH, COLORS.panel);
  for (let bar = 1; bar <= input.bars; bar++) {
    const db = input.energyDb[bar - 1] ?? -200;
    const level = Math.min(1, Math.max(0, (db + 60) / 60));
    fillRect(canvas, xOf(bar) + 1, energyY + energyH - Math.round(level * energyH), Math.max(1, barW - 2), Math.round(level * energyH), COLORS.green, 0.75);
  }
  strokeRect(canvas, plotX - 1, energyY - 1, plotW + 2, energyH + 2, COLORS.gridStrong);
  drawText(canvas, plotX, energyY + energyH + 5, `BARS 1-${input.bars}  RMS LEVEL PER BAR (-60 TO 0 DB)  BRIGHTER = MORE NOTES`, COLORS.muted);
  return canvas;
}

/** Small waveform for lists and cards. */
export function plotThumbnail(left: Float32Array, right: Float32Array, width = 240, height = 80, color: Color = COLORS.green): Canvas {
  const canvas = createCanvas(width, height, COLORS.panel);
  const middle = height / 2, half = height / 2 - 4;
  fillRect(canvas, 0, Math.round(middle), width, 1, COLORS.grid);
  const wave = waveColumns(left, right, width);
  // Thumbnails show the shape, not the level: scale the loudest point to the full height.
  let peak = 0;
  for (let c = 0; c < width; c++) peak = Math.max(peak, wave.max[c], -wave.min[c]);
  const scale = peak > 1e-4 ? half / peak : 0;
  for (let c = 0; c < width; c++) {
    const top = Math.round(middle - wave.max[c] * scale), bottom = Math.round(middle - wave.min[c] * scale);
    fillRect(canvas, c, top, 1, Math.max(1, bottom - top + 1), color);
  }
  return canvas;
}
