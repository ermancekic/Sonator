// Browser-safe music critic: measures the composition rules of the Sound Guide on the notes as they sound and phrases
// each finding as the change that would fix it. Findings are hints, not verdicts: a deliberate exception is fine.
import { PPQ, type CriticFinding, type MusicDocument, type Track, type TrackRole } from './types.js';
import { chordAt, metre, ticksPerBar, type ChordSpan, type TimelineNote } from './timeline.js';
import { nameChord, noteName, parseChord, pitchClass, keySpelling, type ParsedChord } from './theory.js';

export interface CriticStem { id: string; rmsDb: number; bandsDb: number[] }
export interface CriticInput {
  doc: MusicDocument;
  /** Audible tracks with their notes as they sound. */
  timelines: Map<string, TimelineNote[]>;
  /** True for tracks whose notes carry pitch (not drums, not noise textures). */
  tonal: (track: Track) => boolean;
  /** The planned chord track; empty when there is none, and the harmony is then read from the other tracks. */
  spans: ChordSpan[];
  stems: CriticStem[];
  energyDb: number[];
}
export interface Critique { metrics: Record<string, number | string | null>; findings: CriticFinding[] }

const MAX_FINDINGS = 14;
const MAX_BARS_NAMED = 8;
const percent = (part: number, whole: number) => whole ? Math.round(part / whole * 100) : 0;
/** Bar numbers as "3, 7, 12" (at most a few). */
const barList = (bars: number[]) => {
  const unique = [...new Set(bars)].sort((a, b) => a - b);
  return unique.length > MAX_BARS_NAMED ? `${unique.slice(0, MAX_BARS_NAMED).join(', ')} …` : unique.join(', ');
};
const pitchClasses = (chord: ParsedChord) => new Set(chord.intervals.map(interval => (chord.root + interval) % 12));

/** The role of every audible track: from the plan, or guessed from register, polyphony and density. */
export function trackRoles(doc: MusicDocument, timelines: Map<string, TimelineNote[]>, tonal: (track: Track) => boolean): Map<string, TrackRole> {
  const roles = new Map<string, TrackRole>();
  for (const role of doc.plan?.roles ?? []) if (timelines.has(role.trackId)) roles.set(role.trackId, role.role);
  const candidates = doc.tracks.filter(track => timelines.has(track.id) && !roles.has(track.id));
  const stats = candidates.map(track => {
    const notes = timelines.get(track.id)!;
    const pitches = notes.map(note => note.pitch).sort((a, b) => a - b);
    const median = pitches.length ? pitches[Math.floor(pitches.length / 2)] : 0;
    let poly = 0;
    const edges = notes.flatMap(note => [[note.start, 1], [note.start + note.length, -1]] as [number, number][]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let current = 0;
    for (const [, change] of edges) { current += change; poly = Math.max(poly, current); }
    return { track, median, poly, count: notes.length, bars: new Set(notes.map(note => note.bar)).size };
  });
  for (const entry of stats) {
    if (entry.track.kind === 'drums') roles.set(entry.track.id, 'drums');
    else if (!tonal(entry.track)) roles.set(entry.track.id, 'texture');
  }
  const pitched = stats.filter(entry => !roles.has(entry.track.id) && entry.count > 0);
  const hasBass = [...roles.values()].includes('bass');
  const lowest = [...pitched].sort((a, b) => a.median - b.median)[0];
  if (!hasBass && lowest && lowest.median < 55 && lowest.poly <= 2) roles.set(lowest.track.id, 'bass');
  const hasMelody = [...roles.values()].includes('melody');
  const lines = pitched.filter(entry => !roles.has(entry.track.id) && entry.poly <= 2 && entry.bars >= Math.max(2, doc.bars / 4));
  // A line of 8+ notes per bar is an arpeggio or ostinato; the melody is the highest of the other lines.
  const melodic = lines.filter(entry => entry.count / Math.max(1, entry.bars) < 8);
  const top = [...(melodic.length ? melodic : lines)].sort((a, b) => b.median - a.median)[0];
  if (!hasMelody && top) roles.set(top.track.id, 'melody');
  for (const entry of pitched) if (!roles.has(entry.track.id)) roles.set(entry.track.id, entry.poly >= 3 ? 'harmony' : entry.count / Math.max(1, entry.bars) >= 8 ? 'arp' : 'counter');
  return roles;
}

/**
 * Ticks inside a bar that carry the metre's weight: beat 1, and the middle of even bars. Compound metres count their
 * dotted pulses (metre): 6/8 and 12/8 weigh the first and the middle one (beats 1 and 3 of 12/8, like 1 and 3 of 4/4),
 * 9/8 and 9/16 all three.
 */
function strongTicks(doc: MusicDocument): number[] {
  const { compound, pulses, pulseTicks } = metre(doc);
  if (compound) return pulses % 2 === 0 ? [0, pulses / 2 * pulseTicks] : Array.from({ length: pulses }, (_, index) => index * pulseTicks);
  if (pulses % 2 === 0 && pulses >= 4) return [0, pulses / 2 * pulseTicks];
  return [0];
}

export function critique(input: CriticInput): Critique {
  const { doc, timelines, spans } = input;
  const barTicks = ticksPerBar(doc), beat = PPQ * 4 / doc.timeSignature[1];
  const spelling = keySpelling(doc.key.tonic, doc.key.scale);
  const name = (pitch: number) => noteName(pitch, spelling);
  const roles = trackRoles(doc, timelines, input.tonal);
  const findings: CriticFinding[] = [];
  const metrics: Critique['metrics'] = { roles: [...roles].map(([id, role]) => `${id}=${role}`).join(', ') };
  const find = (code: string, message: string, trackId?: string, bars?: number[]) =>
    findings.push({ code, message, ...(trackId ? { trackId } : {}), ...(bars?.length ? { bars: barList(bars) } : {}) });

  // The chord at a tick: the planned one when there is a chord track. Without one, the chord the other pitched tracks
  // play in that half bar, so a part is never measured against a harmony it makes itself.
  const harmonyIds = new Set(doc.tracks.filter(track => timelines.has(track.id) && input.tonal(track)).map(track => track.id));
  const heardCache = new Map<string, ParsedChord | null>();
  const chordAtTick = (tick: number, exclude?: string): ParsedChord | null => {
    if (spans.length) return chordAt(spans, tick)?.chord ?? null;
    const half = barTicks / 2, from = Math.floor(tick / half) * half, key = `${exclude}:${from}`;
    if (heardCache.has(key)) return heardCache.get(key)!;
    const weights = new Float64Array(12);
    let bass: number | null = null;
    for (const [id, notes] of timelines) {
      if (id === exclude || !harmonyIds.has(id)) continue;
      for (const note of notes) {
        const overlap = Math.min(note.start + note.length, from + half) - Math.max(note.start, from);
        if (overlap <= 0) continue;
        weights[note.pitch % 12] += overlap;
        if (bass === null || note.pitch < bass) bass = note.pitch;
      }
    }
    let present = 0, total = 0;
    for (const weight of weights) total += weight;
    for (const weight of weights) if (total > 0 && weight / total >= 0.1) present++;
    // A single pitch class names no chord; the part is then not judged here.
    const chord = present >= 2 ? parseChord(nameChord(weights, bass, spelling)) : null;
    heardCache.set(key, chord);
    return chord;
  };
  const trackOf = (role: TrackRole) => [...roles].find(([, value]) => value === role)?.[0];
  // Where each chord begins: every change of the chord track (a repeated symbol goes on with the chord), or without one
  // every half bar where the harmony of the other tracks takes a new root.
  const chordStarts = (exclude: string): number[] => {
    if (spans.length) return spans.filter((span, index) => span.chord && !(index > 0 && spans[index - 1].end === span.start && spans[index - 1].chord?.name === span.chord.name)).map(span => span.start);
    const starts: number[] = [];
    let previous: ParsedChord | null = null;
    for (let tick = 0; tick < doc.bars * barTicks; tick += barTicks / 2) {
      const chord = chordAtTick(tick, exclude);
      if (chord && chord.root !== previous?.root) starts.push(tick);
      previous = chord;
    }
    return starts;
  };

  // --- melody ---------------------------------------------------------------------------------------------------------
  const melodyId = trackOf('melody');
  if (melodyId) {
    const notes = timelines.get(melodyId)!;
    // The line a listener follows: the highest note at every onset.
    const byStart = new Map<number, TimelineNote>();
    for (const note of notes) { const other = byStart.get(note.start); if (!other || note.pitch > other.pitch) byStart.set(note.start, note); }
    const line = [...byStart.values()].sort((a, b) => a.start - b.start);
    const moves = line.slice(1).map((note, index) => ({ size: Math.abs(note.pitch - line[index].pitch), bar: note.bar }));
    const steps = moves.filter(move => move.size <= 2).length, leaps = moves.filter(move => move.size > 4).length;
    const large = moves.filter(move => move.size > 12);
    metrics.melodyTrack = melodyId;
    metrics.stepPct = percent(steps, moves.length);
    metrics.leapPct = percent(leaps, moves.length);
    metrics.largeLeaps = large.length;
    if (line.length) {
      const highest = line.reduce((best, note) => note.pitch > best.pitch ? note : best, line[0]);
      metrics.melodyRange = `${name(Math.min(...line.map(note => note.pitch)))}-${name(highest.pitch)}`;
      metrics.climaxBar = highest.bar;
    }
    if (moves.length >= 8 && metrics.stepPct < 45) find('MELODY_LEAPS', `The melody (${melodyId}) leaps in ${metrics.leapPct} % of its moves and steps in only ${metrics.stepPct} %. Move mostly by step and keep leaps for the high point of a phrase.`, melodyId);
    const span = line.length ? Math.max(...line.map(note => note.pitch)) - Math.min(...line.map(note => note.pitch)) : 0;
    if (moves.length >= 8 && span < 5) find('MELODY_STATIC', `The melody (${melodyId}) stays within ${span} semitones (${metrics.melodyRange}). Give each phrase a high point, for example a leap up to a chord tone.`, melodyId);
    if (large.length > 2) find('MELODY_LARGE_LEAPS', `The melody (${melodyId}) jumps by more than an octave ${large.length} times; such leaps are hard to follow. Move one of the notes by an octave.`, melodyId, large.map(move => move.bar));

    // Chord tones on strong beats.
    const strong = strongTicks(doc);
    let checked = 0, fitting = 0;
    const misses: { bar: number; text: string }[] = [];
    for (const note of line) {
      // Played timing (humanize) moves notes a few ticks off the grid; they still fall on the beat.
      const tolerance = beat / 8, position = note.start % barTicks;
      if (!strong.some(tick => Math.abs(position - tick) <= tolerance || Math.abs(position - tick - barTicks) <= tolerance)) continue;
      const chord = chordAtTick(note.start, melodyId);
      if (!chord) continue;
      checked++;
      // A power chord leaves the third open: either third over it is a chord tone.
      const tones = pitchClasses(chord);
      if (chord.third === null && chord.suffix === '5') { tones.add((chord.root + 3) % 12); tones.add((chord.root + 4) % 12); }
      if (tones.has(note.pitch % 12)) fitting++;
      else misses.push({ bar: note.bar, text: `${name(note.pitch)} over ${chord.name}` });
    }
    metrics.strongBeatChordTonePct = checked ? percent(fitting, checked) : null;
    if (checked >= 6 && fitting / checked < 0.6) {
      find('STRONG_BEAT_NONCHORD', `The melody (${melodyId}) lands on non-chord tones on ${checked - fitting} of ${checked} strong beats (${misses.slice(0, 4).map(miss => miss.text).join(', ')}). Put chord tones on the strong beats and let the other notes pass between them.`, melodyId, misses.map(miss => miss.bar));
    }

    // Breathing: the longest run of bars without a rest of a quarter note or more, in every metre (an eighth rest in 6/8
    // is a beat, but no breath). Counted in sixteenths.
    const cell = PPQ / 4;
    const sounding = new Uint8Array(doc.bars * barTicks / cell);
    for (const note of notes) for (let t = Math.floor(note.start / cell); t < Math.min(sounding.length, Math.ceil((note.start + note.length) / cell)); t++) sounding[t] = 1;
    const active = new Set(notes.map(note => note.bar));
    let run = 0, longest = 0, runStart = 0, longestStart = 0;
    let gap = 0;  // A rest that straddles the bar line counts too
    for (let bar = 1; bar <= doc.bars; bar++) {
      let rested = !active.has(bar);
      for (let t = (bar - 1) * barTicks / cell; t < bar * barTicks / cell; t++) { gap = sounding[t] ? 0 : gap + 1; if (gap >= PPQ / cell) rested = true; }
      if (rested) run = 0; else { if (run === 0) runStart = bar; run++; if (run > longest) { longest = run; longestStart = runStart; } }
    }
    metrics.longestPhraseBars = longest;
    if (longest >= 5) find('NO_BREATH', `The melody (${melodyId}) plays bars ${longestStart}-${longestStart + longest - 1} without a rest of a quarter note or longer. Leave rests between phrases so the melody can breathe.`, melodyId);

    // Motifs: a bar is reused when its rhythm or its interval shape returns somewhere else.
    const shapes = new Map<number, { rhythm: string; contour: string; exact: string }>();
    for (const bar of active) {
      const inBar = line.filter(note => note.bar === bar);
      if (!inBar.length) continue;
      shapes.set(bar, {
        rhythm: inBar.map(note => note.start % barTicks).join(','),
        contour: inBar.slice(1).map((note, index) => note.pitch - inBar[index].pitch).join(','),
        exact: inBar.map(note => `${note.start % barTicks}:${note.pitch}`).join(','),
      });
    }
    const entries = [...shapes];
    const reused = entries.filter(([bar, shape]) => entries.some(([other, candidate]) => other !== bar && (candidate.rhythm === shape.rhythm || (shape.contour && candidate.contour === shape.contour)))).length;
    metrics.motifReusePct = percent(reused, entries.length);
    if (entries.length >= 8 && reused / entries.length < 0.25) find('MOTIF_NONE', `Almost every bar of the melody (${melodyId}) is new material (${metrics.motifReusePct} % of bars share a rhythm or shape). Repeat a short motif with small changes: copy a pattern, transpose a clip or vary one note.`, melodyId);
  }

  // --- bass -----------------------------------------------------------------------------------------------------------
  const bassId = trackOf('bass');
  if (bassId) {
    const notes = timelines.get(bassId)!;
    let checked = 0, rooted = 0;
    const misses: { bar: number; text: string }[] = [];
    // The bass is judged where each chord begins; while the chord lasts it may move on (root, then fifth in a waltz).
    for (const start of chordStarts(bassId)) {
      const chord = chordAtTick(start, bassId);
      const under = notes.filter(note => note.start <= start + beat / 4 && note.start + note.length > start);
      if (!chord || !under.length) continue;
      const lowest = under.reduce((low, note) => note.pitch < low.pitch ? note : low, under[0]);
      checked++;
      // Without a chord track, the bass may itself be the root of what sounds (F under Am is Fmaj7).
      const full = spans.length ? null : chordAtTick(start);
      if (lowest.pitch % 12 === chord.bass || lowest.pitch % 12 === chord.root || (full !== null && lowest.pitch % 12 === full.root)) rooted++;
      else misses.push({ bar: Math.floor(start / barTicks) + 1, text: `${name(lowest.pitch)} under ${chord.name}` });
    }
    metrics.bassTrack = bassId;
    metrics.bassRootPct = checked ? percent(rooted, checked) : null;
    if (checked >= 4 && rooted / checked < 0.6) find('BASS_ROOT', `The bass (${bassId}) plays a note other than the root where ${checked - rooted} of ${checked} chords begin (${misses.slice(0, 3).map(miss => miss.text).join(', ')}). Play the root where each chord begins for a clear harmony, or name the inversion in the chord track (for example Am/C).`, bassId, misses.map(miss => miss.bar));
    const high = notes.filter(note => note.pitch > 60).length;
    if (notes.length >= 8 && high / notes.length > 0.2) find('BASS_HIGH', `The bass (${bassId}) plays ${percent(high, notes.length)} % of its notes above C4; it gets in the way of the harmony there. Keep it mostly below C3.`, bassId);
  }

  // --- repetition and rhythm ------------------------------------------------------------------------------------------
  for (const track of doc.tracks) {
    const notes = timelines.get(track.id);
    if (!notes?.length) continue;
    const exact: string[] = [], rhythm: string[] = [];
    for (let bar = 1; bar <= doc.bars; bar++) {
      const inBar = notes.filter(note => note.bar === bar);
      exact.push(inBar.map(note => `${note.start % barTicks}:${note.pitch}:${note.velocity > 110 ? 'a' : note.velocity < 70 ? 'g' : 'n'}`).join(','));
      rhythm.push([...new Set(inBar.map(note => note.start % barTicks))].join(','));
    }
    const longestRun = (values: string[]) => {
      let best = { length: 0, from: 0 }, length = 0, from = 0;
      values.forEach((value, index) => {
        if (value && index > 0 && value === values[index - 1]) length++; else { length = value ? 1 : 0; from = index + 1; }
        if (length > best.length) best = { length, from };
      });
      return best;
    };
    const same = longestRun(exact);
    if (same.length >= 8) {
      const role = roles.get(track.id);
      const advice = role === 'drums' || role === 'percussion' ? 'change something every fourth bar: a fill, an open hat, a dropped kick' : 'vary it every few bars: another note, a pickup, a rest or a copy with one change';
      find('NO_VARIATION', `${track.id} plays the same bar ${same.length} times in a row (bars ${same.from}-${same.from + same.length - 1}); ${advice}.`, track.id);
      continue;
    }
    const pattern = longestRun(rhythm);
    // Ostinatos are the job of arpeggios, bass lines and pads; a melody or comping that never changes its rhythm is not.
    const role = roles.get(track.id);
    const limit = role === 'melody' || role === 'counter' ? 8 : role === 'harmony' ? 16 : Infinity;
    if (input.tonal(track) && pattern.length >= limit) {
      find('MONOTONE_RHYTHM', `${track.id} repeats the same rhythm for ${pattern.length} bars (bars ${pattern.from}-${pattern.from + pattern.length - 1}) while the notes change. Vary the rhythm now and then, for example a syncopation or a held note at a phrase end.`, track.id);
    }
  }

  // --- registers ------------------------------------------------------------------------------------------------------
  const pitchedIds = doc.tracks.filter(track => timelines.get(track.id)?.length && input.tonal(track) && roles.get(track.id) !== 'bass').map(track => track.id);
  for (let a = 0; a < pitchedIds.length; a++) {
    for (let b = a + 1; b < pitchedIds.length; b++) {
      const first = timelines.get(pitchedIds[a])!, second = timelines.get(pitchedIds[b])!;
      const clashBars: number[] = [];
      for (let bar = 1; bar <= doc.bars; bar++) {
        const x = first.filter(note => note.bar === bar), y = second.filter(note => note.bar === bar);
        if (x.length < 2 || y.length < 2) continue;
        const [xl, xh] = [Math.min(...x.map(note => note.pitch)), Math.max(...x.map(note => note.pitch))];
        const [yl, yh] = [Math.min(...y.map(note => note.pitch)), Math.max(...y.map(note => note.pitch))];
        const overlap = Math.min(xh, yh) - Math.max(xl, yl);
        const smaller = Math.max(3, Math.min(xh - xl, yh - yl));
        if (overlap < smaller * 0.6) continue;
        const xs = new Set(x.map(note => note.start)), ys = new Set(y.map(note => note.start));
        const shared = [...xs].filter(start => ys.has(start));
        if (shared.length / new Set([...xs, ...ys]).size < 0.6) continue;
        // Two lines a third or a sixth apart at most shared onsets are one harmonised line, not two parts that blur.
        const top = (notes: TimelineNote[], start: number) => Math.max(...notes.filter(note => note.start === start).map(note => note.pitch));
        const parallel = shared.filter(start => [3, 4, 8, 9].includes(Math.abs(top(x, start) - top(y, start)) % 12)).length;
        if (parallel < shared.length * 0.75) clashBars.push(bar);
      }
      if (clashBars.length >= 4) find('REGISTER_CLASH', `${pitchedIds[a]} and ${pitchedIds[b]} play in the same register with the same rhythm in ${clashBars.length} bars; they blur into one part. Move one of them by an octave or give it a contrasting rhythm.`, pitchedIds[b], clashBars);
    }
  }
  const extremes = [...timelines].flatMap(([id, notes]) => {
    const track = doc.tracks.find(entry => entry.id === id)!;
    return input.tonal(track) ? notes.filter(note => note.pitch > 108 || note.pitch < 21).map(note => ({ id, note })) : [];
  });
  if (extremes.length) find('RANGE_EXTREME', `${extremes.length} note(s) lie outside the useful range A0-C8 (${extremes.slice(0, 3).map(entry => `${entry.id} ${name(entry.note.pitch)}`).join(', ')}); they sound thin or inaudible. Move them by an octave.`, extremes[0].id, extremes.map(entry => entry.note.bar));

  // --- low end ----------------------------------------------------------------------------------------------------------
  const levels = new Map(input.stems.map(stem => [stem.id, stem]));
  const bassLevel = bassId ? levels.get(bassId) : undefined;
  if (bassLevel) {
    const low = (stem: CriticStem) => Math.max(stem.bandsDb[0] ?? -200, stem.bandsDb[1] ?? -200);
    for (const [id, role] of roles) {
      if (['bass', 'drums', 'percussion'].includes(role)) continue;
      const stem = levels.get(id);
      if (stem && low(stem) > -45 && low(stem) >= low(bassLevel) - 6) find('LOW_END_CROWD', `${id} is as loud below 250 Hz as the bass (${Math.round(low(stem))} dB against ${Math.round(low(bassLevel))} dB); the low end turns muddy. Cut its lows with set_inserts eq (lowGain -12, lowFreq 200) or a high-pass filter.`, id);
    }
  }

  // --- loop and arc ---------------------------------------------------------------------------------------------------
  if (doc.loop && melodyId) {
    const lastBar = doc.loop.to;
    const end = lastBar * barTicks - 1;
    const chord = chordAtTick(end);
    const melody = timelines.get(melodyId)!;
    const lastStart = Math.max(-1, ...melody.filter(note => note.start < lastBar * barTicks).map(note => note.start));
    const held = melody.find(note => note.start === lastStart && note.start + note.length >= lastBar * barTicks - beat / 2 && note.length >= barTicks / 2);
    // Every chord on the tonic root is home: I, i, I5, Isus4, Imaj9, i7, I7.
    if (chord && chord.root === pitchClass(doc.key.tonic) && held) find('LOOP_CADENCE', `The loop ends in bar ${lastBar} on the tonic (${chord.name}) with a held melody note, so it sounds finished instead of leading back. End on V or add a pickup into bar ${doc.loop.from}.`, melodyId, [lastBar]);
  }
  const loud = input.energyDb.filter(db => db > -60);
  if (doc.bars >= 16 && loud.length >= 12) {
    const spread = Math.max(...loud) - Math.min(...loud);
    metrics.energySpreadDb = Math.round(spread * 10) / 10;
    if (spread < 3) find('ENERGY_FLAT', `The level stays within ${metrics.energySpreadDb} dB over the whole song; it never builds or breathes. Thin out an intro or a breakdown and thicken the last phrase.`);
  }
  return { metrics, findings: findings.slice(0, MAX_FINDINGS) };
}
