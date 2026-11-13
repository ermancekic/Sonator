// Pure note-editing math for the piano roll and the drum grid. Every edit is expressed as the edit_notes operation
// will apply it: the listed notes are removed, then the added ones are put in, replacing any note with the same
// start and pitch.
import { PPQ, type Note } from '../src/types';

export const SNAPS = [
  { id: '1/4', ticks: PPQ }, { id: '1/8', ticks: PPQ / 2 }, { id: '1/16', ticks: PPQ / 4 }, { id: '1/32', ticks: PPQ / 8 },
  { id: '1/8T', ticks: PPQ / 3 }, { id: '1/16T', ticks: PPQ / 6 },
] as const;
export const DRUM_STEPS = [
  { id: '1/8', ticks: PPQ / 2 }, { id: '1/16', ticks: PPQ / 4 }, { id: '1/32', ticks: PPQ / 8 }, { id: '1/16T', ticks: PPQ / 6 },
] as const;

export interface NoteRef { start: number; pitch: number }
export interface NoteEdit { remove: NoteRef[]; add: Note[]; selection: string[] }

export const noteKey = (note: NoteRef) => `${note.start}:${note.pitch}`;
export const snapDown = (tick: number, snap: number) => Math.floor(tick / snap) * snap;
export const snapRound = (tick: number, snap: number) => Math.round(tick / snap) * snap;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const byTime = (a: Note, b: Note) => a.start - b.start || a.pitch - b.pitch;

/** The notes after an edit, exactly as the engine applies edit_notes. */
export function applyEdit(notes: Note[], edit: Pick<NoteEdit, 'remove' | 'add'>): Note[] {
  const removed = new Set(edit.remove.map(noteKey));
  const kept = new Map(notes.filter(note => !removed.has(noteKey(note))).map(note => [noteKey(note), note]));
  for (const note of edit.add) kept.set(noteKey(note), note);
  return [...kept.values()].sort(byTime);
}
export const isEmptyEdit = (edit: NoteEdit | null) => !edit || (!edit.remove.length && !edit.add.length);

// --- geometry --------------------------------------------------------------------------------------------------------

export interface RollGeometry { pxPerTick: number; rowHeight: number }
export const pitchAtY = (y: number, geometry: RollGeometry) => clamp(127 - Math.floor(y / geometry.rowHeight), 0, 127);
export const yOfPitch = (pitch: number, geometry: RollGeometry) => (127 - pitch) * geometry.rowHeight;

/** The note under a point of the note area (content coordinates), and whether it is the body or the right edge. */
export function hitTest(notes: Note[], x: number, y: number, geometry: RollGeometry, edgePx = 6): { note: Note; part: 'body' | 'end' } | null {
  const pitch = pitchAtY(y, geometry);
  // Later notes are drawn on top, so they win.
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    if (note.pitch !== pitch) continue;
    const x0 = note.start * geometry.pxPerTick, x1 = (note.start + note.length) * geometry.pxPerTick;
    if (x < x0 || x > x1) continue;
    return { note, part: x1 - x <= Math.min(edgePx, (x1 - x0) / 3) ? 'end' : 'body' };
  }
  return null;
}

/** Keys of the notes that touch a rectangle given in ticks and pitches (inclusive). */
export function notesInRect(notes: Note[], area: { from: number; to: number; low: number; high: number }): string[] {
  return notes.filter(note => note.pitch >= area.low && note.pitch <= area.high && note.start < area.to && note.start + note.length > area.from).map(noteKey);
}

// --- edits -----------------------------------------------------------------------------------------------------------

/**
 * Moves the selected notes by whole ticks and semitones. The move is shortened as a whole so that every note stays
 * inside the pattern and the pitch range; null when nothing would move. ticks and pitches say how far it really moved.
 */
export function moveNotes(notes: Note[], keys: ReadonlySet<string>, dTicks: number, dPitch: number, window: number): (NoteEdit & { ticks: number; pitches: number }) | null {
  const selected = notes.filter(note => keys.has(noteKey(note)));
  if (!selected.length) return null;
  const minStart = Math.min(...selected.map(note => note.start)), maxStart = Math.max(...selected.map(note => note.start));
  const minPitch = Math.min(...selected.map(note => note.pitch)), maxPitch = Math.max(...selected.map(note => note.pitch));
  const ticks = clamp(dTicks, -minStart, window - 1 - maxStart);
  const pitches = clamp(dPitch, -minPitch, 127 - maxPitch);
  if (!ticks && !pitches) return null;
  const add = selected.map(note => ({ ...note, start: note.start + ticks, pitch: note.pitch + pitches }));
  return { remove: selected.map(({ start, pitch }) => ({ start, pitch })), add, selection: add.map(noteKey), ticks, pitches };
}

/** Lengthens or shortens the selected notes; a note never gets shorter than `minimum` or longer than the pattern. */
export function resizeNotes(notes: Note[], keys: ReadonlySet<string>, dTicks: number, minimum: number, window: number): NoteEdit | null {
  const selected = notes.filter(note => keys.has(noteKey(note)));
  const add = selected
    .map(note => ({ ...note, length: clamp(note.length + dTicks, Math.min(minimum, window - note.start), window - note.start) }))
    .filter((note, index) => note.length !== selected[index].length);
  if (!add.length) return null;
  return { remove: [], add, selection: selected.map(noteKey) };
}

export function deleteNotes(notes: Note[], keys: ReadonlySet<string>): NoteEdit | null {
  const remove = notes.filter(note => keys.has(noteKey(note))).map(({ start, pitch }) => ({ start, pitch }));
  return remove.length ? { remove, add: [], selection: [] } : null;
}

export function setVelocity(notes: Note[], keys: ReadonlySet<string>, velocity: number): NoteEdit | null {
  const value = clamp(Math.round(velocity), 1, 127);
  const add = notes.filter(note => keys.has(noteKey(note)) && note.velocity !== value).map(note => ({ ...note, velocity: value }));
  return add.length ? { remove: [], add, selection: [...keys] } : null;
}

/** The selected notes with their starts made relative to the earliest one, for the clipboard. */
export function copyNotes(notes: Note[], keys: ReadonlySet<string>): Note[] {
  const selected = notes.filter(note => keys.has(noteKey(note)));
  if (!selected.length) return [];
  const first = Math.min(...selected.map(note => note.start));
  return selected.map(note => ({ ...note, start: note.start - first }));
}

/** Clipboard notes placed from tick `at` on; notes that would start after the pattern are dropped. */
export function pasteNotes(clipboard: Note[], at: number, window: number): NoteEdit | null {
  const add = clipboard
    .map(note => ({ ...note, start: at + note.start }))
    .filter(note => note.start >= 0 && note.start < window)
    .map(note => ({ ...note, length: Math.min(note.length, window - note.start) }));
  return add.length ? { remove: [], add, selection: add.map(noteKey) } : null;
}

/** A copy of the selection right after itself, shifted by its length rounded up to `grid` ticks. */
export function duplicateNotes(notes: Note[], keys: ReadonlySet<string>, window: number, grid: number): NoteEdit | null {
  const selected = notes.filter(note => keys.has(noteKey(note)));
  if (!selected.length) return null;
  const first = Math.min(...selected.map(note => note.start));
  const end = Math.max(...selected.map(note => note.start + note.length));
  const shift = Math.max(grid, Math.ceil((end - first) / grid) * grid);
  return pasteNotes(selected.map(note => ({ ...note, start: note.start - first })), first + shift, window);
}

/** A new note, kept inside the pattern. */
export function addNote(note: Note, window: number): NoteEdit | null {
  if (note.start < 0 || note.start >= window || note.pitch < 0 || note.pitch > 127) return null;
  const added = { ...note, length: clamp(note.length, 1, window - note.start) };
  return { remove: [], add: [added], selection: [noteKey(added)] };
}

// --- drums -----------------------------------------------------------------------------------------------------------

/** The hits of one drum lane that start inside a cell. */
export const cellNotes = (notes: Note[], midi: number, cellStart: number, cellTicks: number) =>
  notes.filter(note => note.pitch === midi && note.start >= cellStart && note.start < cellStart + cellTicks);

export interface DrumCell { midi: number; start: number }

/**
 * Paints drum cells: in add mode empty cells get a hit (cells that already have one keep it), in erase mode every hit
 * inside the cells is removed.
 */
export function paintCells(notes: Note[], cells: DrumCell[], cellTicks: number, mode: 'add' | 'erase', velocity: number): NoteEdit | null {
  const seen = new Set<string>();
  const remove: NoteRef[] = [], add: Note[] = [];
  for (const cell of cells) {
    const key = noteKey({ start: cell.start, pitch: cell.midi });
    if (seen.has(key)) continue;
    seen.add(key);
    const inside = cellNotes(notes, cell.midi, cell.start, cellTicks);
    if (mode === 'erase') remove.push(...inside.map(({ start, pitch }) => ({ start, pitch })));
    else if (!inside.length) add.push({ start: cell.start, length: cellTicks, pitch: cell.midi, velocity });
  }
  return remove.length || add.length ? { remove, add, selection: [] } : null;
}

/** Cycles the strength of the hits in a cell: normal → accent → ghost → normal. */
export function cycleAccent(notes: Note[], cell: DrumCell, cellTicks: number): NoteEdit | null {
  const inside = cellNotes(notes, cell.midi, cell.start, cellTicks);
  if (!inside.length) return null;
  const next = (velocity: number) => velocity >= 115 ? 55 : velocity <= 70 ? 100 : 127;
  return { remove: [], add: inside.map(note => ({ ...note, velocity: next(note.velocity) })), selection: [] };
}
