import { describe, expect, it } from 'vitest';
import { applyOperations, createDocument, fullScope } from '../src/engine.js';
import type { MusicDocument, Note } from '../src/types.js';
import {
  addNote, applyEdit, copyNotes, cycleAccent, deleteNotes, duplicateNotes, hitTest, isEmptyEdit, moveNotes, noteKey, notesInRect, paintCells,
  pasteNotes, pitchAtY, resizeNotes, setVelocity, snapDown, snapRound, yOfPitch, type NoteEdit,
} from '../web/pianoroll-helpers.js';

const n = (start: number, pitch: number, length = 96, velocity = 100): Note => ({ start, length, pitch, velocity });
const notes = [n(0, 60), n(96, 64), n(192, 67, 192)];
const keys = (...list: Note[]) => new Set(list.map(noteKey));
const WINDOW = 384;

/** Applies an edit through the real engine, proving the helper produces what edit_notes accepts. */
function throughEngine(start: Note[], edit: NoteEdit): Note[] {
  const base = createDocument({ kind: 'music', bars: 1, tracks: [{ id: 'lead' }] }) as MusicDocument;
  const withNotes = applyOperations(base, [{ op: 'add_pattern', trackId: 'lead', id: 'A' }, { op: 'edit_notes', trackId: 'lead', patternId: 'A', add: start }], fullScope()).document as MusicDocument;
  const result = applyOperations(withNotes, [{ op: 'edit_notes', trackId: 'lead', patternId: 'A', remove: edit.remove, add: edit.add }], fullScope()).document as MusicDocument;
  return result.tracks[0].patterns[0].notes;
}

describe('piano roll helpers', () => {
  it('snaps and maps pitches to rows', () => {
    expect(snapDown(50, 24)).toBe(48);
    expect(snapRound(37, 24)).toBe(48);
    expect(snapRound(35, 24)).toBe(24);
    const geometry = { pxPerTick: 1, rowHeight: 12 };
    expect(pitchAtY(0, geometry)).toBe(127);
    expect(pitchAtY(yOfPitch(60, geometry) + 5, geometry)).toBe(60);
    expect(pitchAtY(99999, geometry)).toBe(0);
  });
  it('hits note bodies and right edges', () => {
    const geometry = { pxPerTick: 1, rowHeight: 12 };
    const y = yOfPitch(64, geometry) + 6;
    expect(hitTest(notes, 120, y, geometry)).toEqual({ note: notes[1], part: 'body' });
    expect(hitTest(notes, 190, y, geometry)).toEqual({ note: notes[1], part: 'end' });
    expect(hitTest(notes, 200, y, geometry)).toBeNull();
    expect(hitTest(notes, 120, yOfPitch(65, geometry) + 6, geometry)).toBeNull();
    expect(notesInRect(notes, { from: 100, to: 200, low: 60, high: 66 })).toEqual([noteKey(notes[1])]);
    expect(notesInRect(notes, { from: 0, to: 400, low: 0, high: 127 })).toHaveLength(3);
  });
  it('moves the selection as a group and stops at the edges', () => {
    const edit = moveNotes(notes, keys(notes[0], notes[1]), 24, 2, WINDOW)!;
    expect(edit.add).toEqual([n(24, 62), n(120, 66)]);
    expect(edit.selection).toEqual(['24:62', '120:66']);
    expect(throughEngine(notes, edit)).toEqual(applyEdit(notes, edit));
    // The group stops where its first note reaches the start.
    expect(moveNotes(notes, keys(notes[1]), -500, 0, WINDOW)!.add[0].start).toBe(0);
    expect(moveNotes(notes, keys(notes[2]), 1000, 0, WINDOW)!.add[0].start).toBe(WINDOW - 1);
    expect(moveNotes(notes, keys(notes[2]), 0, 100, WINDOW)!.pitches).toBe(60);
    expect(moveNotes(notes, keys(notes[0]), 0, 0, WINDOW)).toBeNull();
    expect(moveNotes(notes, new Set(), 24, 0, WINDOW)).toBeNull();
  });
  it('replaces a note it lands on, as edit_notes does', () => {
    const edit = moveNotes(notes, keys(notes[0]), 96, 4, WINDOW)!;
    const result = applyEdit(notes, edit);
    expect(result).toEqual([n(96, 64), n(192, 67, 192)]);
    expect(throughEngine(notes, edit)).toEqual(result);
  });
  it('resizes within the pattern and keeps a minimum length', () => {
    const edit = resizeNotes(notes, keys(notes[0], notes[2]), 48, 24, WINDOW)!;
    expect(edit.add).toEqual([n(0, 60, 144)]);
    expect(resizeNotes(notes, keys(notes[0]), -500, 24, WINDOW)!.add[0].length).toBe(24);
    expect(resizeNotes(notes, keys(notes[2]), 48, 24, WINDOW)).toBeNull();
    expect(throughEngine(notes, edit)).toEqual(applyEdit(notes, edit));
  });
  it('adds, deletes and changes velocity', () => {
    expect(addNote(n(360, 72, 96), WINDOW)!.add).toEqual([n(360, 72, 24)]);
    expect(addNote(n(400, 72), WINDOW)).toBeNull();
    const removed = deleteNotes(notes, keys(notes[1]))!;
    expect(removed).toEqual({ remove: [{ start: 96, pitch: 64 }], add: [], selection: [] });
    expect(throughEngine(notes, removed)).toEqual([notes[0], notes[2]]);
    expect(deleteNotes(notes, new Set())).toBeNull();
    const louder = setVelocity(notes, keys(notes[0], notes[1]), 300)!;
    expect(louder.add.map(note => note.velocity)).toEqual([127, 127]);
    expect(setVelocity(notes, keys(notes[0]), 100)).toBeNull();
    expect(isEmptyEdit({ remove: [], add: [], selection: [] })).toBe(true);
    expect(isEmptyEdit(null)).toBe(true);
  });
  it('copies, pastes and duplicates', () => {
    const clipboard = copyNotes(notes, keys(notes[1], notes[2]));
    expect(clipboard).toEqual([n(0, 64), n(96, 67, 192)]);
    expect(pasteNotes(clipboard, 192, WINDOW)!.add).toEqual([n(192, 64), n(288, 67, 96)]);
    expect(pasteNotes(clipboard, 384, WINDOW)).toBeNull();
    const duplicate = duplicateNotes(notes, keys(notes[0]), WINDOW, 96)!;
    expect(duplicate.add).toEqual([n(96, 60)]);
    expect(duplicateNotes(notes, keys(notes[0], notes[1]), WINDOW, 96)!.add).toEqual([n(192, 60), n(288, 64)]);
  });
});

describe('drum grid helpers', () => {
  const hits = [n(0, 36, 24), n(96, 38, 24, 127), n(100, 42, 12)];
  it('paints and erases cells', () => {
    const added = paintCells(hits, [{ midi: 36, start: 24 }, { midi: 36, start: 0 }, { midi: 36, start: 24 }], 24, 'add', 100)!;
    expect(added).toEqual({ remove: [], add: [n(24, 36, 24)], selection: [] });
    const erased = paintCells(hits, [{ midi: 42, start: 96 }, { midi: 38, start: 96 }], 24, 'erase', 100)!;
    expect(erased.remove).toEqual([{ start: 100, pitch: 42 }, { start: 96, pitch: 38 }]);
    expect(paintCells(hits, [{ midi: 36, start: 0 }], 24, 'add', 100)).toBeNull();
  });
  it('cycles the accent of a hit', () => {
    expect(cycleAccent(hits, { midi: 36, start: 0 }, 24)!.add[0].velocity).toBe(127);
    expect(cycleAccent(hits, { midi: 38, start: 96 }, 24)!.add[0].velocity).toBe(55);
    expect(cycleAccent([n(0, 36, 24, 55)], { midi: 36, start: 0 }, 24)!.add[0].velocity).toBe(100);
    expect(cycleAccent(hits, { midi: 36, start: 24 }, 24)).toBeNull();
  });
});
