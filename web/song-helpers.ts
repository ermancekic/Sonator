// Pure helpers of the music editor's harmony, plan and production controls: the chord row and the chord text, plan
// bands, clip labels, automation points, insert-effect operations and the critic's list.
import { AUTOMATION_RANGES, DEFAULT_COMP, DEFAULT_DUCK, DEFAULT_EQ } from '../src/music';
import { formatProgression } from '../src/notation';
import { chordTimeline, ticksPerBar, type TimelineDoc } from '../src/timeline';
import type {
  AnalysisReport, AutomationParam, AutomationPoint, Clip, FollowMode, Inserts, MusicDocument, Operation, PatchValue, SectionKind, Track,
} from '../src/types';
import { msg, type Params } from './i18n';
import { slider } from './mix-helpers';
import type { SliderSpec } from './PatchEditor';

// --- chord track -----------------------------------------------------------------------------------------------------

/** One chord of the chord row: where it starts and how long it lasts, in bars from the start of the song. */
export interface ChordBlock { symbol: string; bar: number; beat: number; start: number; length: number }

/** The chord track as blocks for the row above the arrangement; "no chord" leaves a gap. */
export function chordBlocks(doc: TimelineDoc): ChordBlock[] {
  const barTicks = ticksPerBar(doc), end = doc.bars * barTicks;
  return chordTimeline(doc).filter(span => span.symbol !== '.' && span.start < end).map(span => ({
    symbol: span.symbol, bar: span.bar, beat: span.beat, start: span.start / barTicks, length: (Math.min(span.end, end) - span.start) / barTicks,
  }));
}

/** The chord track as the text the song settings edit: one bar per |, without the empty bars after the last chord. */
export function chordText(doc: Pick<MusicDocument, 'chords' | 'timeSignature' | 'bars'>): string {
  if (!doc.chords?.length) return '';
  const bars = formatProgression(doc.chords, doc.timeSignature, doc.bars).split(' | ');
  while (bars.length > 1 && bars.at(-1) === '_') bars.pop();
  const text = bars.join(' | ');
  return text === '_' ? '' : text;
}

/** Chord text as it is compared and sent: single spaces, no padding. */
export const cleanChordText = (text: string) => text.trim().replace(/\s+/g, ' ');

/** set_chords for edited chord text; an empty text clears the chord track ("_" holds nothing). */
export const chordsOperation = (text: string): Operation => ({ op: 'set_chords', progression: cleanChordText(text) || '_' });

// --- plan and arrangement ----------------------------------------------------------------------------------------------

/** A planned section as a band above the ruler, in bars from the start of the song. */
export interface PlanBand { name: string; start: number; length: number; energy?: number; kind: SectionKind }

export const planBands = (doc: Pick<MusicDocument, 'plan' | 'bars'>): PlanBand[] => (doc.plan?.sections ?? [])
  .filter(section => section.from <= doc.bars)
  .map(section => ({
    name: section.name, start: section.from - 1, length: Math.min(section.to, doc.bars) - section.from + 1,
    ...(section.energy !== undefined ? { energy: section.energy } : {}), kind: section.kind ?? 'section',
  }));

/** A clip's label in the arrangement: its pattern, with the transposition of this placement ("A+5"). */
export const clipLabel = (clip: Clip) => clip.transpose ? `${clip.patternId}${clip.transpose > 0 ? '+' : ''}${clip.transpose}` : clip.patternId;

/** How a pattern follows the chord track, in the order of the select. */
export const FOLLOW_OPTIONS: { value: FollowMode | 'off'; label: string; description: string }[] = [
  { value: 'off', label: msg('Aus'), description: msg('Spielt die Noten, wie sie geschrieben sind.') },
  { value: 'chord', label: msg('Akkord'), description: msg('Akkordtöne bleiben Akkordtöne des klingenden Akkords.') },
  { value: 'scale', label: msg('Tonleiter'), description: msg('Verschiebt das Pattern in Tonleiterschritten zum Grundton des Akkords.') },
  { value: 'root', label: msg('Grundton'), description: msg('Verschiebt das Pattern parallel um den Abstand der Grundtöne.') },
];

/** Names of the scales in the interface's source language, by scale id. */
/** The tonics the key menus offer. */
export const TONICS = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'];
export const SCALE_LABELS: Record<string, string> = {
  major: msg('Dur'), minor: msg('Moll'), dorian: msg('Dorisch'), phrygian: msg('Phrygisch'), lydian: msg('Lydisch'), mixolydian: msg('Mixolydisch'),
  locrian: msg('Lokrisch'), 'harmonic-minor': msg('Harmonisch Moll'), 'melodic-minor': msg('Melodisch Moll'), 'major-pentatonic': msg('Dur-Pentatonik'),
  'minor-pentatonic': msg('Moll-Pentatonik'), blues: msg('Blues'), chromatic: msg('Chromatisch'),
};

/** The tonic chord of a key as a symbol, what a following pattern is written against without chordRef: C, Am, Bdim. */
export const tonicSymbol = (key: MusicDocument['key']) => `${key.tonic}${key.scale === 'locrian' ? 'dim' : /minor|dorian|phrygian|blues/.test(key.scale) ? 'm' : ''}`;

// --- automation --------------------------------------------------------------------------------------------------------

export const AUTOMATION_PARAMS: AutomationParam[] = ['volume', 'pan', 'cutoff', 'pitch', 'reverb', 'delay'];
export const AUTOMATION_LABELS: Record<AutomationParam, string> = {
  volume: msg('Lautstärke'), pan: msg('Panorama'), cutoff: msg('Filter'), pitch: msg('Tonhöhe'), reverb: msg('Hall'), delay: msg('Echo'),
};
/** What the values of a lane mean, with {min} and {max} of its range. */
export const AUTOMATION_HINTS: Record<AutomationParam, string> = {
  volume: msg('dB zur Spurlautstärke, {min} bis {max}'),
  pan: msg('Ersetzt das Panorama, {min} (links) bis {max} (rechts)'),
  cutoff: msg('Halbtöne auf jede Filterfrequenz, {min} bis {max}'),
  pitch: msg('Halbtöne auf jede Note, {min} bis {max}'),
  reverb: msg('Ersetzt den Hall-Anteil, {min} bis {max}'),
  delay: msg('Ersetzt den Echo-Anteil, {min} bis {max}'),
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;
/** Automation points as the text of their field: "1:0 5:-6 9.5:0". */
export const formatPoints = (points: AutomationPoint[]) => points.map(point => `${round3(point.bar)}:${round3(point.value)}`).join(' ');

export type Problem = { error: string; params?: Params };
/**
 * Reads "bar:value" points the way set_automation does: separated by spaces or commas, 2.5 is the middle of bar 2,
 * bars from 1 to one past the last bar, values within the range of the parameter. Sorted by bar.
 */
export function parsePoints(text: string, param: AutomationParam, bars: number): { points: AutomationPoint[] } | Problem {
  const tokens = text.split(/[\s,]+/).filter(Boolean);
  if (!tokens.length) return { error: msg('Gib mindestens einen Punkt an, z. B. 1:0 5:-6.') };
  if (tokens.length > 256) return { error: msg('Höchstens 256 Punkte.') };
  const [min, max] = AUTOMATION_RANGES[param];
  const points: AutomationPoint[] = [];
  for (const token of tokens) {
    const match = /^(\d+(?:\.\d+)?):([+-]?\d+(?:\.\d+)?)$/.exec(token);
    if (!match) return { error: msg('„{token}“ ist kein Punkt. Schreibe Takt:Wert, z. B. 1:0 5:-6; 2.5 ist die Mitte von Takt 2.'), params: { token } };
    const bar = Number(match[1]), value = Number(match[2]);
    if (bar < 1 || bar > bars + 1) return { error: msg('Takt {bar} liegt außerhalb des Songs (1 bis {last}).'), params: { bar, last: bars + 1 } };
    if (value < min || value > max) return { error: msg('{value} liegt außerhalb von {min} bis {max}.'), params: { value, min, max } };
    points.push({ bar, value });
  }
  return { points: points.sort((a, b) => a.bar - b.bar) };
}

/** The first point of a new lane: the value the track has now, so adding a lane changes nothing yet. */
export function newLanePoints(track: Pick<Track, 'pan' | 'sends'>, param: AutomationParam): AutomationPoint[] {
  const value = param === 'pan' ? track.pan : param === 'reverb' || param === 'delay' ? track.sends[param] : 0;
  return [{ bar: 1, value }];
}

// --- insert effects ----------------------------------------------------------------------------------------------------

export type InsertKind = 'eq' | 'comp' | 'duck';
export const INSERT_KINDS: InsertKind[] = ['eq', 'comp', 'duck'];
export const INSERT_NAMES: Record<InsertKind, string> = { eq: msg('EQ'), comp: msg('Kompressor'), duck: msg('Ducking') };

/** Sliders of every insert effect; paths are kind.key, ranges as the engine checks them. */
export const INSERT_SLIDERS: Record<InsertKind, SliderSpec[]> = {
  eq: [
    slider('eq.lowGain', -24, 24, DEFAULT_EQ.lowGain, 'dB', msg('Anhebung oder Absenkung unterhalb der Tiefenfrequenz.')),
    slider('eq.lowFreq', 20, 1000, DEFAULT_EQ.lowFreq, 'Hz', msg('Bis zu dieser Frequenz wirkt das Tiefenband.'), { scale: 'log' }),
    slider('eq.midGain', -24, 24, DEFAULT_EQ.midGain, 'dB', msg('Anhebung oder Absenkung um die Mittenfrequenz.')),
    slider('eq.midFreq', 100, 10000, DEFAULT_EQ.midFreq, 'Hz', msg('Mitte des Mittenbands.'), { scale: 'log' }),
    slider('eq.midQ', 0.3, 8, DEFAULT_EQ.midQ, '', msg('Breite des Mittenbands: klein ist breit, groß ist schmal.'), { scale: 'log' }),
    slider('eq.highGain', -24, 24, DEFAULT_EQ.highGain, 'dB', msg('Anhebung oder Absenkung oberhalb der Höhenfrequenz.')),
    slider('eq.highFreq', 1000, 18000, DEFAULT_EQ.highFreq, 'Hz', msg('Ab dieser Frequenz wirkt das Höhenband.'), { scale: 'log' }),
  ],
  comp: [
    slider('comp.threshold', -60, 0, DEFAULT_COMP.threshold, 'dB', msg('Ab diesem Pegel wird leiser geregelt.')),
    slider('comp.ratio', 1, 20, DEFAULT_COMP.ratio, '', msg('Wie stark: 4 heißt, 4 dB über der Schwelle werden zu 1 dB.'), { scale: 'log' }),
    slider('comp.attack', 0.0005, 0.5, DEFAULT_COMP.attack, 's', msg('Wie schnell der Kompressor zugreift.'), { scale: 'log' }),
    slider('comp.release', 0.01, 2, DEFAULT_COMP.release, 's', msg('Wie schnell er wieder loslässt.'), { scale: 'log' }),
    slider('comp.makeup', 0, 24, DEFAULT_COMP.makeup, 'dB', msg('Gleicht den verlorenen Pegel wieder aus.')),
  ],
  duck: [
    slider('duck.amount', 0, 36, DEFAULT_DUCK.amount, 'dB', msg('So weit wird die Spur leiser, solange die Quelle laut ist.')),
    slider('duck.release', 0.01, 2, DEFAULT_DUCK.release, 's', msg('So schnell kommt die Spur danach zurück.'), { scale: 'log' }),
  ],
};
export const INSERT_LABELS: Record<string, string> = {
  'eq.lowGain': msg('Tiefen'), 'eq.lowFreq': msg('Tiefen bis'), 'eq.midGain': msg('Mitten'), 'eq.midFreq': msg('Mitten bei'),
  'eq.midQ': msg('Güte'), 'eq.highGain': msg('Höhen'), 'eq.highFreq': msg('Höhen ab'),
  'comp.threshold': msg('Schwelle'), 'comp.ratio': msg('Verhältnis'), 'comp.attack': msg('Attack'), 'comp.release': msg('Release'), 'comp.makeup': msg('Aufholpegel'),
  'duck.amount': msg('Absenkung'), 'duck.release': msg('Release'),
};

/** Turns insert slider values such as {"eq.lowGain": -3} into a set_inserts operation. */
export function insertOperation(trackId: string, values: Record<string, PatchValue>): Operation {
  const operation: Record<string, unknown> = { op: 'set_inserts', trackId };
  for (const [path, value] of Object.entries(values)) {
    const [kind, key] = path.split('.');
    operation[kind] = { ...(operation[kind] as object | undefined), [key]: value };
  }
  return operation as Operation;
}

/** The value of an insert parameter, or its default while the effect is off. */
export function insertValue(inserts: Inserts | undefined, path: string): number {
  const [kind, key] = path.split('.') as [InsertKind, string];
  const values = kind === 'eq' ? { ...DEFAULT_EQ, ...inserts?.eq } : kind === 'comp' ? { ...DEFAULT_COMP, ...inserts?.comp } : { ...DEFAULT_DUCK, ...inserts?.duck };
  return (values as unknown as Record<string, number>)[key];
}

/** A track to duck against: the first other drum track, or else the first other track. */
export function duckSource(doc: Pick<MusicDocument, 'tracks'>, trackId: string): string | undefined {
  const others = doc.tracks.filter(track => track.id !== trackId);
  return (others.find(track => track.kind === 'drums') ?? others[0])?.id;
}

// --- critic ------------------------------------------------------------------------------------------------------------

export type CriticItem =
  | { kind: 'finding'; code: string; message: string; trackId?: string; bars?: string }
  | { kind: 'chord'; bar: number; beat: number; planned: string; heard: string };

/** The critic's findings, then the planned chords the notes do not play. */
export function criticItems(report: Pick<AnalysisReport, 'music'> | null): CriticItem[] {
  const music = report?.music;
  if (!music) return [];
  return [
    ...(music.critic?.findings ?? []).map(finding => ({ kind: 'finding' as const, ...finding })),
    ...(music.plan?.chords ?? []).map(chord => ({ kind: 'chord' as const, ...chord })),
  ];
}

/** The first bar of a bar list such as "3, 7, 12 …" or "5-8"; null without one. */
export function firstBar(bars: string | undefined): number | null {
  const match = bars ? /\d+/.exec(bars) : null;
  return match ? Number(match[0]) : null;
}
