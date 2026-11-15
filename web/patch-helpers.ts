// Pure helpers of the patch editor: slider scales, value formatting and the labels of every patch parameter.
import { PATCH_PARAMS, type ParamSpec } from '../src/patch';
import type { Adsr } from '../src/types';
import { msg } from './i18n';

/** Where a value sits on its slider, 0..1. Times and frequencies use a logarithmic scale. */
export function toSlider(spec: ParamSpec, value: number): number {
  const min = spec.min!, max = spec.max!;
  if (spec.scale !== 'log') return (value - min) / (max - min);
  const floor = logFloor(spec);
  if (value <= floor) return min < floor ? 0 : 0;
  // The first 2 % of the travel are reserved for an exact zero when the range starts there.
  const start = min < floor ? 0.02 : 0;
  return start + (1 - start) * Math.log(value / floor) / Math.log(max / floor);
}
/** The value at a slider position 0..1, rounded to a sensible precision for the parameter. */
export function fromSlider(spec: ParamSpec, position: number): number {
  const min = spec.min!, max = spec.max!;
  const p = Math.min(1, Math.max(0, position));
  let value: number;
  if (spec.scale !== 'log') value = min + p * (max - min);
  else {
    const floor = logFloor(spec), start = min < floor ? 0.02 : 0;
    value = p <= start ? min : floor * Math.exp((p - start) / (1 - start) * Math.log(max / floor));
  }
  return roundParam(spec, Math.min(max, Math.max(min, value)));
}
const logFloor = (spec: ParamSpec) => Math.max(spec.min!, spec.unit === 'Hz' ? spec.min! : 0.001);

export function roundParam(spec: ParamSpec, value: number): number {
  if (spec.integer) return Math.round(value);
  const span = spec.max! - spec.min!;
  // About three significant digits for logarithmic values, a fixed step otherwise.
  if (spec.scale === 'log') return value === 0 ? 0 : Number(value.toPrecision(3));
  const step = span >= 100 ? 1 : span >= 10 ? 0.1 : 0.01;
  return Math.round(value / step) * step === 0 ? 0 : Number((Math.round(value / step) * step).toFixed(2));
}

/** A value with its unit the way a musician reads it: 120 ms, 1.2 kHz, +7 st, -6 dB. */
export function formatParam(spec: ParamSpec, value: number, locale = 'en-US'): string {
  const number = (digits: number, v = value) => v.toLocaleString(locale, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
  // A stage that is switched off shows a dash, like the bit depth at 16.
  if (spec.off !== undefined && value === spec.off) return '–';
  // Only values that can go either way carry a plus sign.
  const plus = value > 0 && spec.min! < 0 ? '+' : '';
  switch (spec.unit) {
    case 's': return value < 1 ? `${number(value < 0.01 ? 1 : 0, value * 1000)} ms` : `${number(2)} s`;
    case 'Hz': return value >= 1000 ? `${number(value >= 10000 ? 1 : 2, value / 1000)} kHz` : `${number(value < 10 ? 2 : 0)} Hz`;
    case 'st': return `${plus}${number(1)} st`;
    case 'ct': return `${plus}${number(0)} ct`;
    case 'dB': return `${plus}${number(1)} dB`;
    case 'bit': return value >= 16 ? '–' : `${number(0)} bit`;
    case 'x': return value <= 1 ? '–' : `÷${number(0)}`;
    default: return number(2);
  }
}

export const NUMBER_PARAMS = new Map(PATCH_PARAMS.filter(spec => spec.kind === 'number').map(spec => [spec.path, spec]));

/** Sections of the patch editor in signal order. */
export const PARAM_GROUPS: { id: ParamSpec['group']; label: string }[] = [
  { id: 'osc1', label: msg('Oszillator 1') },
  { id: 'osc2', label: msg('Oszillator 2') },
  { id: 'unison', label: msg('Unisono') },
  { id: 'amp', label: msg('Lautstärke') },
  { id: 'pitch', label: msg('Tonhöhe') },
  { id: 'lfo', label: msg('LFO') },
  { id: 'filter', label: msg('Filter') },
  { id: 'body', label: msg('Resonanzkörper') },
  { id: 'fx', label: msg('Effekte') },
  { id: 'seq', label: msg('Makros') },
  { id: 'vary', label: msg('Variation') },
  { id: 'out', label: msg('Ausgang') },
];

/** Short labels for every parameter path; the group heading supplies the context. */
export const PARAM_LABELS: Record<string, string> = {
  'osc1.wave': msg('Wellenform'), 'osc1.level': msg('Pegel'), 'osc1.semi': msg('Halbtöne'), 'osc1.detune': msg('Verstimmung'), 'osc1.duty': msg('Pulsbreite'),
  'osc1.table': msg('Wellentabelle'), 'osc1.sample': msg('Sample'),
  'osc2.wave': msg('Wellenform'), 'osc2.level': msg('Pegel'), 'osc2.semi': msg('Halbtöne'), 'osc2.detune': msg('Verstimmung'), 'osc2.duty': msg('Pulsbreite'),
  'osc2.table': msg('Wellentabelle'), 'osc2.sample': msg('Sample'),
  fm: msg('FM auf Oszillator 1'),
  'amp.attack': msg('Attack'), 'amp.decay': msg('Decay'), 'amp.sustain': msg('Sustain'), 'amp.release': msg('Release'),
  'pitchEnv.amount': msg('Hüllkurve'), 'pitchEnv.time': msg('Hüllkurvenzeit'),
  'pitchEnv.target': msg('Hüllkurvenziel'), 'pitchEnv.curve': msg('Hüllkurvenform'), 'pitchEnv.repeat': msg('Hüllkurven-Wiederholung'), glide: msg('Glide'),
  'seq.volume': msg('Lautstärke-Makro'), 'seq.pitch': msg('Tonhöhen-Makro'), 'seq.duty': msg('Pulsbreiten-Makro'), 'seq.rate': msg('Makro-Tempo'),
  'seq.loop': msg('Makro-Schleife ab'), 'seq.release': msg('Makro-Release ab'),
  'fx.phaser': msg('Phaser'), 'fx.phaserRate': msg('Phaser-Tempo'),
  'arp.steps': msg('Arpeggio-Schritte'), 'arp.rate': msg('Arpeggio-Tempo'), 'arp.loop': msg('Arpeggio wiederholen'),
  'lfo.shape': msg('Form'), 'lfo.rate': msg('Tempo'), 'lfo.delay': msg('Verzögerung'), 'lfo.pitch': msg('Vibrato'), 'lfo.amp': msg('Tremolo'),
  'lfo.cutoff': msg('Filter-Wobble'), 'lfo.duty': msg('Pulsbreiten-Modulation'),
  'filter.type': msg('Typ'), 'filter.cutoff': msg('Frequenz'), 'filter.resonance': msg('Resonanz'), 'filter.envAmount': msg('Hüllkurve'), 'filter.keyTrack': msg('Keytracking'),
  'filter.env.attack': msg('Attack'), 'filter.env.decay': msg('Decay'), 'filter.env.sustain': msg('Sustain'), 'filter.env.release': msg('Release'),
  'fx.drive': msg('Verzerrung'), 'fx.bits': msg('Bit-Tiefe'), 'fx.downsample': msg('Abtastraten-Reduktion'), 'fx.chorus': msg('Chorus'),
  gain: msg('Pegel'),
  'unison.voices': msg('Stimmen'), 'unison.detune': msg('Verstimmung'), 'filter.velocity': msg('Anschlagsdynamik'),
  'fx.driveType': msg('Verzerrungsart'), 'fx.tone': msg('Nachfilter'),
  'body.material': msg('Material'), 'body.mix': msg('Anteil'), 'body.freq': msg('Frequenz'), 'body.decay': msg('Ausklang'), 'body.tone': msg('Obertöne'), 'body.keyTrack': msg('Keytracking'),
  'vary.pitch': msg('Tonhöhe'), 'vary.level': msg('Pegel'), 'vary.tone': msg('Klangfarbe'), 'vary.time': msg('Länge'), 'vary.phase': msg('Startphase'),
};
/** Names of enum values; technical ones (sine, lp) read better spelled out. */
export const OPTION_LABELS: Record<string, string> = {
  sine: msg('Sinus'), triangle: msg('Dreieck'), saw: msg('Sägezahn'), square: msg('Rechteck'), noise: msg('Rauschen'), pink: msg('Rosa Rauschen'), lfsr: msg('Chip-Rauschen'),
  table: msg('Wellentabelle'), sample: msg('Sample'),
  random: msg('Zufall'), off: msg('Aus'), lp: msg('Tiefpass'), hp: msg('Hochpass'), bp: msg('Bandpass'),
  soft: msg('Weich'), tube: msg('Röhre'), hard: msg('Hart'), fold: msg('Faltung'),
  wood: msg('Holz'), metal: msg('Metall'), glass: msg('Glas'), skin: msg('Fell'), string: msg('Saite'),
  classic: msg('Klassisch'), hall: msg('Saal'),
};

/**
 * Points of an envelope curve for drawing, in a unit square: x = time share, y = level. The note is held for a fixed
 * share of the picture so the release is always visible.
 */
export function envelopePoints(adsr: Adsr, steps = 48): [number, number][] {
  const held = Math.max(adsr.attack + adsr.decay * 1.2, 0.05);
  const total = held + adsr.release;
  const level = (time: number) => {
    const at = Math.min(time, held);
    const before = at < adsr.attack ? at / adsr.attack : adsr.sustain + (1 - adsr.sustain) * Math.exp(-4.6 * (at - adsr.attack) / adsr.decay);
    return time <= held ? before : before * Math.exp(-6.9 * (time - held) / adsr.release);
  };
  return Array.from({ length: steps + 1 }, (_, index) => {
    const time = total * index / steps;
    return [index / steps, level(time)] as [number, number];
  });
}

/**
 * Parses "0, 7, 12" into a list of numbers; null when the text is not a list the parameter accepts. Without a spec it
 * reads arpeggio steps: up to eight semitone offsets.
 */
export function parseSteps(text: string, spec?: Pick<ParamSpec, 'min' | 'max' | 'maxLength'>): number[] | null {
  const min = spec?.min ?? -24, max = spec?.max ?? 24, length = spec?.maxLength ?? 8;
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  if (parts.length > length) return null;
  const steps = parts.map(Number);
  return steps.every(step => Number.isFinite(step) && step >= min && step <= max) ? steps : null;
}
