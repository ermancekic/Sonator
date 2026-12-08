import { describe, expect, it } from 'vitest';
import { keySpelling } from '../src/theory.js';
import {
  clampOffset, fitTimeline, formatDb, formatDuration, formatPan, noteName, offsetFromDrag, pxAt, resolveShortcut, unitAt, zoomAt, zoomStep,
} from '../web/view-helpers.js';

const LIMITS = { min: 10, max: 400 };

describe('timeline navigation', () => {
  it('maps between pixels and units in both directions', () => {
    const view = { zoom: 40, offset: 2.5 };
    expect(unitAt(view, 0)).toBe(2.5);
    expect(unitAt(view, 100)).toBe(5);
    expect(pxAt(view, 5)).toBe(100);
    expect(pxAt(view, unitAt(view, 333))).toBeCloseTo(333);
  });

  it('keeps the unit under the mouse fixed when zooming a scrolled view', () => {
    const view = { zoom: 40, offset: 6 };
    const anchor = 250;
    const enlarged = zoomAt(view, 80, LIMITS, anchor);
    expect(enlarged.zoom).toBe(80);
    expect(unitAt(enlarged, anchor)).toBeCloseTo(unitAt(view, anchor));
    const back = zoomAt(enlarged, 40, LIMITS, anchor);
    expect(back.zoom).toBe(40);
    expect(back.offset).toBeCloseTo(view.offset);
  });

  it('clamps both zoom limits, preserves the view at a limit and never starts before zero', () => {
    const view = { zoom: LIMITS.max, offset: 3 };
    expect(zoomAt(view, LIMITS.max * 2, LIMITS, 120)).toBe(view);
    expect(zoomAt(view, 1, LIMITS).zoom).toBe(LIMITS.min);
    // Zooming out around a point near the start would need a negative offset.
    expect(zoomAt({ zoom: 100, offset: 0.5 }, 20, LIMITS, 400).offset).toBe(0);
  });

  it('steps the zoom by a factor, so that in and out cancel', () => {
    expect(zoomStep(40, 1)).toBe(50);
    expect(zoomStep(50, -1)).toBe(40);
    expect(zoomStep(zoomStep(37, 1, 2), -1, 2)).toBe(37);
  });

  it('fits a length to the viewport within the zoom limits', () => {
    expect(fitTimeline(8, 800, LIMITS)).toEqual({ zoom: 100, offset: 0 });
    expect(fitTimeline(8, 840, LIMITS, 20)).toEqual({ zoom: 100, offset: 0 });
    expect(fitTimeline(1000, 800, LIMITS).zoom).toBe(LIMITS.min);
    expect(fitTimeline(0.5, 800, LIMITS).zoom).toBe(LIMITS.max);
    expect(fitTimeline(0, 800, LIMITS)).toEqual({ zoom: LIMITS.min, offset: 0 });
    expect(fitTimeline(8, 0, { min: 0.5, max: 4 })).toEqual({ zoom: 1, offset: 0 });
  });

  it('keeps the view inside the content', () => {
    const view = { zoom: 100, offset: 5 };
    expect(clampOffset(view, 20, 800)).toBe(view);
    expect(clampOffset({ zoom: 100, offset: 15 }, 20, 800)).toEqual({ zoom: 100, offset: 12 });
    expect(clampOffset({ zoom: 100, offset: -2 }, 20, 800).offset).toBe(0);
    // Content shorter than the viewport stays at the start.
    expect(clampOffset({ zoom: 100, offset: 1 }, 4, 800).offset).toBe(0);
  });

  it('pans from the drag origin without accumulating intermediate pointer movement', () => {
    const view = { zoom: 50, offset: 4 };
    expect(offsetFromDrag(view, 300, 200)).toBe(6);
    expect(offsetFromDrag(view, 300, 400)).toBe(2);
    expect(offsetFromDrag(view, 300, 300)).toBe(4);
    expect(offsetFromDrag(view, 0, 1000)).toBe(0);
    expect(view).toEqual({ zoom: 50, offset: 4 });
  });
});

describe('audio labels', () => {
  it('shows short durations in seconds and long ones as minutes and seconds', () => {
    expect(formatDuration(0.42)).toBe('0.42 s');
    expect(formatDuration(0)).toBe('0.00 s');
    expect(formatDuration(12.34)).toBe('12.3 s');
    expect(formatDuration(59.96)).toBe('1:00');
    expect(formatDuration(83)).toBe('1:23');
    expect(formatDuration(600.4)).toBe('10:00');
    expect(formatDuration(0.42, 'de-DE')).toBe('0,42 s');
    expect(formatDuration(Number.NaN)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
  });

  it('names MIDI notes, with cents for pitches between two notes', () => {
    expect(noteName(69)).toBe('A4');
    expect(noteName(60)).toBe('C4');
    expect(noteName(61)).toBe('C#4');
    expect(noteName(0)).toBe('C-1');
    expect(noteName(127)).toBe('G9');
    expect(noteName(69.3)).toBe('A4 +30 ct');
    expect(noteName(68.75)).toBe('A4 −25 ct');
  });

  it('spells notes as the song key does where one is at hand, with sharps elsewhere', () => {
    const fMajor = keySpelling('F', 'major'), eMajor = keySpelling('E', 'major');
    expect([70, 63, 77].map(pitch => noteName(pitch, fMajor))).toEqual(['Bb4', 'Eb4', 'F5']);
    expect([68, 75, 66].map(pitch => noteName(pitch, eMajor))).toEqual(['G#4', 'D#5', 'F#4']);
    expect(noteName(70.3, fMajor)).toBe('Bb4 +30 ct');
    expect([70, 63].map(pitch => noteName(pitch))).toEqual(['A#4', 'D#4']);
  });

  it('formats levels and pan positions', () => {
    expect(formatDb(0)).toBe('0 dB');
    expect(formatDb(3)).toBe('+3 dB');
    expect(formatDb(-4.46)).toBe('−4.5 dB');
    expect(formatDb(-0.01)).toBe('0 dB');
    expect(formatPan(0)).toBe('C');
    expect(formatPan(-0.4)).toBe('L 40');
    expect(formatPan(1)).toBe('R 100');
    expect(formatPan(0.004)).toBe('C');
  });
});

describe('editor shortcuts', () => {
  it('preserves undo, redo and export modifiers and does not steal unrelated browser shortcuts', () => {
    expect(resolveShortcut({ key: 'z', ctrlKey: true })).toBe('undo');
    expect(resolveShortcut({ key: 'Z', metaKey: true, shiftKey: true })).toBe('redo');
    expect(resolveShortcut({ key: 'y', ctrlKey: true })).toBe('redo');
    expect(resolveShortcut({ key: 'e', ctrlKey: true })).toBe('export');
    expect(resolveShortcut({ key: 'f', ctrlKey: true })).toBeNull();
    // Nothing is saved by hand: every change is a revision, and the browser keeps its own Ctrl+S.
    expect(resolveShortcut({ key: 's', ctrlKey: true })).toBeNull();
  });

  it('maps the VS Code style window shortcuts', () => {
    expect(resolveShortcut({ key: ',', ctrlKey: true })).toBe('settings');
    expect(resolveShortcut({ key: 'b', metaKey: true })).toBe('toggle-library');
    expect(resolveShortcut({ key: 'j', ctrlKey: true })).toBe('toggle-panel');
    expect(resolveShortcut({ key: ',' })).toBeNull();
  });

  it('toggles playback with the space bar and resolves delete, zoom, help and escape', () => {
    expect(resolveShortcut({ key: ' ' })).toBe('play-toggle');
    for (const key of ['Delete', 'Backspace']) expect(resolveShortcut({ key })).toBe('delete');
    for (const key of ['+', '=']) expect(resolveShortcut({ key })).toBe('zoom-in');
    expect(resolveShortcut({ key: '-' })).toBe('zoom-out');
    expect(resolveShortcut({ key: '0' })).toBe('zoom-fit');
    expect(resolveShortcut({ key: '?', shiftKey: true })).toBe('shortcuts');
    expect(resolveShortcut({ key: 'Escape' })).toBe('escape');
  });

  it('resolves duplicate, select all and the clipboard', () => {
    expect(resolveShortcut({ key: 'd', ctrlKey: true })).toBe('duplicate');
    expect(resolveShortcut({ key: 'a', metaKey: true })).toBe('select-all');
    expect(resolveShortcut({ key: 'c', ctrlKey: true })).toBe('copy');
    expect(resolveShortcut({ key: 'X', ctrlKey: true })).toBe('cut');
    expect(resolveShortcut({ key: 'v', metaKey: true })).toBe('paste');
  });

  it('leaves letters without a modifier to the editors', () => {
    for (const key of ['a', 'd', 'e', 'k', 'p', 'z', '1', '.']) expect(resolveShortcut({ key })).toBeNull();
  });

  it('does nothing in inputs, modals, IME composition, or with Alt held', () => {
    for (const key of [' ', '?', '+', 'Delete', 'Escape']) expect(resolveShortcut({ key }, true)).toBeNull();
    expect(resolveShortcut({ key: 'z', ctrlKey: true }, true)).toBeNull();
    expect(resolveShortcut({ key: ' ', isComposing: true })).toBeNull();
    expect(resolveShortcut({ key: 'z', ctrlKey: true, altKey: true })).toBeNull();
  });
});
