import { describe, expect, it } from 'vitest';
import { createDocument, applyOperations, fullScope } from '../src/engine.js';
import type { MusicDocument, Track } from '../src/types.js';
import { barAt, clipAt, clipSpan, duplicateClip, firstFit, fits, lastUsedBar, moveClip, nextPatternId, nextTrackId, placeClip, removeClip } from '../web/arrangement-helpers.js';

/** One track with a one-bar pattern A on bars 1 and 2 and a two-bar pattern B on bars 5-6, in an 8-bar song. */
function song(): MusicDocument {
  const doc = createDocument({ kind: 'music', bars: 8, tracks: [{ id: 'lead' }] }) as MusicDocument;
  return applyOperations(doc, [
    { op: 'add_pattern', trackId: 'lead', id: 'A' }, { op: 'add_pattern', trackId: 'lead', id: 'B', bars: 2 },
    { op: 'arrange', trackId: 'lead', sequence: 'A A . . B _ . .' },
  ], fullScope()).document as MusicDocument;
}
const lead = (doc = song()): Track => doc.tracks[0];
const valid = (doc: MusicDocument, clips: Track['clips'] | null) =>
  clips !== null && applyOperations(doc, [{ op: 'arrange', trackId: 'lead', clips }], fullScope()).validation.valid;

describe('arrangement helpers', () => {
  it('knows which clip sounds on a bar and how far it reaches', () => {
    const track = lead();
    expect(clipAt(track, 2)).toEqual({ bar: 2, patternId: 'A' });
    expect(clipAt(track, 6)).toEqual({ bar: 5, patternId: 'B' });
    expect(clipAt(track, 3)).toBeUndefined();
    expect(clipSpan(track, { bar: 5, patternId: 'B' })).toEqual({ from: 5, to: 6 });
    expect(lastUsedBar(song())).toBe(6);
  });
  it('checks overlaps and the end of the song', () => {
    const track = lead();
    expect(fits(track, 1, 3, 8)).toBe(true);
    expect(fits(track, 2, 3, 8)).toBe(true);
    expect(fits(track, 2, 4, 8)).toBe(false);
    expect(fits(track, 2, 8, 8)).toBe(false);
    expect(fits(track, 1, 0, 8)).toBe(false);
    expect(fits(track, 2, 6, 8, 5)).toBe(true);
    expect(firstFit(track, 2, 1, 8)).toBe(3);
    expect(firstFit(track, 2, 4, 8)).toBe(7);
    expect(firstFit(track, 3, 4, 8)).toBeNull();
  });
  it('places, moves, removes and duplicates clips into arrangements the engine accepts', () => {
    const doc = song(), track = lead(doc);
    const placed = placeClip(track, 'B', 3, 8);
    expect(placed).toEqual([{ bar: 1, patternId: 'A' }, { bar: 2, patternId: 'A' }, { bar: 3, patternId: 'B' }, { bar: 5, patternId: 'B' }]);
    expect(valid(doc, placed)).toBe(true);
    expect(placeClip(track, 'B', 4, 8)).toBeNull();
    const moved = moveClip(track, 5, 7, 8);
    expect(moved?.at(-1)).toEqual({ bar: 7, patternId: 'B' });
    expect(valid(doc, moved)).toBe(true);
    expect(moveClip(track, 5, 8, 8)).toBeNull();
    expect(moveClip(track, 5, 5, 8)).toBeNull();
    expect(moveClip(track, 4, 3, 8)).toBeNull();
    expect(removeClip(track, 2)).toEqual([{ bar: 1, patternId: 'A' }, { bar: 5, patternId: 'B' }]);
    const copy = duplicateClip(track, 5, 8);
    expect(copy).toEqual({ bar: 7, clips: [...track.clips, { bar: 7, patternId: 'B' }] });
    expect(valid(doc, copy!.clips)).toBe(true);
    expect(duplicateClip(track, 2, 8)?.bar).toBe(3);
    expect(duplicateClip(track, 3, 8)).toBeNull();
  });
  it('hands out short free IDs', () => {
    const track = lead();
    expect(nextPatternId(track)).toBe('C');
    const full = { ...track, patterns: Array.from({ length: 26 }, (_, index) => ({ id: String.fromCharCode(65 + index), name: 'x', bars: 1, notes: [] })) };
    expect(nextPatternId(full)).toBe('A2');
    expect(nextTrackId(song(), 'lead')).toBe('lead-2');
    expect(nextTrackId(song(), 'drums')).toBe('drums');
    expect(barAt(0, 64)).toBe(1);
    expect(barAt(63.9, 64)).toBe(1);
    expect(barAt(64, 64)).toBe(2);
    expect(barAt(-20, 64)).toBe(1);
  });
});
