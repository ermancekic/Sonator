// Browser-safe. The whole song bar by bar as text: planned and heard chords, sections, and every track's notes as they
// sound (chords followed, clips transposed) in the notation agents write. For reading, not for writing back: patterns
// are edited with read_notes and write_notes.
import { formatDrums, formatLines } from './notation.js';
import { chordTimeline, flattenTrack, ticksPerBar } from './timeline.js';
import { usesFlats } from './theory.js';
import type { MusicDocument } from './types.js';

export const MAX_SCORE_BARS = 32;

export interface ScoreRow {
  bar: number;
  section?: string;
  chord: { planned?: string; heard?: string };
  /** Pitched tracks: one line per voice joined by " / "; drum tracks: the lanes that play, as cells. */
  tracks: Record<string, string | Record<string, string>>;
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
  const flats = usesFlats(doc.key.tonic, doc.key.scale);
  const spans = chordTimeline(doc);
  const rows: ScoreRow[] = Array.from({ length: count }, (_, index) => {
    const bar = from + index;
    const inBar = spans.filter(span => span.start < bar * barTicks && span.end > (bar - 1) * barTicks);
    const planned = inBar.map(span => (span.start < (bar - 1) * barTicks ? `(${span.symbol})` : span.symbol)).join(' ');
    const section = doc.plan?.sections.find(entry => bar >= entry.from && bar <= entry.to)?.name;
    return { bar, ...(section ? { section } : {}), chord: { ...(planned ? { planned } : {}), ...(heard[bar - 1] ? { heard: heard[bar - 1] } : {}) }, tracks: {} };
  });
  const grid: Record<string, number> = {};
  for (const track of doc.tracks) {
    if (track.muted) continue;
    const notes = flattenTrack(doc, track, spans)
      .filter(note => note.start >= offset && note.start < to * barTicks)
      .map(({ bar: _bar, patternId: _pattern, ...note }) => ({ ...note, start: note.start - offset }));
    if (!notes.length) continue;
    if (track.kind === 'drums') {
      const written = formatDrums(notes, new Map(track.kit.lanes.map(lane => [lane.midi, lane.id])), { bars: count, timeSignature: doc.timeSignature });
      grid[track.id] = written.grid;
      for (const [lane, cells] of Object.entries(written.lanes)) {
        cells.split('|').forEach((segment, index) => {
          if (!/[xXofr]/.test(segment)) return;
          const row = rows[index].tracks[track.id];
          rows[index].tracks[track.id] = { ...(typeof row === 'object' ? row : {}), [lane]: segment };
        });
      }
      continue;
    }
    const written = formatLines(notes, { bars: count, timeSignature: doc.timeSignature, flats });
    grid[track.id] = written.grid;
    const voices = written.lines.map(line => line.split(' | '));
    for (let index = 0; index < count; index++) {
      const parts = voices.map(bars => bars[index]).filter(part => part && !/^r:\d+$/.test(part));
      if (parts.length) rows[index].tracks[track.id] = parts.join(' / ');
    }
  }
  return { bars: { from, to }, grid, rows };
}
