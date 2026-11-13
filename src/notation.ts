// Browser-safe compact text notations for agents: melodic lines, drum lanes and track sequences. The same formats
// are written by operations and returned by read_notes, so what an agent reads can be edited and written back.
//
// Melodic line   C4:4 E4:4 [G4 B4]:8 | r:8 A4:4@90 _:4      event = (note | [chord] | r | _) ":" steps ["@" velocity]
// Drum lane      x---x---x-o-X---|x---x---x---x-x-            x hit, X accent, o ghost, - or . rest
// Sequence       A A B _ | . . C C                            pattern id, _ continues a longer pattern, . or - is empty
import { PPQ, type Clip, type Note } from './types.js';
import { noteName, parseNote } from './theory.js';

export const GRIDS = [1, 2, 3, 4, 6, 8, 12, 24];
export const DEFAULT_GRID = 4;
export const DEFAULT_VELOCITY = 100;
export const DRUM_VELOCITY = { x: 100, X: 127, o: 55 } as const;

const fail = (code: string, message: string): never => { throw new Error(`${code}: ${message}`); };

/** Ticks per step and steps per bar for a grid; throws when the grid cannot divide the bar evenly. */
export function gridOf(grid: number, timeSignature: [number, number]): { ticksPerStep: number; stepsPerBar: number } {
  if (!GRIDS.includes(grid)) fail('NOTATION_GRID', `grid must be one of ${GRIDS.join(', ')} (steps per quarter note; 4 = sixteenths, 3/6/12 for triplets).`);
  const stepsPerBar = grid * 4 * timeSignature[0] / timeSignature[1];
  if (!Number.isInteger(stepsPerBar)) fail('NOTATION_GRID', `grid ${grid} does not divide a ${timeSignature[0]}/${timeSignature[1]} bar into whole steps. Use a larger grid.`);
  return { ticksPerStep: PPQ / grid, stepsPerBar };
}

interface LineEvent { pitches: number[]; steps: number; velocity: number; kind: 'notes' | 'rest' | 'hold' }

function parseEvent(token: string, where: string, velocity: number): LineEvent {
  const match = /^(\[[^\]]*\]|[^:@\s]+):(\d+)(?:@(\d+))?$/.exec(token);
  if (!match) return fail('NOTATION_SYNTAX', `${where}: "${token}" is not an event. Write pitch:steps, for example C4:4, [C4 E4 G4]:8, r:4 or _:4, with an optional @velocity.`);
  const [, head, stepText, velocityText] = match;
  const steps = Number(stepText);
  if (steps < 1) fail('NOTATION_SYNTAX', `${where}: "${token}" needs at least 1 step.`);
  if (head === 'r' || head === '_') {
    if (velocityText !== undefined) fail('NOTATION_SYNTAX', `${where}: "${token}": a rest or hold has no velocity.`);
    return { pitches: [], steps, velocity, kind: head === 'r' ? 'rest' : 'hold' };
  }
  const eventVelocity = velocityText === undefined ? velocity : Number(velocityText);
  if (eventVelocity < 1 || eventVelocity > 127) fail('NOTATION_SYNTAX', `${where}: "${token}": velocity must be between 1 and 127.`);
  const names = head.startsWith('[') ? head.slice(1, -1).trim().split(/\s+/).filter(Boolean) : [head];
  if (head.startsWith('[') && (names.length < 2 || names.length > 8)) fail('NOTATION_SYNTAX', `${where}: "${token}": a chord has 2 to 8 notes in brackets.`);
  const pitches = names.map(name => {
    const midi = parseNote(name);
    if (midi === null) fail('NOTATION_SYNTAX', `${where}: "${name}" is not a note. Use a letter A-G, an optional # or b, and an octave, for example C4 (middle C), F#3 or Bb5.`);
    return midi!;
  });
  if (new Set(pitches).size !== pitches.length) fail('NOTATION_SYNTAX', `${where}: "${token}" repeats a pitch.`);
  return { pitches, steps, velocity: eventVelocity, kind: 'notes' };
}

/** Splits a line into bars of tokens; brackets keep the spaces inside chords together. */
function splitBars(line: string): string[][] {
  const bars: string[][] = [[]];
  let token = '', depth = 0;
  const flush = () => { if (token) { bars[bars.length - 1].push(token); token = ''; } };
  for (const char of line) {
    if (char === '[') depth++;
    if (char === ']') depth = Math.max(0, depth - 1);
    if (depth === 0 && /\s/.test(char)) flush();
    else if (depth === 0 && char === '|') { flush(); bars.push([]); }
    else token += char;
  }
  flush();
  // A closing bar line is allowed.
  if (bars.length > 1 && bars[bars.length - 1].length === 0) bars.pop();
  return bars;
}

export interface ParsedLines { notes: Note[]; bars: number }

/**
 * Parses melodic lines. Every line is one voice that starts at tick 0; all lines must have the same number of bars
 * and every bar must add up to exactly stepsPerBar. Returned notes are in ticks from the start of the lines.
 */
export function parseLines(lines: string[], options: { grid?: number; timeSignature: [number, number]; velocity?: number }): ParsedLines {
  const { ticksPerStep, stepsPerBar } = gridOf(options.grid ?? DEFAULT_GRID, options.timeSignature);
  const byKey = new Map<string, Note>();
  let bars = 0;
  lines.forEach((line, lineIndex) => {
    const parsed = splitBars(line);
    if (lineIndex === 0) bars = parsed.length;
    else if (parsed.length !== bars) fail('NOTATION_BARS', `line ${lineIndex + 1} has ${parsed.length} bars, line 1 has ${bars}. Every line of one write must cover the same bars; fill silent bars with r:${stepsPerBar}.`);
    let step = 0;
    let open: Note[] = [];
    parsed.forEach((tokens, barIndex) => {
      const where = `line ${lineIndex + 1}, bar ${barIndex + 1}`;
      let used = 0;
      for (const token of tokens) {
        const event = parseEvent(token, where, options.velocity ?? DEFAULT_VELOCITY);
        if (event.kind === 'hold') {
          if (!open.length) fail('NOTATION_SYNTAX', `${where}: "_" has nothing to hold. It extends the note or chord right before it, not a rest.`);
          for (const note of open) note.length += event.steps * ticksPerStep;
        } else if (event.kind === 'rest') open = [];
        else {
          open = event.pitches.map(pitch => ({ start: step * ticksPerStep, length: event.steps * ticksPerStep, pitch, velocity: event.velocity }));
          for (const note of open) {
            const key = `${note.start}:${note.pitch}`;
            const existing = byKey.get(key);
            // Two voices on the same pitch at the same time are one note; keep the one being written so holds extend it.
            if (existing) { note.length = Math.max(note.length, existing.length); note.velocity = Math.max(note.velocity, existing.velocity); }
            byKey.set(key, note);
          }
        }
        step += event.steps; used += event.steps;
      }
      if (used !== stepsPerBar) fail('NOTATION_BAR_LENGTH', `${where} has ${used} steps, expected ${stepsPerBar} ("${tokens.join(' ')}").`);
    });
  });
  return { notes: [...byKey.values()].sort((a, b) => a.start - b.start || a.pitch - b.pitch), bars };
}

export interface FormattedLines { grid: number; lines: string[]; offGrid: Note[] }

/**
 * Writes notes as melodic lines: equal start and length form a chord, overlapping notes go to another line, and the
 * coarsest grid that fits is chosen. Notes that fit no grid are returned separately instead of being moved.
 */
export function formatLines(notes: Note[], options: { bars: number; timeSignature: [number, number]; flats?: boolean }): FormattedLines {
  const fits = (grid: number) => {
    const stepsPerBar = grid * 4 * options.timeSignature[0] / options.timeSignature[1];
    return Number.isInteger(stepsPerBar);
  };
  const onGrid = (note: Note, ticks: number) => note.start % ticks === 0 && note.length % ticks === 0;
  const finest = PPQ / 24;
  const offGrid = notes.filter(note => !onGrid(note, finest));
  const usable = notes.filter(note => onGrid(note, finest));
  const grid = [4, 3, 6, 8, 12, 24].find(candidate => fits(candidate) && usable.every(note => onGrid(note, PPQ / candidate))) ?? 24;
  const { ticksPerStep, stepsPerBar } = gridOf(grid, options.timeSignature);
  const totalSteps = options.bars * stepsPerBar;

  // Chords: notes that start and end together.
  const groups = new Map<string, { start: number; length: number; velocity: number; pitches: number[] }>();
  for (const note of [...usable].sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
    const start = note.start / ticksPerStep;
    if (start >= totalSteps) continue;
    const length = Math.min(note.length / ticksPerStep, totalSteps - start);
    const key = `${start}:${length}:${note.velocity}`;
    const group = groups.get(key);
    if (group) group.pitches.push(note.pitch); else groups.set(key, { start, length, velocity: note.velocity, pitches: [note.pitch] });
  }
  const events = [...groups.values()].sort((a, b) => a.start - b.start || b.pitches[0] - a.pitches[0]);
  // Voices: the first line that is free takes the event.
  const voices: (typeof events)[] = [];
  for (const event of events) {
    const voice = voices.find(entries => { const last = entries[entries.length - 1]; return last.start + last.length <= event.start; });
    if (voice) voice.push(event); else voices.push([event]);
  }
  const name = (pitch: number) => noteName(pitch, options.flats);
  const lines = voices.map(voice => {
    const bars: string[][] = Array.from({ length: options.bars }, () => []);
    let cursor = 0;
    // Writes a span bar by bar: `first` on its first piece, `rest` for every continuation.
    const emit = (from: number, steps: number, first: string, rest: string) => {
      let position = from, remaining = steps, head = true;
      while (remaining > 0) {
        const bar = Math.floor(position / stepsPerBar);
        const piece = Math.min(remaining, (bar + 1) * stepsPerBar - position);
        bars[bar].push(`${head ? first : rest}:${piece}`);
        position += piece; remaining -= piece; head = false;
      }
    };
    for (const event of voice) {
      if (event.start > cursor) emit(cursor, event.start - cursor, 'r', 'r');
      const head = event.pitches.length > 1 ? `[${event.pitches.map(name).join(' ')}]` : name(event.pitches[0]);
      // The velocity belongs to the first piece only; holds carry none.
      let position = event.start, remaining = event.length, first = true;
      while (remaining > 0) {
        const bar = Math.floor(position / stepsPerBar);
        const piece = Math.min(remaining, (bar + 1) * stepsPerBar - position);
        bars[bar].push(first ? `${head}:${piece}${event.velocity !== DEFAULT_VELOCITY ? `@${event.velocity}` : ''}` : `_:${piece}`);
        position += piece; remaining -= piece; first = false;
      }
      cursor = event.start + event.length;
    }
    if (cursor < totalSteps) emit(cursor, totalSteps - cursor, 'r', 'r');
    return bars.map(bar => bar.join(' ')).join(' | ');
  });
  return { grid, lines, offGrid };
}

export interface DrumHit { lane: string; step: number; velocity: number }

/** Parses drum lanes: one character per step. Every bar has exactly stepsPerBar cells and all lanes cover the same bars. */
export function parseDrums(lanes: Record<string, string>, options: { grid?: number; timeSignature: [number, number] }): { hits: DrumHit[]; bars: number; ticksPerStep: number } {
  const { ticksPerStep, stepsPerBar } = gridOf(options.grid ?? DEFAULT_GRID, options.timeSignature);
  const hits: DrumHit[] = [];
  let bars = -1;
  for (const [lane, text] of Object.entries(lanes)) {
    const compact = text.replace(/\s+/g, '');
    const segments = compact.includes('|') ? compact.replace(/\|$/, '').split('|') : compact.match(new RegExp(`.{1,${stepsPerBar}}`, 'g')) ?? [];
    if (!segments.length) fail('NOTATION_SYNTAX', `lane ${lane} is empty.`);
    if (bars < 0) bars = segments.length;
    else if (segments.length !== bars) fail('NOTATION_BARS', `lane ${lane} has ${segments.length} bars, the first lane has ${bars}. Every lane of one write must cover the same bars.`);
    segments.forEach((segment, barIndex) => {
      if (segment.length !== stepsPerBar) fail('NOTATION_BAR_LENGTH', `lane ${lane}, bar ${barIndex + 1} has ${segment.length} steps, expected ${stepsPerBar} ("${segment}").`);
      [...segment].forEach((char, index) => {
        if (char === '-' || char === '.') return;
        if (char !== 'x' && char !== 'X' && char !== 'o') fail('NOTATION_SYNTAX', `lane ${lane}, bar ${barIndex + 1}: "${char}" is not a step. Use x (hit), X (accent), o (ghost) and - (rest).`);
        hits.push({ lane, step: barIndex * stepsPerBar + index, velocity: DRUM_VELOCITY[char as keyof typeof DRUM_VELOCITY] });
      });
    });
  }
  return { hits, bars: Math.max(0, bars), ticksPerStep };
}

/** Writes drum hits as lanes on the coarsest grid that fits; every lane of the kit appears, silent ones as rests. */
export function formatDrums(notes: Note[], laneOf: Map<number, string>, options: { bars: number; timeSignature: [number, number] }): { grid: number; lanes: Record<string, string>; offGrid: Note[] } {
  const finest = PPQ / 24;
  const offGrid = notes.filter(note => note.start % finest !== 0 || !laneOf.has(note.pitch));
  const usable = notes.filter(note => note.start % finest === 0 && laneOf.has(note.pitch));
  const fits = (grid: number) => Number.isInteger(grid * 4 * options.timeSignature[0] / options.timeSignature[1]);
  const grid = [4, 3, 6, 8, 12, 24].find(candidate => fits(candidate) && usable.every(note => note.start % (PPQ / candidate) === 0)) ?? 24;
  const { ticksPerStep, stepsPerBar } = gridOf(grid, options.timeSignature);
  const total = options.bars * stepsPerBar;
  const lanes: Record<string, string> = {};
  for (const lane of new Set(laneOf.values())) {
    const cells = Array<string>(total).fill('-');
    for (const note of usable) {
      const step = note.start / ticksPerStep;
      if (laneOf.get(note.pitch) === lane && step < total) cells[step] = note.velocity >= 115 ? 'X' : note.velocity <= 70 ? 'o' : 'x';
    }
    lanes[lane] = Array.from({ length: options.bars }, (_, bar) => cells.slice(bar * stepsPerBar, (bar + 1) * stepsPerBar).join('')).join('|');
  }
  return { grid, lanes, offGrid };
}

/** Parses a sequence into clips. Bars are 1-based and start at `from`. patternBars gives the length of every pattern. */
export function parseSequence(text: string, patternBars: Map<string, number>, from = 1): { clips: Clip[]; bars: number } {
  const tokens = text.replace(/\|/g, ' ').trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) fail('NOTATION_SYNTAX', 'The sequence is empty. Write one token per bar: a pattern id, _ to continue a longer pattern, or . for an empty bar.');
  const clips: Clip[] = [];
  let pending = 0, current = '';
  tokens.forEach((token, index) => {
    const bar = from + index;
    if (token === '_') {
      if (pending <= 0) fail('NOTATION_SEQUENCE', `bar ${bar}: "_" continues a pattern that is longer than one bar, but nothing is running here.`);
      pending--; return;
    }
    if (pending > 0) fail('NOTATION_SEQUENCE', `bar ${bar}: pattern ${current} is ${patternBars.get(current)} bars long and needs ${pending} more "_" before "${token}".`);
    if (token === '.' || token === '-') return;
    const length = patternBars.get(token);
    if (length === undefined) fail('NOTATION_SEQUENCE', `bar ${bar}: there is no pattern "${token}" on this track. Patterns: ${[...patternBars.keys()].join(', ') || 'none'}.`);
    clips.push({ bar, patternId: token });
    current = token; pending = length! - 1;
  });
  if (pending > 0) fail('NOTATION_SEQUENCE', `pattern ${current} is ${patternBars.get(current)} bars long and runs past the end of the sequence. Add ${pending} more "_".`);
  return { clips, bars: tokens.length };
}

/** Writes the clips of a track as a sequence over `bars` bars, grouped in fours for reading. */
export function formatSequence(clips: Clip[], patternBars: Map<string, number>, bars: number): string {
  const tokens = Array<string>(bars).fill('.');
  for (const clip of clips) {
    const length = patternBars.get(clip.patternId) ?? 1;
    for (let offset = 0; offset < length && clip.bar - 1 + offset < bars; offset++) tokens[clip.bar - 1 + offset] = offset === 0 ? clip.patternId : '_';
  }
  const groups: string[] = [];
  for (let i = 0; i < tokens.length; i += 4) groups.push(tokens.slice(i, i + 4).join(' '));
  return groups.join(' | ');
}
