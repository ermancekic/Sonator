// Browser-safe compact text notations for agents: melodic lines, drum lanes, track sequences and chord progressions.
// The same formats are written by operations and returned by read_notes, so what an agent reads can be edited and
// written back. Macros (repeats, tuplets, Euclidean rhythms, alternation, chance) are expanded before the bar check,
// so every bar still has to add up exactly.
//
// Melodic line   C4:4 E4:4 [G4 B4]:8 | r:8 A4:4@90 _:4      event = [~](note | [chord] | {symbol} | <a b> | r | _) ":" steps modifiers
//                (A4:2 C5:2)!2   (C5 D5 E5):4   C4:2!4       repeat group, tuplet over 4 steps, repeated event
//                modifiers: @velocity  ' staccato  v[depth] vibrato  ^[+-]n bend  *n retrigger  ?p chance  !n repeat
// Drum lane      x---x---x-o-X---|x(3,8)x(3,8)              x hit, X accent, o ghost, f flam, r roll, - or . rest
// Sequence       A A B _ | . . C C+5                         pattern id, +n/-n transposes, _ continues, . is empty
// Progression    Am | F | C G | E7 _ _ .                     chords on even splits or whole beats, _ holds, . no chord
import { PPQ, type ChordSlot, type Clip, type Note } from './types.js';
import { noteName, parseNote, type Spelling } from './theory.js';
import { createRng, mixSeed } from './dsp/math.js';

export const GRIDS = [1, 2, 3, 4, 6, 8, 12, 24];
export const DEFAULT_GRID = 4;
export const DEFAULT_VELOCITY = 100;
export const DRUM_VELOCITY = { x: 100, X: 127, o: 55, f: 100, r: 100 } as const;
/** Share of its length a staccato note sounds. */
export const STACCATO = 0.5;
/** Vibrato depth in semitones of a bare "v". */
export const DEFAULT_VIBRATO = 0.3;
/** How long before the hit a flam's grace note sounds (drum lane f), in seconds; the render and the MIDI export share it. */
export const FLAM_SECONDS = 0.025;

const fail = (code: string, message: string): never => { throw new Error(`${code}: ${message}`); };

/** Ticks per step and steps per bar for a grid; throws when the grid cannot divide the bar evenly. */
export function gridOf(grid: number, timeSignature: [number, number]): { ticksPerStep: number; stepsPerBar: number } {
  if (!GRIDS.includes(grid)) fail('NOTATION_GRID', `grid must be one of ${GRIDS.join(', ')} (steps per quarter note; 4 = sixteenths, 3/6/12 for triplets).`);
  const stepsPerBar = grid * 4 * timeSignature[0] / timeSignature[1];
  if (!Number.isInteger(stepsPerBar)) fail('NOTATION_GRID', `grid ${grid} does not divide a ${timeSignature[0]}/${timeSignature[1]} bar into whole steps. Use a larger grid.`);
  return { ticksPerStep: PPQ / grid, stepsPerBar };
}

const OPENERS = '([{<', CLOSERS = ')]}>';
/** Splits text at top-level characters for which `split` is true; brackets, braces, parentheses and angles nest. */
function splitTop(text: string, split: (char: string) => boolean, keepEmpty = false): string[] {
  const parts: string[] = [];
  let current = '', depth = 0;
  for (const char of text) {
    if (OPENERS.includes(char)) depth++;
    else if (CLOSERS.includes(char)) depth = Math.max(0, depth - 1);
    if (depth === 0 && split(char)) { if (current || keepEmpty) parts.push(current); current = ''; }
    else current += char;
  }
  if (current || keepEmpty) parts.push(current);
  return parts;
}
const isSpace = (char: string) => /\s/.test(char);

/** Splits a line into bars of tokens; a closing bar line is allowed. */
function splitBars(line: string): string[][] {
  const bars = splitTop(line, char => char === '|', true).map(bar => splitTop(bar, isSpace).filter(Boolean));
  if (bars.length > 1 && bars[bars.length - 1].length === 0) bars.pop();
  return bars;
}

// ---------------------------------------------------------------------------------------------------------------------
// Melodic lines
// ---------------------------------------------------------------------------------------------------------------------

export interface LineOptions {
  grid?: number;
  timeSignature: [number, number];
  velocity?: number;
  /** Seed for events with a chance (?p), so the same write always gives the same notes. */
  seed?: number;
  /** Turns a number token into a MIDI note (write_notes relativeTo); without it numbers are no notes. */
  degree?: (degree: number, accidental: number) => number;
  /** Voices a chord symbol written in braces; previous is the voicing before it in the same line. null: not a chord. */
  chord?: (symbol: string, previous: number[] | null) => number[] | null;
}

interface Articulation { glide?: boolean; vib?: number; bend?: number; ret?: number }
interface LineEvent extends Articulation { kind: 'notes' | 'rest' | 'hold'; head: string; ticks: number; velocity: number; staccato: boolean; chance: number; token: string }

const HEAD = /^(~?)(\[[^\]]*\]|\{[^}]*\}|<[^>]*>|[^:@\s'^*?!]+)/;
const MODIFIER = /^(?:@(\d+)|(')|v(\d*\.?\d+)?|\^([+-]?\d*\.?\d+)|\*(\d+)|\?(\d*\.?\d+)?|!(\d+))/;

interface ParsedModifiers extends Articulation { velocity?: number; staccato: boolean; chance: number; repeat: number }
function parseModifiers(text: string, where: string, token: string): ParsedModifiers {
  const result: ParsedModifiers = { staccato: false, chance: 0, repeat: 1 };
  let rest = text;
  while (rest) {
    const match = MODIFIER.exec(rest);
    if (!match) return fail('NOTATION_SYNTAX', `${where}: "${token}" has an unknown ending "${rest}". After pitch:steps come only @velocity, ' (staccato), v (vibrato), ^n (bend), *n (retrigger), ?p (chance) and !n (repeat).`);
    const [all, velocity, staccato, vibrato, bend, ret, chance, repeat] = match;
    if (velocity !== undefined) result.velocity = Number(velocity);
    else if (staccato) result.staccato = true;
    else if (all.startsWith('v')) result.vib = vibrato === undefined ? DEFAULT_VIBRATO : Number(vibrato);
    else if (bend !== undefined) result.bend = Number(bend);
    else if (ret !== undefined) result.ret = Number(ret);
    else if (all.startsWith('?')) result.chance = chance === undefined ? 0.5 : Number(chance);
    else if (repeat !== undefined) result.repeat = Number(repeat);
    rest = rest.slice(all.length);
  }
  if (result.vib !== undefined && (result.vib <= 0 || result.vib > 2)) fail('NOTATION_SYNTAX', `${where}: "${token}": vibrato depth must be above 0 and at most 2 semitones.`);
  if (result.bend !== undefined && (Math.abs(result.bend) > 24 || result.bend === 0)) fail('NOTATION_SYNTAX', `${where}: "${token}": a bend moves between -24 and 24 semitones and not by 0.`);
  if (result.ret !== undefined && (!Number.isInteger(result.ret) || result.ret < 2 || result.ret > 16)) fail('NOTATION_SYNTAX', `${where}: "${token}": *n retriggers a note 2 to 16 times.`);
  if (result.chance < 0 || result.chance > 1) fail('NOTATION_SYNTAX', `${where}: "${token}": a chance ?p lies between 0 and 1.`);
  if (!Number.isInteger(result.repeat) || result.repeat < 1 || result.repeat > 64) fail('NOTATION_SYNTAX', `${where}: "${token}": !n repeats 1 to 64 times.`);
  return result;
}

/** Picks the element of an alternation <a b c> for a repetition. */
const alternate = (head: string, index: number) => {
  if (!head.startsWith('<')) return head;
  const options = splitTop(head.slice(1, -1), isSpace).filter(Boolean);
  return options.length ? options[index % options.length] : head;
};

/**
 * Expands the tokens of one bar into events: repeat groups (...)!n, tuplets (...):n, repeated events !n and
 * alternations, with ticks per event. index is the repetition of the enclosing group, for alternations.
 */
function expandTokens(tokens: string[], context: { where: string; ticksPerStep: number; velocity: number }, index = 0): LineEvent[] {
  const events: LineEvent[] = [];
  for (const token of tokens) {
    if (token.startsWith('(')) {
      const close = (() => { let depth = 0; for (let i = 0; i < token.length; i++) { if (OPENERS.includes(token[i])) depth++; else if (CLOSERS.includes(token[i]) && --depth === 0) return i; } return -1; })();
      if (close < 0) fail('NOTATION_SYNTAX', `${context.where}: "${token}" opens a group with ( but never closes it.`);
      const inner = splitTop(token.slice(1, close), isSpace).filter(Boolean);
      const after = token.slice(close + 1);
      const repeat = /^!(\d+)$/.exec(after);
      const tuplet = /^:(\d+)((?:@\d+)?)$/.exec(after);
      if (!inner.length) fail('NOTATION_SYNTAX', `${context.where}: "${token}" is an empty group.`);
      if (repeat) {
        const times = Number(repeat[1]);
        if (times < 1 || times > 64) fail('NOTATION_SYNTAX', `${context.where}: "${token}": !n repeats a group 1 to 64 times.`);
        for (let i = 0; i < times; i++) events.push(...expandTokens(inner, context, i));
      } else if (tuplet) {
        // A tuplet shares its steps among its notes; each note may carry a weight :w (default 1).
        const total = Number(tuplet[1]) * context.ticksPerStep;
        const velocity = tuplet[2] ? Number(tuplet[2].slice(1)) : context.velocity;
        const parts = inner.map(item => {
          const head = HEAD.exec(item);
          if (!head) return fail('NOTATION_SYNTAX', `${context.where}: "${item}" in "${token}" is not a note, chord or rest.`);
          let rest = item.slice(head[0].length), weight = 1;
          const weightMatch = /^:(\d+)/.exec(rest);
          if (weightMatch) { weight = Number(weightMatch[1]); rest = rest.slice(weightMatch[0].length); }
          return { item, prefix: head[1], head: head[2], rest, weight };
        });
        const weights = parts.reduce((sum, part) => sum + part.weight, 0);
        for (const part of parts) {
          const ticks = total * part.weight / weights;
          if (!Number.isInteger(ticks) || ticks < 1) fail('NOTATION_TUPLET', `${context.where}: "${token}" cannot split ${tuplet[1]} steps into these ${parts.length} notes on whole ticks (a quarter note has 96). Triplets fit with grid 3, 6 or 12 or a length divisible by 3; quintuplets and septuplets cannot be written exactly, so write them as sixteenths or a triplet figure.`);
          const modifiers = parseModifiers(part.rest, context.where, part.item);
          if (modifiers.repeat !== 1) fail('NOTATION_SYNTAX', `${context.where}: "${part.item}": repeat a tuplet as a whole with (...)!n.`);
          events.push(makeEvent(part.prefix, alternate(part.head, index), ticks, modifiers, context, part.item));
        }
      } else fail('NOTATION_SYNTAX', `${context.where}: "${token}": a group in parentheses ends with !n (repeat it n times) or :n (a tuplet over n steps).`);
      continue;
    }
    const head = HEAD.exec(token);
    const steps = head ? /^:(\d+)/.exec(token.slice(head[0].length)) : null;
    if (!head || !steps) return fail('NOTATION_SYNTAX', `${context.where}: "${token}" is not an event. Write pitch:steps, for example C4:4, [C4 E4 G4]:8, r:4 or _:4, with an optional @velocity.`);
    const count = Number(steps[1]);
    if (count < 1) fail('NOTATION_SYNTAX', `${context.where}: "${token}" needs at least 1 step.`);
    const modifiers = parseModifiers(token.slice(head[0].length + steps[0].length), context.where, token);
    for (let i = 0; i < modifiers.repeat; i++) events.push(makeEvent(head[1], alternate(head[2], modifiers.repeat > 1 ? i : index), count * context.ticksPerStep, modifiers, context, token));
  }
  return events;
}

function makeEvent(prefix: string, head: string, ticks: number, modifiers: ParsedModifiers, context: { where: string; velocity: number }, token: string): LineEvent {
  const kind = head === 'r' ? 'rest' : head === '_' ? 'hold' : 'notes';
  if (kind !== 'notes' && (modifiers.velocity !== undefined || prefix || modifiers.vib !== undefined || modifiers.bend !== undefined || modifiers.ret !== undefined || modifiers.staccato)) {
    fail('NOTATION_SYNTAX', `${context.where}: "${token}": a rest or hold has no velocity.`);
  }
  const velocity = modifiers.velocity ?? context.velocity;
  if (velocity < 1 || velocity > 127) fail('NOTATION_SYNTAX', `${context.where}: "${token}": velocity must be between 1 and 127.`);
  return {
    kind, head, ticks, velocity, staccato: modifiers.staccato, chance: modifiers.chance, token,
    ...(prefix ? { glide: true } : {}), ...(modifiers.vib !== undefined ? { vib: modifiers.vib } : {}),
    ...(modifiers.bend !== undefined ? { bend: modifiers.bend } : {}), ...(modifiers.ret !== undefined ? { ret: modifiers.ret } : {}),
  };
}

const DEGREE = /^([b#]?)(-?\d{1,2})$/;
/** The MIDI notes of an event head: a note name, a degree, [a chord] or {a chord symbol}. */
function headPitches(head: string, where: string, token: string, options: LineOptions, previous: number[] | null): number[] {
  if (head.startsWith('{')) {
    const symbol = head.slice(1, -1).trim();
    const voiced = options.chord?.(symbol, previous) ?? null;
    if (!voiced) fail('NOTATION_CHORD', `${where}: "${symbol}" in "${token}" is not a chord symbol or Roman numeral of the key. Write for example {Am7}, {F#m7b5}, {C/E}, {V7} or {bVII}.`);
    return voiced!;
  }
  const names = head.startsWith('[') ? head.slice(1, -1).trim().split(/\s+/).filter(Boolean) : [head];
  if (head.startsWith('[') && (names.length < 2 || names.length > 8)) fail('NOTATION_SYNTAX', `${where}: "${token}": a chord has 2 to 8 notes in brackets.`);
  const pitches = names.map(name => {
    // With degrees on, a lowercase b before a number is a flat degree (b3), not the note B3.
    const degree = options.degree && !/^[A-G]/.test(name) ? DEGREE.exec(name) : null;
    const midi = degree ? null : parseNote(name);
    if (midi !== null) return midi;
    if (degree && options.degree) {
      const value = Number(degree[2]);
      const pitch = value === 0 ? NaN : options.degree(value, degree[1] === 'b' ? -1 : degree[1] === '#' ? 1 : 0);
      if (!Number.isInteger(pitch) || pitch < 0 || pitch > 127) fail('NOTATION_SYNTAX', `${where}: degree "${name}" lands outside the MIDI range or is 0. Degrees count from 1; change octave or the degree.`);
      return pitch;
    }
    return fail('NOTATION_SYNTAX', `${where}: "${name}" is not a note. Use a letter A-G, an optional # or b, and an octave, for example C4 (middle C), F#3 or Bb5${options.degree ? ', or a degree number such as 1, b3, 5 or 8' : ''}.`);
  });
  if (new Set(pitches).size !== pitches.length) fail('NOTATION_SYNTAX', `${where}: "${token}" repeats a pitch.`);
  return pitches;
}

export interface ParsedLines { notes: Note[]; bars: number }

/**
 * Parses melodic lines. Every line is one voice that starts at tick 0; all lines must have the same number of bars
 * and every bar must add up to exactly stepsPerBar. Returned notes are in ticks from the start of the lines.
 */
export function parseLines(lines: string[], options: LineOptions): ParsedLines {
  const { ticksPerStep, stepsPerBar } = gridOf(options.grid ?? DEFAULT_GRID, options.timeSignature);
  const barTicks = ticksPerStep * stepsPerBar;
  const byKey = new Map<string, Note>();
  let bars = 0;
  lines.forEach((line, lineIndex) => {
    const parsed = splitBars(line);
    if (lineIndex === 0) bars = parsed.length;
    else if (parsed.length !== bars) fail('NOTATION_BARS', `line ${lineIndex + 1} has ${parsed.length} bars, line 1 has ${bars}. Every line of one write must cover the same bars; fill silent bars with r:${stepsPerBar}.`);
    const random = createRng(mixSeed(options.seed ?? 1, lineIndex + 1));
    let tick = 0;
    let open: Note[] = [];
    let dropped = false;
    let voicing: number[] | null = null;
    parsed.forEach((tokens, barIndex) => {
      const where = `line ${lineIndex + 1}, bar ${barIndex + 1}`;
      const events = expandTokens(tokens, { where, ticksPerStep, velocity: options.velocity ?? DEFAULT_VELOCITY });
      let used = 0;
      for (const event of events) {
        // Only events with a chance draw from the seeded stream, so the same text always drops the same notes.
        const skip = event.chance > 0 && random() < event.chance;
        if (event.kind === 'hold') {
          if (dropped) { /* the note it would hold was dropped by chance */ }
          else if (!open.length) fail('NOTATION_SYNTAX', `${where}: "_" has nothing to hold. It extends the note or chord right before it, not a rest.`);
          else for (const note of open) note.length += event.ticks;
        } else if (event.kind === 'rest' || skip) { open = []; dropped = skip; }
        else {
          const pitches = headPitches(event.head, where, event.token, options, voicing);
          if (event.head.startsWith('{')) voicing = pitches;
          dropped = false;
          const length = event.staccato ? Math.max(1, Math.round(event.ticks * STACCATO)) : event.ticks;
          open = pitches.map(pitch => ({
            start: tick, length, pitch, velocity: event.velocity,
            ...(event.glide ? { glide: true } : {}), ...(event.vib !== undefined ? { vib: event.vib } : {}),
            ...(event.bend !== undefined ? { bend: event.bend } : {}), ...(event.ret !== undefined ? { ret: event.ret } : {}),
          }));
          // A staccato note cannot be held on.
          const held = event.staccato ? [] : open;
          for (const note of open) {
            const key = `${note.start}:${note.pitch}`;
            const existing = byKey.get(key);
            // Two voices on the same pitch at the same time are one note; keep the one being written so holds extend it.
            if (existing) { note.length = Math.max(note.length, existing.length); note.velocity = Math.max(note.velocity, existing.velocity); }
            byKey.set(key, note);
          }
          open = held;
        }
        tick += event.ticks; used += event.ticks;
      }
      if (used !== barTicks) {
        const steps = Math.round(used / ticksPerStep * 100) / 100;
        fail('NOTATION_BAR_LENGTH', `${where} has ${steps} steps, expected ${stepsPerBar} ("${tokens.join(' ')}").`);
      }
    });
  });
  return { notes: [...byKey.values()].sort((a, b) => a.start - b.start || a.pitch - b.pitch), bars };
}

export interface FormattedLines { grid: number; lines: string[]; offGrid: Note[] }

const articulationKey = (note: Note) => `${note.glide ? '~' : ''}|${note.vib ?? ''}|${note.bend ?? ''}|${note.ret ?? ''}`;
const modifierText = (note: Note) =>
  `${note.vib !== undefined ? `v${note.vib}` : ''}${note.bend !== undefined ? `^${note.bend > 0 ? '+' : ''}${note.bend}` : ''}${note.ret !== undefined ? `*${note.ret}` : ''}`;

/**
 * Writes notes as melodic lines: equal start, length, velocity and articulation form a chord, overlapping notes go to
 * another line, and the coarsest grid that fits is chosen. Notes that fit no grid are returned separately.
 */
export function formatLines(notes: Note[], options: { bars: number; timeSignature: [number, number]; spelling?: Spelling }): FormattedLines {
  const fits = (grid: number) => Number.isInteger(grid * 4 * options.timeSignature[0] / options.timeSignature[1]);
  const onGrid = (note: Note, ticks: number) => note.start % ticks === 0 && note.length % ticks === 0;
  const finest = PPQ / 24;
  const offGrid = notes.filter(note => !onGrid(note, finest));
  const usable = notes.filter(note => onGrid(note, finest));
  const grid = [4, 3, 6, 8, 12, 24].find(candidate => fits(candidate) && usable.every(note => onGrid(note, PPQ / candidate))) ?? 24;
  const { ticksPerStep, stepsPerBar } = gridOf(grid, options.timeSignature);
  const totalSteps = options.bars * stepsPerBar;

  // Chords: notes that start and end together with the same velocity and articulation.
  const groups = new Map<string, { start: number; length: number; velocity: number; pitches: number[]; sample: Note }>();
  for (const note of [...usable].sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
    const start = note.start / ticksPerStep;
    if (start >= totalSteps) continue;
    const length = Math.min(note.length / ticksPerStep, totalSteps - start);
    const key = `${start}:${length}:${note.velocity}:${articulationKey(note)}`;
    const group = groups.get(key);
    if (group) group.pitches.push(note.pitch); else groups.set(key, { start, length, velocity: note.velocity, pitches: [note.pitch], sample: note });
  }
  const events = [...groups.values()].sort((a, b) => a.start - b.start || b.pitches[0] - a.pitches[0]);
  // Voices: the first line that is free takes the event.
  const voices: (typeof events)[] = [];
  for (const event of events) {
    const voice = voices.find(entries => { const last = entries[entries.length - 1]; return last.start + last.length <= event.start; });
    if (voice) voice.push(event); else voices.push([event]);
  }
  const name = (pitch: number) => noteName(pitch, options.spelling);
  const lines = voices.map(voice => {
    const bars: string[][] = Array.from({ length: options.bars }, () => []);
    let cursor = 0;
    const rest = (from: number, steps: number) => {
      let position = from, remaining = steps;
      while (remaining > 0) {
        const bar = Math.floor(position / stepsPerBar);
        const piece = Math.min(remaining, (bar + 1) * stepsPerBar - position);
        bars[bar].push(`r:${piece}`);
        position += piece; remaining -= piece;
      }
    };
    for (const event of voice) {
      if (event.start > cursor) rest(cursor, event.start - cursor);
      const head = `${event.sample.glide ? '~' : ''}${event.pitches.length > 1 ? `[${event.pitches.map(name).join(' ')}]` : name(event.pitches[0])}`;
      // The velocity and articulation belong to the first piece only; holds carry none.
      let position = event.start, remaining = event.length, first = true;
      while (remaining > 0) {
        const bar = Math.floor(position / stepsPerBar);
        const piece = Math.min(remaining, (bar + 1) * stepsPerBar - position);
        bars[bar].push(first ? `${head}:${piece}${event.velocity !== DEFAULT_VELOCITY ? `@${event.velocity}` : ''}${modifierText(event.sample)}` : `_:${piece}`);
        position += piece; remaining -= piece; first = false;
      }
      cursor = event.start + event.length;
    }
    if (cursor < totalSteps) rest(cursor, totalSteps - cursor);
    return bars.map(bar => bar.join(' ')).join(' | ');
  });
  return { grid, lines, offGrid };
}

// ---------------------------------------------------------------------------------------------------------------------
// Drum lanes
// ---------------------------------------------------------------------------------------------------------------------

export interface DrumHit { lane: string; step: number; velocity: number; flam?: boolean; ret?: number }

/** Euclidean rhythm: k hits spread as evenly as possible over n steps (Bjorklund), rotated left by rotation. */
export function euclid(k: number, n: number, rotation = 0): boolean[] {
  let pattern: boolean[];
  if (k <= 0) pattern = Array<boolean>(n).fill(false);
  else if (k >= n) pattern = Array<boolean>(n).fill(true);
  else {
    let a: boolean[][] = Array.from({ length: k }, () => [true]);
    let b: boolean[][] = Array.from({ length: n - k }, () => [false]);
    while (b.length > 1) {
      const count = Math.min(a.length, b.length);
      const next = Array.from({ length: count }, (_, i) => [...a[i], ...b[i]]);
      const restA = a.slice(count), restB = b.slice(count);
      a = next; b = restA.length ? restA : restB;
    }
    pattern = [...a.flat(), ...b.flat()];
  }
  const shift = ((rotation % n) + n) % n;
  return [...pattern.slice(shift), ...pattern.slice(0, shift)];
}

const HIT_CHARS = 'xXofr';
/** Expands one lane's text into cells ("x", "-", ...) and bar marks ("|"): groups [..]!n, Euclidean x(k,n,r) and chances x?p. */
function expandLane(text: string, lane: string, random: () => number): string[] {
  const cells: string[] = [];
  let i = 0;
  const unknown = (char: string) => fail('NOTATION_SYNTAX', `lane ${lane}, bar ${cells.filter(cell => cell === '|').length + 1}: "${char}" is not a step. Use x (hit), X (accent), o (ghost), f (flam), r (roll) and - (rest).`);
  while (i < text.length) {
    const char = text[i];
    if (char === '[') {
      let depth = 0, close = -1;
      for (let j = i; j < text.length; j++) { if (text[j] === '[') depth++; else if (text[j] === ']' && --depth === 0) { close = j; break; } }
      if (close < 0) fail('NOTATION_SYNTAX', `lane ${lane}: a group opened with [ is never closed.`);
      const repeat = /^!(\d+)/.exec(text.slice(close + 1));
      if (!repeat) fail('NOTATION_SYNTAX', `lane ${lane}: a group [..] needs !n after it, the number of times it repeats.`);
      const times = Number(repeat![1]);
      if (times < 1 || times > 64) fail('NOTATION_SYNTAX', `lane ${lane}: !n repeats a group 1 to 64 times.`);
      const inner = text.slice(i + 1, close);
      for (let t = 0; t < times; t++) cells.push(...expandLane(inner, lane, random));
      i = close + 1 + repeat![0].length;
      continue;
    }
    if (char === '|') { cells.push('|'); i++; continue; }
    if (char === '-' || char === '.') { cells.push('-'); i++; continue; }
    if (!HIT_CHARS.includes(char)) unknown(char);
    i++;
    const pattern = /^\((\d+),(\d+)(?:,(-?\d+))?\)/.exec(text.slice(i));
    let hits = [true];
    if (pattern) {
      const k = Number(pattern[1]), n = Number(pattern[2]);
      if (n < 1 || n > 64 || k > n) fail('NOTATION_SYNTAX', `lane ${lane}: ${char}(${k},${n}) needs 1 to 64 steps and at most as many hits as steps.`);
      hits = euclid(k, n, Number(pattern[3] ?? 0));
      i += pattern[0].length;
    }
    const chance = /^\?(\d*\.?\d+)?/.exec(text.slice(i));
    let probability = 0;
    if (chance) {
      probability = chance[1] === undefined ? 0.5 : Number(chance[1]);
      if (probability > 1) fail('NOTATION_SYNTAX', `lane ${lane}: a chance ?p lies between 0 and 1.`);
      i += chance[0].length;
    }
    for (const hit of hits) cells.push(hit && !(probability > 0 && random() < probability) ? char : '-');
  }
  return cells;
}

/** Parses drum lanes: one character per step after macros are expanded. Every bar has exactly stepsPerBar cells and all lanes cover the same bars. */
export function parseDrums(lanes: Record<string, string>, options: { grid?: number; timeSignature: [number, number]; seed?: number }): { hits: DrumHit[]; bars: number; ticksPerStep: number } {
  const { ticksPerStep, stepsPerBar } = gridOf(options.grid ?? DEFAULT_GRID, options.timeSignature);
  const hits: DrumHit[] = [];
  let bars = -1;
  Object.entries(lanes).forEach(([lane, text], laneIndex) => {
    const compact = text.replace(/\s+/g, '');
    const cells = expandLane(compact, lane, createRng(mixSeed(options.seed ?? 1, laneIndex + 1, 0xd5)));
    let segments: string[];
    if (cells.includes('|')) {
      segments = cells.join('').replace(/\|$/, '').split('|');
    } else {
      const flat = cells.join('');
      segments = flat.match(new RegExp(`.{1,${stepsPerBar}}`, 'g')) ?? [];
    }
    if (!segments.length || segments.every(segment => !segment.length)) fail('NOTATION_SYNTAX', `lane ${lane} is empty.`);
    if (bars < 0) bars = segments.length;
    else if (segments.length !== bars) fail('NOTATION_BARS', `lane ${lane} has ${segments.length} bars, the first lane has ${bars}. Every lane of one write must cover the same bars.`);
    segments.forEach((segment, barIndex) => {
      if (segment.length !== stepsPerBar) fail('NOTATION_BAR_LENGTH', `lane ${lane}, bar ${barIndex + 1} has ${segment.length} steps, expected ${stepsPerBar} ("${segment}").`);
      [...segment].forEach((char, index) => {
        if (char === '-') return;
        const hit: DrumHit = { lane, step: barIndex * stepsPerBar + index, velocity: DRUM_VELOCITY[char as keyof typeof DRUM_VELOCITY] };
        if (char === 'f') hit.flam = true;
        if (char === 'r') hit.ret = 2;
        hits.push(hit);
      });
    });
  });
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
      if (laneOf.get(note.pitch) !== lane || step >= total) continue;
      cells[step] = note.flam ? 'f' : note.ret ? 'r' : note.velocity >= 115 ? 'X' : note.velocity <= 70 ? 'o' : 'x';
    }
    lanes[lane] = Array.from({ length: options.bars }, (_, bar) => cells.slice(bar * stepsPerBar, (bar + 1) * stepsPerBar).join('')).join('|');
  }
  return { grid, lanes, offGrid };
}

// ---------------------------------------------------------------------------------------------------------------------
// Sequences
// ---------------------------------------------------------------------------------------------------------------------

/** A sequence token with an optional transposition: A, A+5, A-2, A(+5). An existing pattern of that exact name wins. */
function sequenceToken(token: string, patternBars: Map<string, number>): { id: string; transpose: number } | null {
  if (patternBars.has(token)) return { id: token, transpose: 0 };
  const match = /^(.+?)(?:([+-]\d{1,2})|\(([+-]?\d{1,2})\))$/.exec(token);
  if (match && patternBars.has(match[1])) return { id: match[1], transpose: Number(match[2] ?? match[3]) };
  return null;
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
    const parsed = sequenceToken(token, patternBars);
    if (!parsed) fail('NOTATION_SEQUENCE', `bar ${bar}: there is no pattern "${token}" on this track. Patterns: ${[...patternBars.keys()].join(', ') || 'none'}.`);
    if (Math.abs(parsed!.transpose) > 24) fail('NOTATION_SEQUENCE', `bar ${bar}: "${token}" transposes by more than 24 semitones.`);
    clips.push(parsed!.transpose ? { bar, patternId: parsed!.id, transpose: parsed!.transpose } : { bar, patternId: parsed!.id });
    current = parsed!.id; pending = patternBars.get(parsed!.id)! - 1;
  });
  if (pending > 0) fail('NOTATION_SEQUENCE', `pattern ${current} is ${patternBars.get(current)} bars long and runs past the end of the sequence. Add ${pending} more "_".`);
  return { clips, bars: tokens.length };
}

/** Writes the clips of a track as a sequence over `bars` bars, grouped in fours for reading. */
export function formatSequence(clips: Clip[], patternBars: Map<string, number>, bars: number): string {
  const tokens = Array<string>(bars).fill('.');
  for (const clip of clips) {
    const length = patternBars.get(clip.patternId) ?? 1;
    let head = clip.patternId;
    if (clip.transpose) {
      const plain = `${clip.patternId}${clip.transpose > 0 ? '+' : ''}${clip.transpose}`;
      // A pattern could be named like the short form; the bracketed form cannot be mistaken.
      head = patternBars.has(plain) ? `${clip.patternId}(${clip.transpose > 0 ? '+' : ''}${clip.transpose})` : plain;
    }
    for (let offset = 0; offset < length && clip.bar - 1 + offset < bars; offset++) tokens[clip.bar - 1 + offset] = offset === 0 ? head : '_';
  }
  const groups: string[] = [];
  for (let i = 0; i < tokens.length; i += 4) groups.push(tokens.slice(i, i + 4).join(' '));
  return groups.join(' | ');
}

// ---------------------------------------------------------------------------------------------------------------------
// Chord progressions
// ---------------------------------------------------------------------------------------------------------------------

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/** The parser splits a bar evenly when its tokens divide the beats or there is at least one per beat. */
const evenSplit = (count: number, beats: number) => count >= beats || beats % count === 0;

/**
 * The beats (from 1) the tokens of a bar start on. An even split shares the bar equally (two in 4/4 on 1 and 3, eight
 * on the eighths); fewer tokens than beats that do not divide them fall on whole beats, longer ones first (two in 3/4
 * on 1 and 3, three in 4/4 on 1, 3 and 4, two in 5/4 on 1 and 4, two in 7/8 on 1 and 5).
 */
function tokenBeats(count: number, beats: number): number[] {
  if (evenSplit(count, beats)) return Array.from({ length: count }, (_, position) => round3(1 + position * beats / count));
  const base = Math.floor(beats / count), longer = beats % count;
  const starts = [1];
  for (let position = 1; position < count; position++) starts.push(starts[position - 1] + base + (position - 1 < longer ? 1 : 0));
  return starts;
}

/**
 * Parses a chord progression into chord slots: bars split by |, the chords of a bar placed by tokenBeats (two chords
 * in 4/4 fall on beats 1 and 3, two in 3/4 on 1 and 3), _ holds the chord before it, . is no chord, % repeats the
 * previous bar. isChord checks every symbol. Bars start at `from`.
 */
export function parseProgression(text: string, timeSignature: [number, number], isChord: (symbol: string) => boolean, from = 1): { slots: ChordSlot[]; bars: number } {
  const beats = timeSignature[0];
  const rawBars = text.split('|').map(bar => bar.trim().split(/\s+/).filter(Boolean));
  if (rawBars.length > 1 && rawBars[rawBars.length - 1].length === 0) rawBars.pop();
  if (!rawBars.some(bar => bar.length)) fail('NOTATION_SYNTAX', 'The progression is empty. Write chords bar by bar, for example "Am | F | C G | E7".');
  const slots: ChordSlot[] = [];
  let previous: string[] = ['_'];
  rawBars.forEach((rawTokens, index) => {
    const bar = from + index;
    let tokens = rawTokens.length ? rawTokens : ['_'];
    if (tokens.length === 1 && tokens[0] === '%') tokens = previous;
    if (tokens.length > beats * 4) fail('NOTATION_CHORD', `bar ${bar} has ${tokens.length} chords; at most ${beats * 4} fit a ${timeSignature.join('/')} bar.`);
    const starts = tokenBeats(tokens.length, beats);
    tokens.forEach((token, position) => {
      if (token === '_') return;
      if (token !== '.' && !isChord(token)) fail('NOTATION_CHORD', `bar ${bar}: "${token}" is not a chord symbol or a Roman numeral of the key. Write for example Am, F#m7b5, C/E, Bbmaj7, or i, VI, V7, bVII.`);
      slots.push({ bar, beat: starts[position], symbol: token });
    });
    previous = tokens;
  });
  return { slots, bars: rawBars.length };
}

/**
 * Writes chord slots back as a progression over `bars` bars: each bar on the coarsest even split that holds its chords,
 * up to the four tokens per beat parseProgression accepts. Only splits the parser reads evenly qualify, so text comes
 * back in that form: two chords in 3/4 on beats 1 and 3 as "C _ G", a chord on beat 5 of 7/8 with seven tokens.
 */
export function formatProgression(slots: ChordSlot[], timeSignature: [number, number], bars: number): string {
  const beats = timeSignature[0], most = beats * 4;
  const parts: string[] = [];
  for (let bar = 1; bar <= bars; bar++) {
    const inBar = slots.filter(slot => slot.bar === bar);
    if (!inBar.length) { parts.push('_'); continue; }
    // Parsed beats are rounded to three decimals, so allow that much slack on each position.
    const fits = (count: number) => evenSplit(count, beats) && inBar.every(slot => {
      const position = (slot.beat - 1) * count / beats;
      return Math.abs(position - Math.round(position)) <= 0.0005 * count / beats + 1e-9;
    });
    let split = 1;
    while (split < most && !fits(split)) split++;
    const tokens = Array<string>(split).fill('_');
    for (const slot of inBar) tokens[Math.min(split - 1, Math.round((slot.beat - 1) * split / beats))] = slot.symbol;
    parts.push(tokens.join(' '));
  }
  return parts.join(' | ');
}
