import { useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import type { KeySpelling } from '../src/theory';
import type { Note, Pattern } from '../src/types';
import { CANVAS_FONT, DATA, THEME } from './canvas-theme';
import { useT } from './i18n';
import {
  addNote, applyEdit, deleteNotes, hitTest, isEmptyEdit, moveNotes, noteKey, notesInRect, pitchAtY, resizeNotes, snapDown, snapRound,
  type NoteEdit,
} from './pianoroll-helpers';
import { useCanvasView, usePlayhead } from './use-playhead';
import { noteName } from './view-helpers';

export const KEYS_WIDTH = 56;
const ROW = 12;
const BLACK = new Set([1, 3, 6, 8, 10]);
// The note area is a canvas well: white-key rows on the base surface, black-key rows sunken.
const COLORS = {
  bg: THEME.surfaceSunken, rowWhite: THEME.surfaceBase, rowBlack: THEME.surfaceSunken, outOfKey: DATA.outOfKey, octave: THEME.line,
  bar: THEME.lineHover, beat: THEME.line, snap: THEME.lineSoft, outside: DATA.outside,
  note: DATA.synth, noteSelected: DATA.synthSelected, noteEdge: DATA.noteEdge, text: THEME.textStrong,
  keyWhite: THEME.text, keyBlack: THEME.surfaceRaised, keyLine: THEME.textMuted, keyLabel: THEME.surfaceActive, marquee: DATA.marquee,
};

export interface PianoRollProps {
  pattern: Pattern;
  barTicks: number;
  beatTicks: number;
  /** Pitch classes of the song key; rows outside it are darker. */
  scale: Set<number> | null;
  /** How the song key spells notes (keySpelling): the hover names notes as the server does. */
  spelling: KeySpelling;
  editable: boolean;
  snap: number;
  tool: 'draw' | 'select';
  /** Pixels per tick. */
  zoom: number;
  selection: ReadonlySet<string>;
  onSelection(keys: Set<string>): void;
  onEdit(edit: NoteEdit, label: string): void;
  audition(pitch: number, velocity: number): void;
  /** The tick inside this pattern that sounds at a song tick, or -1 when the pattern is not playing there. */
  patternTick(songTick: number): number;
  hold(active: boolean): void;
  onHover(text: string): void;
  onFocus(): void;
  onZoom(zoom: number): void;
  /** Last pointer position in pattern ticks: where a paste lands. */
  pointerTick: MutableRefObject<number>;
  /** Length of the last drawn or resized note, reused for the next one. */
  lastLength: MutableRefObject<number>;
}

type Gesture =
  | { kind: 'move'; startX: number; anchor: Note; keys: Set<string>; lastPitch: number }
  | { kind: 'resize'; startX: number; anchor: Note; keys: Set<string> }
  | { kind: 'create'; note: Note }
  | { kind: 'marquee'; x0: number; y0: number; additive: Set<string> };
interface Draft { notes: Note[]; selection: ReadonlySet<string>; edit: NoteEdit | null; marquee?: { x0: number; y0: number; x1: number; y1: number } }

/** Where a tick lies in its pattern, as bar.beat.sixteenth counted from 1. */
const position = (tick: number, barTicks: number, beatTicks: number) =>
  `${Math.floor(tick / barTicks) + 1}.${Math.floor((tick % barTicks) / beatTicks) + 1}.${Math.floor((tick % beatTicks) / 24) + 1}`;

/** Piano roll of one pattern: draw, move, resize, select and delete notes. Every finished gesture is one edit. */
export function PianoRoll(props: PianoRollProps) {
  const { pattern, barTicks, beatTicks, scale, spelling, editable, snap, tool, zoom, selection, onSelection, onEdit, audition, hold, onHover, onFocus } = props;
  const t = useT();
  const gesture = useRef<Gesture | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const setDraft = (next: Draft | null) => { draftRef.current = next; setDraftState(next); };
  const playhead = useRef<HTMLDivElement>(null);
  const window = pattern.bars * barTicks;
  const geometry = { pxPerTick: zoom, rowHeight: ROW };

  const { scrollRef, canvasRef } = useCanvasView((context, view) => {
    const { width, height, scrollLeft, scrollTop } = view;
    const notes = draft?.notes ?? pattern.notes, selected = draft?.selection ?? selection;
    context.fillStyle = COLORS.bg;
    context.fillRect(0, 0, width, height);
    const firstRow = Math.max(0, Math.floor(scrollTop / ROW)), lastRow = Math.min(127, Math.ceil((scrollTop + height) / ROW));
    for (let row = firstRow; row <= lastRow; row++) {
      const pitch = 127 - row, y = row * ROW - scrollTop, pc = pitch % 12;
      context.fillStyle = BLACK.has(pc) ? COLORS.rowBlack : COLORS.rowWhite;
      context.fillRect(KEYS_WIDTH, y, width - KEYS_WIDTH, ROW);
      if (scale && !scale.has(pc)) { context.fillStyle = COLORS.outOfKey; context.fillRect(KEYS_WIDTH, y, width - KEYS_WIDTH, ROW); }
      if (pc === 0) { context.fillStyle = COLORS.octave; context.fillRect(KEYS_WIDTH, y + ROW - 1, width - KEYS_WIDTH, 1); }
    }
    // Snap lines only where they are far enough apart to read.
    const step = snap * zoom >= 6 ? snap : beatTicks * zoom >= 6 ? beatTicks : barTicks;
    const left = scrollLeft / zoom, right = (scrollLeft + width - KEYS_WIDTH) / zoom;
    for (let tick = Math.floor(left / step) * step; tick <= Math.min(right, window); tick += step) {
      const x = Math.round(KEYS_WIDTH + tick * zoom - scrollLeft);
      context.fillStyle = tick % barTicks === 0 ? COLORS.bar : tick % beatTicks === 0 ? COLORS.beat : COLORS.snap;
      context.fillRect(x, 0, 1, height);
    }
    const end = KEYS_WIDTH + window * zoom - scrollLeft;
    if (end < width) { context.fillStyle = COLORS.outside; context.fillRect(Math.max(KEYS_WIDTH, end), 0, width, height); }
    for (const note of notes) {
      const x0 = KEYS_WIDTH + note.start * zoom - scrollLeft, x1 = KEYS_WIDTH + (note.start + note.length) * zoom - scrollLeft;
      const y = (127 - note.pitch) * ROW - scrollTop;
      if (x1 < KEYS_WIDTH || x0 > width || y + ROW < 0 || y > height) continue;
      const isSelected = selected.has(noteKey(note));
      const w = Math.max(2, x1 - x0 - 1);
      context.globalAlpha = 0.45 + 0.55 * note.velocity / 127;
      context.fillStyle = isSelected ? COLORS.noteSelected : COLORS.note;
      context.fillRect(x0, y + 1, w, ROW - 2);
      context.globalAlpha = 1;
      context.fillStyle = COLORS.noteEdge;
      context.fillRect(x0, y + 1, 1, ROW - 2);
      if (isSelected) { context.strokeStyle = COLORS.text; context.lineWidth = 1; context.strokeRect(x0 + 0.5, y + 1.5, w - 1, ROW - 3); }
    }
    if (draft?.marquee) {
      const { x0, y0, x1, y1 } = draft.marquee;
      context.strokeStyle = COLORS.marquee; context.setLineDash([4, 3]);
      context.strokeRect(KEYS_WIDTH + Math.min(x0, x1) - scrollLeft + 0.5, Math.min(y0, y1) - scrollTop + 0.5, Math.abs(x1 - x0), Math.abs(y1 - y0));
      context.setLineDash([]);
    }
    // The keyboard stays put while the notes scroll sideways.
    context.font = `9px ${CANVAS_FONT}`;
    context.textBaseline = 'middle';
    for (let row = firstRow; row <= lastRow; row++) {
      const pitch = 127 - row, y = row * ROW - scrollTop, pc = pitch % 12;
      context.fillStyle = BLACK.has(pc) ? COLORS.keyBlack : COLORS.keyWhite;
      context.fillRect(0, y, KEYS_WIDTH - 1, ROW);
      context.fillStyle = COLORS.keyLine;
      if (pc === 0 || pc === 5) context.fillRect(0, y + ROW - 1, KEYS_WIDTH - 1, 1);
      // Every C row is labelled as an octave landmark, in any key; the hover names that row B#3 in C# minor or F# major.
      if (pc === 0) { context.fillStyle = COLORS.keyLabel; context.fillText(noteName(pitch), 6, y + ROW / 2 + 0.5); }
    }
    context.fillStyle = COLORS.octave;
    context.fillRect(KEYS_WIDTH - 1, 0, 1, height);
  });

  // Start with the notes in view, or around middle C for an empty pattern.
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const pitches = pattern.notes.map(note => note.pitch);
    const centre = pitches.length ? (Math.min(...pitches) + Math.max(...pitches)) / 2 : 64;
    scroll.scrollTop = Math.max(0, (127 - centre) * ROW - scroll.clientHeight / 2);
    scroll.scrollLeft = 0;
    // Only when another pattern opens: later edits must not move the view.
  }, [pattern.id]); // eslint-disable-line react-hooks/exhaustive-deps

  usePlayhead(tick => {
    const line = playhead.current, scroll = scrollRef.current;
    if (!line || !scroll) return;
    const inside = tick >= 0 ? props.patternTick(tick) : -1;
    const x = KEYS_WIDTH + inside * zoom - scroll.scrollLeft;
    const visible = inside >= 0 && x >= KEYS_WIDTH && x <= scroll.clientWidth;
    line.style.display = visible ? 'block' : 'none';
    if (visible) line.style.transform = `translateX(${x}px)`;
  });

  const point = (event: { clientX: number; clientY: number }) => {
    const scroll = scrollRef.current!;
    const rect = scroll.getBoundingClientRect();
    const vx = event.clientX - rect.left, vy = event.clientY - rect.top;
    return { vx, vy, x: vx - KEYS_WIDTH + scroll.scrollLeft, y: vy + scroll.scrollTop, onKeys: vx < KEYS_WIDTH, onBar: vx >= scroll.clientWidth || vy >= scroll.clientHeight };
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    onFocus();
    if (event.button !== 0) return;
    const p = point(event);
    if (p.onBar) return;
    const pitch = pitchAtY(p.y, geometry);
    if (p.onKeys) { audition(pitch, 100); return; }
    const notes = pattern.notes;
    const hit = hitTest(notes, p.x, p.y, geometry);
    if (hit && event.altKey) {
      if (editable) { const edit = deleteNotes(notes, new Set([noteKey(hit.note)])); if (edit) onEdit(edit, t('Note gelöscht')); }
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    if (hit) {
      const key = noteKey(hit.note);
      if (event.shiftKey && selection.has(key)) { const next = new Set(selection); next.delete(key); onSelection(next); return; }
      const keys = selection.has(key) ? new Set(selection) : event.shiftKey ? new Set([...selection, key]) : new Set([key]);
      onSelection(keys);
      if (!editable) return;
      hold(true);
      if (hit.part === 'end') gesture.current = { kind: 'resize', startX: p.x, anchor: hit.note, keys };
      else { gesture.current = { kind: 'move', startX: p.x, anchor: hit.note, keys, lastPitch: hit.note.pitch }; audition(hit.note.pitch, hit.note.velocity); }
      return;
    }
    if (tool === 'select' || event.shiftKey || !editable) {
      const additive = event.shiftKey ? new Set(selection) : new Set<string>();
      if (!event.shiftKey) onSelection(new Set());
      gesture.current = { kind: 'marquee', x0: p.x, y0: p.y, additive };
      setDraft({ notes, selection: additive, edit: null, marquee: { x0: p.x, y0: p.y, x1: p.x, y1: p.y } });
      return;
    }
    const start = snapDown(Math.max(0, p.x / zoom), snap);
    const edit = addNote({ start, length: props.lastLength.current, pitch, velocity: 100 }, window);
    if (!edit) return;
    hold(true);
    gesture.current = { kind: 'create', note: edit.add[0] };
    setDraft({ notes: applyEdit(notes, edit), selection: new Set(edit.selection), edit });
    audition(pitch, 100);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const p = point(event);
    const pitch = pitchAtY(p.y, geometry), tick = Math.max(0, p.x / zoom);
    props.pointerTick.current = tick;
    if (!p.onKeys && !p.onBar) onHover(`${noteName(pitch, spelling)} · ${position(Math.min(tick, window - 1), barTicks, beatTicks)}`);
    const current = gesture.current;
    const notes = pattern.notes;
    if (!current) {
      const hit = p.onKeys ? null : hitTest(notes, p.x, p.y, geometry);
      event.currentTarget.style.cursor = !editable ? 'default' : hit?.part === 'end' ? 'ew-resize' : hit ? 'move' : tool === 'select' ? 'crosshair' : 'cell';
      return;
    }
    if (current.kind === 'move') {
      const dTicks = snapRound(current.anchor.start + (p.x - current.startX) / zoom, snap) - current.anchor.start;
      const edit = moveNotes(notes, current.keys, dTicks, pitch - current.anchor.pitch, window);
      setDraft({ notes: edit ? applyEdit(notes, edit) : notes, selection: edit ? new Set(edit.selection) : current.keys, edit });
      const now = current.anchor.pitch + (edit?.pitches ?? 0);
      if (now !== current.lastPitch) { current.lastPitch = now; audition(now, current.anchor.velocity); }
    } else if (current.kind === 'resize') {
      const end = current.anchor.start + current.anchor.length;
      const edit = resizeNotes(notes, current.keys, snapRound(end + (p.x - current.startX) / zoom, snap) - end, Math.min(snap, current.anchor.length), window);
      setDraft({ notes: edit ? applyEdit(notes, edit) : notes, selection: current.keys, edit });
    } else if (current.kind === 'create') {
      const end = Math.max(current.note.start + snap, snapRound(tick, snap));
      const edit = addNote({ ...current.note, length: end - current.note.start }, window);
      if (edit) setDraft({ notes: applyEdit(notes, edit), selection: new Set(edit.selection), edit });
    } else {
      const keys = notesInRect(notes, {
        from: Math.min(current.x0, p.x) / zoom, to: Math.max(current.x0, p.x) / zoom,
        low: pitchAtY(Math.max(current.y0, p.y), geometry), high: pitchAtY(Math.min(current.y0, p.y), geometry),
      });
      setDraft({ notes, selection: new Set([...current.additive, ...keys]), edit: null, marquee: { x0: current.x0, y0: current.y0, x1: p.x, y1: p.y } });
    }
  };

  const onPointerUp = () => {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    const finished = draftRef.current;
    setDraft(null);
    if (current.kind === 'marquee') { onSelection(new Set(finished?.selection ?? [])); return; }
    hold(false);
    const edit = finished?.edit ?? null;
    if (!edit || isEmptyEdit(edit)) return;
    if (current.kind === 'create' || current.kind === 'resize') props.lastLength.current = edit.add[0]?.length ?? props.lastLength.current;
    onEdit(edit, current.kind === 'create' ? t('Note gesetzt') : current.kind === 'resize' ? t('Notenlänge geändert') : t('Noten verschoben'));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { onSelection(new Set()); return; }
    if (!editable || !selection.size) return;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-snap, 0], ArrowRight: [snap, 0], ArrowUp: [0, event.shiftKey ? 12 : 1], ArrowDown: [0, event.shiftKey ? -12 : -1],
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const edit = moveNotes(pattern.notes, selection, move[0], move[1], window);
    if (!edit) return;
    onEdit(edit, t('Noten verschoben'));
    if (edit.pitches) audition(edit.add[0].pitch, edit.add[0].velocity);
  };

  return <div className="canvas-view piano-roll">
    <canvas ref={canvasRef}/>
    <div
      ref={scrollRef} className="canvas-scroll" tabIndex={0} role="application" aria-label={t('Piano-Roll')}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onPointerLeave={() => { if (!gesture.current) onHover(''); }}
      onKeyDown={onKeyDown} onFocus={onFocus}
      onContextMenu={event => {
        event.preventDefault();
        if (!editable) return;
        const p = point(event);
        const hit = p.onKeys ? null : hitTest(pattern.notes, p.x, p.y, geometry);
        const edit = hit ? deleteNotes(pattern.notes, new Set([noteKey(hit.note)])) : null;
        if (edit) onEdit(edit, t('Note gelöscht'));
      }}
      onWheel={event => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        const scroll = scrollRef.current!;
        const p = point(event);
        const next = Math.min(4, Math.max(0.12, zoom * (event.deltaY < 0 ? 1.2 : 1 / 1.2)));
        // Keep the tick under the pointer where it is.
        const tick = p.x / zoom;
        props.onZoom(next);
        requestAnimationFrame(() => { scroll.scrollLeft = Math.max(0, tick * next - (p.vx - KEYS_WIDTH)); });
      }}
    >
      <div style={{ width: KEYS_WIDTH + window * zoom, height: 128 * ROW }}/>
    </div>
    <div className="canvas-playhead" ref={playhead}/>
  </div>;
}
