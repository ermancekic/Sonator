// Slider definitions for mix controls (layer, track and master levels) shared by both editors.
import type { Master, Operation, PatchValue } from '../src/types';
import { msg } from './i18n';
import type { SliderSpec } from './PatchEditor';

export const slider = (path: string, min: number, max: number, def: number, unit: string, description: string, extra: Partial<SliderSpec> = {}): SliderSpec =>
  ({ path, min, max, default: def, unit, description, scale: 'lin', ...extra });

export const MASTER_SLIDERS = {
  gain: slider('gain', -24, 12, 0, 'dB', msg('Gesamtpegel.')),
  'reverb.size': slider('reverb.size', 0, 1, 0.5, '', msg('Größe des Raums.')),
  'reverb.damp': slider('reverb.damp', 0, 1, 0.5, '', msg('Wie schnell die Höhen im Hall verschwinden.')),
  'reverb.level': slider('reverb.level', 0, 1, 0.35, '', msg('Lautstärke des Halls.')),
  'reverb.predelay': slider('reverb.predelay', 0, 0.25, 0, 's', msg('Zeit, bis der Hall einsetzt.')),
  'delay.time': slider('delay.time', 0.01, 2, 0.25, 's', msg('Abstand der Echos.'), { scale: 'log' }),
  'delay.feedback': slider('delay.feedback', 0, 0.9, 0.35, '', msg('Wie oft sich das Echo wiederholt.')),
  'delay.level': slider('delay.level', 0, 1, 0.3, '', msg('Lautstärke des Echos.')),
  clip: slider('clip', 0, 24, 0, 'dB', msg('Drückt den Mix in einen weichen Clipper: lauter und dichter, ohne zu pumpen.'), { off: 0 }),
};
export type MasterPath = keyof typeof MASTER_SLIDERS;
export const MASTER_LABELS: Record<MasterPath, string> = {
  gain: msg('Pegel'), 'reverb.size': msg('Hall: Größe'), 'reverb.damp': msg('Hall: Dämpfung'), 'reverb.level': msg('Hall: Pegel'),
  'reverb.predelay': msg('Hall: Vorverzögerung'),
  'delay.time': msg('Echo: Zeit'), 'delay.feedback': msg('Echo: Wiederholung'), 'delay.level': msg('Echo: Pegel'), clip: msg('Clipper'),
};

/** Turns flat slider values such as {"reverb.size": 0.7} into a set_master operation. */
export function masterOperation(values: Record<string, PatchValue>): Operation {
  const operation: Record<string, unknown> = { op: 'set_master' };
  for (const [path, value] of Object.entries(values)) {
    const [group, key] = path.split('.');
    operation[group] = key ? { ...(operation[group] as object | undefined), [key]: value } : value;
  }
  return operation as Operation;
}
export const masterValue = (master: Master, path: string) =>
  path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], master) as number;

/** Volume, pan and sends of a track. */
export const TRACK_SLIDERS = {
  volume: slider('volume', -60, 12, -6, 'dB', msg('Lautstärke der Spur.')),
  pan: slider('pan', -1, 1, 0, '', msg('Position zwischen links und rechts.')),
  reverb: slider('reverb', 0, 1, 0, '', msg('Anteil, der in den Hall geht.')),
  delay: slider('delay', 0, 1, 0, '', msg('Anteil, der ins Echo geht.')),
};

/** Turns track slider values into an update_track operation; reverb and delay are sends. */
export function trackOperation(trackId: string, values: Record<string, PatchValue>): Operation {
  const { reverb, delay, ...fields } = values as Record<string, number>;
  const sends = { ...(reverb !== undefined ? { reverb } : {}), ...(delay !== undefined ? { delay } : {}) };
  return { op: 'update_track', trackId, ...fields, ...(Object.keys(sends).length ? { sends } : {}) };
}
