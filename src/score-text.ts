// Browser-safe. The whole song bar by bar as text: planned and heard chords, sections, and every track's notes as they
// sound (chords followed, clips transposed) in the notation agents write. For reading, not for writing back: patterns
// are edited with read_notes and write_notes.
import { formatDrums, formatLines } from './notation.js';
import { chordTimeline, flattenTrack, ticksPerBar } from './timeline.js';
import { noteName, keySpelling } from './theory.js';
import { PPQ, type MusicDocument, type Note } from './types.js';

export const MAX_SCORE_BARS = 32;

export interface ScoreRow {
  bar: number;
  section?: string;
  chord: { planned?: string; heard?: string };
  /** Pitched tracks: one line per voice joined by " / "; drum tracks: the lanes that play, as cells. */
  tracks: Record<string, string | Record<string, string>>;
  /** Notes between the grid steps (strums, played timing), which the notation cannot show: name@beat per track. */
  offGrid?: Record<string, string>;
  /**
   * First row only: per track, the notes that started before the excerpt and still sound at its first bar line. The
   * notation shows them from there, but they are not struck again.
   */
  held?: Record<string, string>;
}
export interface ScoreText {
  bars: { from: number; to: number };
  grid: Record<string, number>;
  rows: ScoreRow[];
}

/** The song from bar `from` to bar `to` (at most MAX_SCORE_BARS) as text rows. heard: the analysed chord of every bar. */
export function readScore(doc: MusicDocument, range: { from?: number; to?: number } = {}, heard: string[] = []): ScoreText {
  const from = Math.max(1, range.from ?? 1);
  const to = Math.min(doc.bars, range.to ?? Math.min(doc.bars, from + MAX_SCORE_BARS - 1));
  if (from > to) throw new Error(`INVALID_BARS: bars must lie within 1-${doc.bars} with from <= to.`);
  if (to - from + 1 > MAX_SCORE_BARS) throw new Error(`INVALID_BARS: read_score shows at most ${MAX_SCORE_BARS} bars at once; read a longer song in parts.`);
  const barTicks = ticksPerBar(doc), offset = (from - 1) * barTicks, count = to - from + 1;
  const spelling = keySpelling(doc.key.tonic, doc.key.scale);
  const spans = chordTimeline(doc);
  const rows: ScoreRow[] = Array.from({ length: count }, (_, index) => {
    const bar = from + index;
    const inBar = spans.filter(span => span.start < bar * barTicks && span.end > (bar - 1) * barTicks);
    const planned = inBar.map(span => (span.start < (bar - 1) * barTicks ? `(${span.symbol})` : span.symbol)).join(' ');
    const section = doc.plan?.sections.find(entry => bar >= entry.from && bar <= entry.to)?.name;
    return { bar, ...(section ? { section } : {}), chord: { ...(planned ? { planned } : {}), ...(heard[bar - 1] ? { heard: heard[bar - 1] } : {}) }, tracks: {} };
  });
  const grid: Record<string, number> = {};
  const beatTicks = PPQ * 4 / doc.timeSignature[1];
  /** Lists notes the notation leaves out in their bars' rows, so no note goes missing without a trace. */
  const markOffGrid = (trackId: string, notes: Note[], name: (pitch: number) => string) => {
    for (const note of notes) {
      const index = Math.floor(note.start / barTicks);
      if (index < 0 || index >= count) continue;
      const beat = Math.round(((note.start % barTicks) / beatTicks + 1) * 100) / 100;
      const row = rows[index];
      const text = `${name(note.pitch)}@${beat}`;
      row.offGrid = { ...row.offGrid, [trackId]: row.offGrid?.[trackId] ? `${row.offGrid[trackId]} ${text}` : text };
    }
  };
  for (const track of doc.tracks) {
    if (track.muted) continue;
    // A synth note held from before the excerpt still sounds in it, so it opens the excerpt from its first bar line;
    // the first row names it as held, so it does not read as a new attack.
    const timeline = flattenTrack(doc, track, spans).filter(note => note.start < to * barTicks);
    const held = track.kind === 'synth' ? timeline.filter(note => note.start < offset && note.start + note.length > offset) : [];
    const notes = timeline
      .filter(note => note.start >= offset || held.includes(note))
      .map(({ bar: _bar, patternId: _pattern, ...note }) => note.start >= offset ? { ...note, start: note.start - offset } : { ...note, start: 0, length: note.start + note.length - offset });
    if (!notes.length) continue;
    if (held.length) rows[0].held = { ...rows[0].held, [track.id]: [...new Set(held.map(note => note.pitch))].sort((a, b) => a - b).map(pitch => noteName(pitch, spelling)).join(' ') };
    if (track.kind === 'drums') {
      const laneOf = new Map(track.kit.lanes.map(lane => [lane.midi, lane.id]));
      const written = formatDrums(notes, laneOf, { bars: count, timeSignature: doc.timeSignature });
      grid[track.id] = written.grid;
      markOffGrid(track.id, written.offGrid, pitch => laneOf.get(pitch) ?? noteName(pitch, spelling));
      for (const [lane, cells] of Object.entries(written.lanes)) {
        cells.split('|').forEach((segment, index) => {
          if (!/[xXofr]/.test(segment)) return;
          const row = rows[index].tracks[track.id];
          rows[index].tracks[track.id] = { ...(typeof row === 'object' ? row : {}), [lane]: segment };
        });
      }
      continue;
    }
    const written = formatLines(notes, { bars: count, timeSignature: doc.timeSignature, spelling });
    grid[track.id] = written.grid;
    markOffGrid(track.id, written.offGrid, pitch => noteName(pitch, spelling));
    const voices = written.lines.map(line => line.split(' | '));
    for (let index = 0; index < count; index++) {
      const parts = voices.map(bars => bars[index]).filter(part => part && !/^r:\d+$/.test(part));
      if (parts.length) rows[index].tracks[track.id] = parts.join(' / ');
    }
  }
  return { bars: { from, to }, grid, rows };
}
