import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { DrumLane, Note, Pattern } from '../src/types';
import { CANVAS_FONT, DATA, THEME } from './canvas-theme';
import { useT } from './i18n';
import { applyEdit, cellNotes, cycleAccent, isEmptyEdit, paintCells, snapDown, type DrumCell, type NoteEdit } from './pianoroll-helpers';
import { useCanvasView, usePlayhead } from './use-playhead';

const LABELS_WIDTH = 104;
const ROW = 24;
// Lanes alternate between the base and the sunken surface; the lane names sit on the panel like the track heads.
const COLORS = {
  bg: THEME.surfaceSunken, row: THEME.surfaceBase, rowAlt: THEME.surfaceSunken, bar: THEME.lineHover, beat: THEME.line, outside: DATA.outside,
  cell: THEME.surfaceRaised, cellBeat: THEME.surfaceHover, hit: DATA.drums, accent: DATA.drumsAccent, ghost: DATA.drumsGhost,
  label: THEME.text, labelBg: THEME.surfacePanel, line: THEME.line,
};

export interface DrumGridProps {
  pattern: Pattern;
  lanes: DrumLane[];
  barTicks: number;
  beatTicks: number;
  editable: boolean;
  /** Ticks per cell. */
  step: number;
  /** Pixels per tick. */
  zoom: number;
  onEdit(edit: NoteEdit, label: string): void;
  audition(lane: DrumLane, velocity: number): void;
  patternTick(songTick: number): number;
  hold(active: boolean): void;
  onHover(text: string): void;
  onFocus(): void;
}

interface Paint { mode: 'add' | 'erase'; velocity: number; cells: DrumCell[]; seen: Set<string> }

/** Step grid of a drum pattern: one row per sound of the kit. Click or drag to add or erase hits. */
export function DrumGrid(props: DrumGridProps) {
  const { pattern, lanes, barTicks, beatTicks, editable, step, zoom, onEdit, audition, hold, onHover, onFocus } = props;
  const t = useT();
  const paint = useRef<Paint | null>(null);
  const [draft, setDraft] = useState<Note[] | null>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const window = pattern.bars * barTicks;
  const cellWidth = step * zoom;
  const steps = Math.ceil(window / step);

  const { scrollRef, canvasRef } = useCanvasView((context, view) => {
    const { width, height, scrollLeft, scrollTop } = view;
    const notes = draft ?? pattern.notes;
    context.fillStyle = COLORS.bg;
    context.fillRect(0, 0, width, height);
    const first = Math.max(0, Math.floor(scrollLeft / cellWidth)), last = Math.min(steps - 1, Math.ceil((scrollLeft + width - LABELS_WIDTH) / cellWidth));
    lanes.forEach((lane, row) => {
      const y = row * ROW - scrollTop;
      if (y + ROW < 0 || y > height) return;
      context.fillStyle = row % 2 ? COLORS.rowAlt : COLORS.row;
      context.fillRect(LABELS_WIDTH, y, width - LABELS_WIDTH, ROW);
      for (let index = first; index <= last; index++) {
        const start = index * step;
        const x = LABELS_WIDTH + start * zoom - scrollLeft;
        const inside = cellNotes(notes, lane.midi, start, step);
        context.fillStyle = Math.floor(start / beatTicks) % 2 ? COLORS.cellBeat : COLORS.cell;
        context.fillRect(x + 1, y + 2, cellWidth - 2, ROW - 4);
        if (inside.length) {
          const velocity = Math.max(...inside.map(note => note.velocity));
          context.fillStyle = velocity >= 115 ? COLORS.accent : velocity <= 70 ? COLORS.ghost : COLORS.hit;
          context.fillRect(x + 2, y + 3, cellWidth - 4, ROW - 6);
        }
      }
    });
    for (let index = first; index <= last + 1; index++) {
      const start = index * step;
      if (start % beatTicks !== 0) continue;
      context.fillStyle = start % barTicks === 0 ? COLORS.bar : COLORS.beat;
      context.fillRect(Math.round(LABELS_WIDTH + start * zoom - scrollLeft), 0, 1, Math.min(height, lanes.length * ROW - scrollTop));
    }
    const end = LABELS_WIDTH + window * zoom - scrollLeft;
    if (end < width) { context.fillStyle = COLORS.outside; context.fillRect(Math.max(LABELS_WIDTH, end), 0, width, height); }
    // Lane names stay put while the steps scroll sideways.
    context.fillStyle = COLORS.labelBg;
    context.fillRect(0, 0, LABELS_WIDTH, height);
    context.font = `11px ${CANVAS_FONT}`;
    context.textBaseline = 'middle';
    lanes.forEach((lane, row) => {
      const y = row * ROW - scrollTop;
      context.fillStyle = COLORS.label;
      context.fillText(lane.name.slice(0, 14), 10, y + ROW / 2 + 0.5);
      context.fillStyle = COLORS.line;
      context.fillRect(0, y + ROW - 1, LABELS_WIDTH, 1);
    });
    context.fillStyle = COLORS.line;
    context.fillRect(LABELS_WIDTH - 1, 0, 1, height);
  });

  usePlayhead(tick => {
    const line = playhead.current, scroll = scrollRef.current;
    if (!line || !scroll) return;
    const inside = tick >= 0 ? props.patternTick(tick) : -1;
    const x = LABELS_WIDTH + inside * zoom - scroll.scrollLeft;
    const visible = inside >= 0 && x >= LABELS_WIDTH && x <= scroll.clientWidth;
    line.style.display = visible ? 'block' : 'none';
    if (visible) line.style.transform = `translateX(${x}px)`;
  });

  const cellAt = (event: { clientX: number; clientY: number }) => {
    const scroll = scrollRef.current!;
    const rect = scroll.getBoundingClientRect();
    const vx = event.clientX - rect.left, vy = event.clientY - rect.top;
    const row = Math.floor((vy + scroll.scrollTop) / ROW);
    const lane = lanes[row];
    const onBar = vx >= scroll.clientWidth || vy >= scroll.clientHeight;
    if (!lane || onBar) return { lane: null, onLabels: false, cell: null };
    if (vx < LABELS_WIDTH) return { lane, onLabels: true, cell: null };
    const start = snapDown((vx - LABELS_WIDTH + scroll.scrollLeft) / zoom, step);
    return { lane, onLabels: false, cell: start < window ? { midi: lane.midi, start } : null };
  };

  const addCell = (cell: DrumCell) => {
    const state = paint.current;
    if (!state) return;
    const key = `${cell.start}:${cell.midi}`;
    if (state.seen.has(key)) return;
    state.seen.add(key);
    state.cells.push(cell);
    const edit = paintCells(pattern.notes, state.cells, step, state.mode, state.velocity);
    setDraft(edit ? applyEdit(pattern.notes, edit) : pattern.notes);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    onFocus();
    if (event.button !== 0) return;
    const { lane, onLabels, cell } = cellAt(event);
    if (!lane) return;
    const velocity = event.shiftKey ? 127 : event.altKey ? 55 : 100;
    if (onLabels || !cell) { if (onLabels) audition(lane, velocity); return; }
    if (!editable) return;
    const existing = cellNotes(pattern.notes, cell.midi, cell.start, step);
    if (existing.length && event.shiftKey) {
      const edit = cycleAccent(pattern.notes, cell, step);
      if (edit) onEdit(edit, t('Betonung geändert'));
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    hold(true);
    paint.current = { mode: existing.length ? 'erase' : 'add', velocity, cells: [], seen: new Set() };
    addCell(cell);
    if (!existing.length) audition(lane, velocity);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const { lane, cell } = cellAt(event);
    onHover(lane ? `${lane.name}${cell ? ` · ${Math.floor(cell.start / barTicks) + 1}.${Math.floor((cell.start % barTicks) / beatTicks) + 1}` : ''}` : '');
    if (paint.current && cell) addCell(cell);
  };

  const onPointerUp = () => {
    const state = paint.current;
    if (!state) return;
    paint.current = null;
    setDraft(null);
    hold(false);
    const edit = paintCells(pattern.notes, state.cells, step, state.mode, state.velocity);
    if (edit && !isEmptyEdit(edit)) onEdit(edit, state.mode === 'add' ? t('Schläge gesetzt') : t('Schläge gelöscht'));
  };

  return <div className="canvas-view drum-grid">
    <canvas ref={canvasRef}/>
    <div
      ref={scrollRef} className="canvas-scroll" tabIndex={0} role="application" aria-label={t('Schlagzeug-Raster')}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onPointerLeave={() => { if (!paint.current) onHover(''); }} onFocus={onFocus}
      onContextMenu={event => event.preventDefault()}
    >
      <div style={{ width: LABELS_WIDTH + window * zoom, height: lanes.length * ROW }}/>
    </div>
    <div className="canvas-playhead" ref={playhead}/>
  </div>;
}
