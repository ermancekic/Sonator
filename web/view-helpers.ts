import { noteName as spelt, type Spelling } from '../src/theory';

/**
 * A horizontal view of a timeline. `zoom` is pixels per unit and `offset` the unit at the left edge;
 * the unit is whatever the editor measures in: seconds, beats or ticks.
 */
export type TimelineView = { zoom: number; offset: number };
export type ZoomLimits = { min: number; max: number };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Unit under a pixel position inside the viewport, and back. */
export const unitAt = (view: TimelineView, px: number) => view.offset + px / view.zoom;
export const pxAt = (view: TimelineView, unit: number) => (unit - view.offset) * view.zoom;

/** Changes the zoom so that the unit under the anchor pixel stays where it is; the view never starts before 0. */
export function zoomAt(view: TimelineView, requestedZoom: number, limits: ZoomLimits, anchorPx = 0): TimelineView {
  const zoom = clamp(requestedZoom, limits.min, limits.max);
  if (zoom === view.zoom) return view;
  return { zoom, offset: Math.max(0, unitAt(view, anchorPx) - anchorPx / zoom) };
}

/** One zoom step: steps multiply, so that zooming in and out again returns to the same value. */
export const zoomStep = (zoom: number, direction: 1 | -1, factor = 1.25) => direction > 0 ? zoom * factor : zoom / factor;

/** The zoom that shows the whole length in the viewport, less a padding on both sides. */
export function fitTimeline(length: number, viewportWidth: number, limits: ZoomLimits, padding = 0): TimelineView {
  const width = viewportWidth - 2 * padding;
  if (!(length > 0) || !(width > 0)) return { zoom: clamp(1, limits.min, limits.max), offset: 0 };
  return { zoom: clamp(width / length, limits.min, limits.max), offset: 0 };
}

/** Keeps the view inside the content: no empty space before the start or, when the content is longer than the viewport, after the end. */
export function clampOffset(view: TimelineView, length: number, viewportWidth: number): TimelineView {
  const offset = clamp(view.offset, 0, Math.max(0, length - viewportWidth / view.zoom));
  return offset === view.offset ? view : { ...view, offset };
}

/** Offset after dragging the timeline from one pixel position to another; measured from the drag origin, so nothing accumulates. */
export const offsetFromDrag = (view: TimelineView, startPx: number, endPx: number) =>
  Math.max(0, view.offset - (endPx - startPx) / view.zoom);

/** Short durations in seconds, long ones as minutes and seconds: `0.42 s`, `12.5 s`, `1:23`. */
export function formatDuration(seconds: number, locale = 'en-US') {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds >= 59.95) {
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }
  const digits = seconds < 10 ? 2 : 1;
  return `${seconds.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })} s`;
}

type ShortcutEvent = { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; isComposing?: boolean };
export type Shortcut = 'undo' | 'redo' | 'export' | 'settings' | 'toggle-library' | 'toggle-panel'
  | 'duplicate' | 'select-all' | 'copy' | 'cut' | 'paste'
  | 'play-toggle' | 'delete' | 'zoom-in' | 'zoom-out' | 'zoom-fit' | 'shortcuts' | 'escape';

/** The command a key press means, or null. Letters without a modifier stay free for the editors, e.g. for a note keyboard. */
export function resolveShortcut(event: ShortcutEvent, blocked = false): Shortcut | null {
  if (blocked || event.isComposing || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
    // Ctrl+, Ctrl+B and Ctrl+J follow VS Code: settings, side bar and bottom panel.
    if (key === ',') return 'settings';
    if (key === 'b') return 'toggle-library';
    if (key === 'j') return 'toggle-panel';
    return key === 'y' ? 'redo' : key === 'e' ? 'export' : key === 'd' ? 'duplicate' : key === 'a' ? 'select-all'
      : key === 'c' ? 'copy' : key === 'x' ? 'cut' : key === 'v' ? 'paste' : null;
  }
  if (key === ' ') return 'play-toggle';
  if (key === '?') return 'shortcuts';
  if (key === 'escape') return 'escape';
  if (key === 'delete' || key === 'backspace') return 'delete';
  if (key === '+' || key === '=') return 'zoom-in';
  if (key === '-') return 'zoom-out';
  if (key === '0') return 'zoom-fit';
  return null;
}

/**
 * Name of a MIDI note number: 60 is C4, 69 is A4. With a song key's spelling (keySpelling) it is spelt as the server
 * spells it (Bb4 in F major); without one, with sharps. A fraction shows its distance to the nearest note in cents:
 * `A4 +30 ct`.
 */
export function noteName(pitch: number, spelling?: Spelling) {
  const nearest = Math.round(pitch);
  const cents = Math.round((pitch - nearest) * 100);
  const name = spelt(nearest, spelling);
  return cents ? `${name} ${cents > 0 ? '+' : '−'}${Math.abs(cents)} ct` : name;
}

/** A level in decibels with its sign, at most one decimal: `+3 dB`, `−4.5 dB`, `0 dB`. */
export function formatDb(value: number) {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded > 0 ? '+' : rounded < 0 ? '−' : ''}${Math.abs(rounded)} dB`;
}

/** A pan position from -1 (left) to 1 (right): `L 40`, `C`, `R 100`. */
export function formatPan(value: number) {
  const percent = Math.round(Math.abs(value) * 100);
  return percent === 0 ? 'C' : `${value < 0 ? 'L' : 'R'} ${percent}`;
}

/** A file path as its folder and its name, for Windows and POSIX paths alike. */
export function splitPath(path: string): { folder: string; name: string } {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return cut < 0 ? { folder: '', name: path } : { folder: path.slice(0, cut), name: path.slice(cut + 1) };
}

/** A file size: `820 B`, `12.4 KB`, `3.1 MB`. */
export function formatBytes(bytes: number, locale = 'en-US') {
  if (bytes < 1000) return `${bytes} B`;
  const [value, unit] = bytes < 1e6 ? [bytes / 1e3, 'KB'] : bytes < 1e9 ? [bytes / 1e6, 'MB'] : [bytes / 1e9, 'GB'];
  return `${value.toLocaleString(locale, { maximumFractionDigits: value < 100 ? 1 : 0 })} ${unit}`;
}
