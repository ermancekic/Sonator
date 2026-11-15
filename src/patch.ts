// Browser-safe. The parameter table is the single source for validation, patch_params, sfx_mutate, the editor's
// sliders and list_presets.
import { createRng, mixSeed } from './dsp/math.js';
import type { Adsr, Osc, Patch, PatchValue } from './types.js';

export const WAVES = ['sine', 'triangle', 'saw', 'square', 'noise', 'pink', 'lfsr', 'table', 'sample'] as const;
export const LFO_SHAPES = ['sine', 'triangle', 'square', 'random'] as const;
export const FILTER_TYPES = ['off', 'lp', 'hp', 'bp'] as const;
export const DRIVE_TYPES = ['soft', 'tube', 'hard', 'fold'] as const;
export const BODY_MATERIALS = ['wood', 'metal', 'glass', 'skin', 'tube', 'string'] as const;
export const MAX_UNISON = 7;
export const MAX_ARP_STEPS = 8;
export const MAX_TABLE_STEPS = 64;
export const MAX_SEQ_STEPS = 32;

export interface ParamSpec {
  path: string;
  group: 'osc1' | 'osc2' | 'unison' | 'amp' | 'pitch' | 'lfo' | 'filter' | 'body' | 'fx' | 'out' | 'seq' | 'vary';
  /** steps: a list of numbers between min and max with at most maxLength entries; text: an ID or empty. */
  kind: 'number' | 'enum' | 'boolean' | 'steps' | 'text';
  default: PatchValue;
  min?: number;
  max?: number;
  maxLength?: number;
  /** log sliders and log mutation for times and frequencies */
  scale?: 'lin' | 'log';
  /** whole numbers only */
  integer?: boolean;
  /** The value that switches the stage off; a mutation leaves a parameter resting there alone. */
  off?: number;
  unit?: string;
  options?: readonly string[];
  description: string;
}

const num = (path: string, group: ParamSpec['group'], min: number, max: number, def: number, unit: string, description: string, extra: Partial<ParamSpec> = {}): ParamSpec =>
  ({ path, group, kind: 'number', min, max, default: def, unit, description, scale: 'lin', ...extra });
const steps = (path: string, group: ParamSpec['group'], min: number, max: number, maxLength: number, description: string): ParamSpec =>
  ({ path, group, kind: 'steps', default: [], min, max, maxLength, description });
const oscParams = (id: 'osc1' | 'osc2', level: number): ParamSpec[] => [
  { path: `${id}.wave`, group: id, kind: 'enum', default: id === 'osc1' ? 'square' : 'sine', options: WAVES, description: 'Waveform. noise = white, pink = softer noise, lfsr = chip noise whose colour follows the note, table = the single-cycle wave in table, sample = the project sample named in sample.' },
  num(`${id}.level`, id, 0, 1, level, '', 'Oscillator level; 0 turns it off.'),
  num(`${id}.semi`, id, -48, 48, 0, 'st', 'Transpose in semitones.'),
  num(`${id}.detune`, id, -100, 100, 0, 'ct', 'Fine tune in cents.'),
  num(`${id}.duty`, id, 0.05, 0.95, 0.5, '', 'Pulse width of the square wave; 0.5 is a symmetric square, 0.125 and 0.25 are the classic chip pulses.'),
  steps(`${id}.table`, id, -1, 1, MAX_TABLE_STEPS, `Single-cycle waveform for wave table: 2-${MAX_TABLE_STEPS} levels between -1 and 1, played stepwise like a chip wavetable (32 steps is classic).`),
  { path: `${id}.sample`, group: id, kind: 'text', default: '', description: 'ID of a project sample for wave sample (see import_sample and list_samples).' },
];
const adsrParams = (prefix: string, group: ParamSpec['group'], d: Adsr, what: string): ParamSpec[] => [
  num(`${prefix}.attack`, group, 0, 5, d.attack, 's', `${what} attack time.`, { scale: 'log' }),
  num(`${prefix}.decay`, group, 0.001, 5, d.decay, 's', `${what} decay time down to the sustain level.`, { scale: 'log' }),
  num(`${prefix}.sustain`, group, 0, 1, d.sustain, '', `${what} sustain level while the note is held.`),
  num(`${prefix}.release`, group, 0.001, 10, d.release, 's', `${what} release time after the note ends.`, { scale: 'log' }),
];

export const PATCH_PARAMS: readonly ParamSpec[] = [
  ...oscParams('osc1', 0.8),
  ...oscParams('osc2', 0),
  num('fm', 'osc2', 0, 12, 0, '', 'Phase modulation of osc1 by osc2 (bells, metallic and growling tones). Works even when osc2.level is 0.'),
  ...adsrParams('amp', 'amp', { attack: 0.002, decay: 0.12, sustain: 0.6, release: 0.12 }, 'Volume'),
  num('pitchEnv.amount', 'pitch', -48, 48, 0, 'st', 'Pitch offset at note start that moves to pitchEnv.target: positive falls to the note (laser, kick), negative rises to it (jump).'),
  num('pitchEnv.time', 'pitch', 0.001, 5, 0.1, 's', 'How long the pitch envelope takes.', { scale: 'log' }),
  num('pitchEnv.target', 'pitch', -48, 48, 0, 'st', 'Pitch offset the envelope ends on: 0 lands on the note; amount 0 with target 12 sweeps up an octave and stays there.'),
  num('pitchEnv.curve', 'pitch', 0.25, 4, 2, '', 'Shape of the pitch move: 2 eases out (fast, then slow), 1 is a straight slide, below 1 starts slowly and accelerates (sfxr delta slide).'),
  num('pitchEnv.repeat', 'pitch', 0, 30, 0, 'Hz', 'Restarts the pitch envelope this often per second (sfxr repeat: sirens, ratchets, rising chirps); 0 is off.'),
  num('glide', 'pitch', 0, 2, 0.08, 's', 'Portamento time for notes written as glides (~C4): the pitch slides in from the previous note.', { scale: 'log' }),
  { path: 'arp.steps', group: 'pitch', kind: 'steps', default: [], min: -24, max: 24, maxLength: MAX_ARP_STEPS, description: `Chip arpeggio: up to ${MAX_ARP_STEPS} semitone offsets (-24..24) stepped at arp.rate. [0, 12] is the coin jump.` },
  num('arp.rate', 'pitch', 1, 60, 12, 'Hz', 'Arpeggio steps per second.', { scale: 'log' }),
  { path: 'arp.loop', group: 'pitch', kind: 'boolean', default: false, description: 'Repeat the steps; otherwise the last step is held.' },
  { path: 'lfo.shape', group: 'lfo', kind: 'enum', default: 'sine', options: LFO_SHAPES, description: 'LFO waveform; random is sample-and-hold.' },
  num('lfo.rate', 'lfo', 0.05, 40, 5, 'Hz', 'LFO speed.', { scale: 'log' }),
  num('lfo.delay', 'lfo', 0, 2, 0, 's', 'Time before the LFO fades in.'),
  num('lfo.pitch', 'lfo', 0, 12, 0, 'st', 'Vibrato depth.'),
  num('lfo.amp', 'lfo', 0, 1, 0, '', 'Tremolo depth.'),
  num('lfo.cutoff', 'lfo', 0, 48, 0, 'st', 'Filter wobble depth.'),
  num('lfo.duty', 'lfo', 0, 0.45, 0, '', 'Pulse-width modulation depth.'),
  { path: 'filter.type', group: 'filter', kind: 'enum', default: 'off', options: FILTER_TYPES, description: 'lp removes highs, hp removes lows, bp keeps a band.' },
  num('filter.cutoff', 'filter', 20, 20000, 8000, 'Hz', 'Filter frequency.', { scale: 'log' }),
  num('filter.resonance', 'filter', 0, 1, 0.1, '', 'Emphasis at the cutoff.'),
  num('filter.envAmount', 'filter', -96, 96, 0, 'st', 'How far the filter envelope moves the cutoff.'),
  num('filter.keyTrack', 'filter', 0, 1, 0, '', 'How much the cutoff follows the played note.'),
  ...adsrParams('filter.env', 'filter', { attack: 0.002, decay: 0.2, sustain: 0, release: 0.2 }, 'Filter envelope'),
  num('fx.drive', 'fx', 0, 1, 0, '', 'Saturation and distortion. It also raises the level, the more the quieter the note (about +10 dB at 0.2, up to +22 dB at 1): lower amp or the track volume to match.'),
  num('fx.bits', 'fx', 1, 16, 16, 'bit', 'Bit depth; 16 is off, 4-8 is crunchy.', { integer: true }),
  num('fx.downsample', 'fx', 1, 64, 1, 'x', 'Sample-rate reduction; 1 is off.', { integer: true }),
  num('fx.chorus', 'fx', 0, 1, 0, '', 'Stereo chorus amount.'),
  num('fx.phaser', 'fx', 0, 1, 0, '', 'Phaser depth: a sweeping notch that adds motion (the sfxr phaser, jet sweeps).'),
  num('fx.phaserRate', 'fx', 0.05, 10, 0.5, 'Hz', 'Phaser sweep speed.', { scale: 'log' }),
  steps('seq.volume', 'seq', 0, 1, MAX_SEQ_STEPS, 'Volume macro: levels 0..1 stepped at seq.rate like a tracker volume envelope; [1, 0.8, 0.6, 0.5] decays in steps.'),
  steps('seq.pitch', 'seq', -24, 24, MAX_SEQ_STEPS, 'Pitch macro: semitone offsets (fractions allowed) stepped at seq.rate, for chip bends and drum pitch drops.'),
  steps('seq.duty', 'seq', 0.05, 0.95, MAX_SEQ_STEPS, 'Duty macro: pulse widths stepped at seq.rate; cycling 0.125, 0.25, 0.5 gives the NES timbre shifts.'),
  num('seq.rate', 'seq', 1, 120, 60, 'Hz', 'Steps per second of the macros (60 is the classic frame rate).', { scale: 'log' }),
  num('seq.loop', 'seq', -1, 31, -1, '', 'Macro step the sequences loop back to while the note is held; -1 holds the last step.', { integer: true }),
  num('seq.release', 'seq', -1, 31, -1, '', 'Macro step the sequences jump to when the note ends; -1 keeps going.', { integer: true }),
  num('gain', 'out', -60, 12, -6, 'dB', 'Output level of the patch.'),
  // Added later; they follow the first set so that mutations of the older parameters draw the same numbers as before.
  num('unison.voices', 'unison', 1, MAX_UNISON, 1, '', 'Stacked, detuned copies of every tonal oscillator (sine, triangle, saw, square, table); 1 is off, 5-7 is the supersaw, 2-3 thickens a bass. Copies start at seeded phases and the sum keeps its loudness.', { integer: true }),
  num('unison.detune', 'unison', 0, 100, 25, 'ct', 'How far the outer unison copies sit from the note in cents: 10-20 is thick, 25-40 the wide rave lead, above 50 sour.'),
  num('filter.velocity', 'filter', 0, 48, 0, 'st', 'How much darker soft notes are: the cutoff drops by up to this many semitones at the softest velocity, as hit instruments do.'),
  { path: 'fx.driveType', group: 'fx', kind: 'enum', default: 'soft', options: DRIVE_TYPES, description: 'Character of fx.drive: soft is the plain tanh saturation, tube is asymmetric and warm (even harmonics), hard clips flat (the distorted techno kick), fold folds the wave back (metallic, screaming). All but soft are oversampled, so they stay clean in the highs.' },
  num('fx.tone', 'fx', 200, 20000, 20000, 'Hz', 'Low-pass after drive and bit reduction; 20000 is off. 3-6 kHz takes the fizz off a distorted sound, 100-200 Hz leaves only the rumble.', { scale: 'log', off: 20000 }),
  { path: 'body.material', group: 'body', kind: 'enum', default: 'wood', options: BODY_MATERIALS, description: 'What the resonating body is made of: wood is dull and short, metal dense and clanging, glass a clear ping, skin a drum head, tube hollow (odd harmonics), string harmonic.' },
  num('body.mix', 'body', 0, 1, 0, '', 'Share of the resonating body in the sound; 0 is off, 1 leaves only the ringing body. The voice excites it, so a short noise burst or click becomes a knock, clang or ping.'),
  num('body.freq', 'body', 20, 8000, 220, 'Hz', 'Lowest partial of the body.', { scale: 'log' }),
  num('body.decay', 'body', 0.01, 5, 0.3, 's', 'How long the lowest partial rings (to -60 dB); upper partials die sooner, the more the duller the material.', { scale: 'log' }),
  num('body.tone', 'body', 0, 1, 0.5, '', 'How strongly the upper partials sound: 0 is mostly the fundamental, 1 bright and full.'),
  num('body.keyTrack', 'body', 0, 1, 0, '', 'How far body.freq follows the most recent note (1 = in tune with it, as a string or bar; 0 = a fixed box). It follows one note at a time, so chords share one body.'),
  num('vary.pitch', 'vary', 0, 50, 0, 'ct', 'Random detune from note to note in cents; 3-8 is a played instrument.'),
  num('vary.level', 'vary', 0, 12, 0, 'dB', 'Random drop in level from note to note in dB; notes never get louder than written.'),
  num('vary.tone', 'vary', 0, 24, 0, 'st', 'Random change of the filter cutoff from note to note in semitones (needs a filter).'),
  num('vary.time', 'vary', 0, 0.5, 0, '', 'Random stretch of decay and release from note to note; 0.5 is up to 41% longer or 29% shorter.'),
  num('vary.phase', 'vary', 0, 1, 0, '', 'How far into its cycle each note may start; 0 starts every note identically, 1 anywhere.'),
];
const SPECS = new Map(PATCH_PARAMS.map(spec => [spec.path, spec]));
/** How many parameters the first set has; the ones after it were added later. */
const FIRST_SET = PATCH_PARAMS.findIndex(spec => spec.path === 'gain') + 1;
export const paramSpec = (path: string) => SPECS.get(path);

type Node = Record<string, unknown>;
function getAt(root: unknown, path: string): unknown {
  let cursor = root;
  for (const key of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Node)[key];
  }
  return cursor;
}
function setAt(root: Node, path: string, value: unknown) {
  const keys = path.split('.');
  let cursor = root;
  for (const key of keys.slice(0, -1)) cursor = (cursor[key] ??= {}) as Node;
  cursor[keys.at(-1)!] = value;
}

export function defaultPatch(): Patch {
  const patch = {} as Node;
  for (const spec of PATCH_PARAMS) setAt(patch, spec.path, Array.isArray(spec.default) ? [...spec.default] : spec.default);
  return patch as unknown as Patch;
}
export const getPatchParam = (patch: Patch, path: string) => getAt(patch, path) as PatchValue | undefined;

/** Returns why a value is not acceptable for a parameter, or null. */
export function paramProblem(spec: ParamSpec, value: unknown): string | null {
  if (spec.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return `${spec.path} must be a number.`;
    if (value < spec.min! || value > spec.max!) return `${spec.path} must be between ${spec.min} and ${spec.max}${spec.unit ? ` ${spec.unit}` : ''}.`;
    if (spec.integer && !Number.isInteger(value)) return `${spec.path} must be a whole number.`;
    return null;
  }
  if (spec.kind === 'enum') return typeof value === 'string' && spec.options!.includes(value) ? null : `${spec.path} must be one of ${spec.options!.join(', ')}.`;
  if (spec.kind === 'boolean') return typeof value === 'boolean' ? null : `${spec.path} must be true or false.`;
  if (spec.kind === 'text') return typeof value === 'string' && /^[a-zA-Z0-9_-]{0,100}$/.test(value) ? null : `${spec.path} must be an ID (letters, digits, _ or -) or empty.`;
  if (!Array.isArray(value) || value.length > spec.maxLength! || value.some(step => typeof step !== 'number' || !Number.isFinite(step) || step < spec.min! || step > spec.max!)) {
    return spec.path === 'arp.steps'
      ? `${spec.path} must be up to ${MAX_ARP_STEPS} semitone offsets between -24 and 24.`
      : `${spec.path} must be a list of up to ${spec.maxLength} numbers between ${spec.min} and ${spec.max}.`;
  }
  return null;
}

/** Every problem of a complete patch; an empty list means it is valid. Unknown keys are reported too. */
export function patchProblems(patch: unknown): string[] {
  if (patch === null || typeof patch !== 'object') return ['patch must be an object.'];
  const problems: string[] = [];
  for (const spec of PATCH_PARAMS) {
    const value = getAt(patch, spec.path);
    if (value === undefined) problems.push(`${spec.path} is missing.`);
    else { const problem = paramProblem(spec, value); if (problem) problems.push(problem); }
  }
  const walk = (node: unknown, prefix: string) => {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) return;
    for (const [key, value] of Object.entries(node)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (SPECS.has(path)) continue;
      if (value !== null && typeof value === 'object' && !Array.isArray(value) && PATCH_PARAMS.some(spec => spec.path.startsWith(`${path}.`))) walk(value, path);
      else problems.push(`${path} is not a patch parameter.`);
    }
  };
  walk(patch, '');
  return problems;
}

/**
 * A patch saved before parameters were added lacks them: fill every missing parameter with its default, so older
 * documents keep rendering exactly as before. Values that are present are left alone, valid or not.
 */
export function normalizePatch<T>(patch: T): T {
  if (patch === null || typeof patch !== 'object') return patch;
  let copy: Node | null = null;
  for (const spec of PATCH_PARAMS) {
    if (getAt(patch, spec.path) !== undefined) continue;
    copy ??= structuredClone(patch) as unknown as Node;
    setAt(copy, spec.path, Array.isArray(spec.default) ? [...spec.default] : spec.default);
  }
  return (copy ?? patch) as T;
}

/** Applies dotted-path values to a copy of the patch. Throws PATCH_PARAM with the first problem. */
export function withPatchParams(patch: Patch, params: Record<string, unknown>): Patch {
  const next = structuredClone(patch) as unknown as Node;
  for (const [path, value] of Object.entries(params)) {
    const spec = SPECS.get(path);
    if (!spec) throw new Error(`PATCH_PARAM: ${path} is not a patch parameter. Parameters: ${PATCH_PARAMS.map(p => p.path).join(', ')}.`);
    const problem = paramProblem(spec, value);
    if (problem) throw new Error(`PATCH_PARAM: ${problem}`);
    setAt(next, path, Array.isArray(value) ? [...value] : value);
  }
  return next as unknown as Patch;
}

type DeepPartial<T> = { [K in keyof T]?: T[K] extends number[] ? number[] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
/** Builds a complete patch from defaults plus overrides; used by presets and generators. Out-of-range numbers are clamped. */
export function makePatch(overrides: DeepPartial<Patch> = {}): Patch {
  const patch = defaultPatch() as unknown as Node;
  for (const spec of PATCH_PARAMS) {
    const value = getAt(overrides, spec.path);
    if (value === undefined) continue;
    if (spec.kind === 'number' && typeof value === 'number') {
      const clamped = Math.min(spec.max!, Math.max(spec.min!, value));
      setAt(patch, spec.path, spec.integer ? Math.round(clamped) : clamped);
    } else if (!paramProblem(spec, value)) setAt(patch, spec.path, Array.isArray(value) ? [...value] : value);
  }
  return patch as unknown as Patch;
}

/**
 * Nudges every continuous parameter by up to amount (0..1) of its range; enums, switches, step lists and the
 * parameters named in lock stay. A locked group ("amp", "pitchEnv") keeps all of its parameters.
 */
export function mutatePatch(patch: Patch, amount: number, random: () => number, lock: readonly string[] = []): Patch {
  const next = structuredClone(patch) as unknown as Node;
  const locked = (path: string) => lock.some(entry => path === entry || path.startsWith(`${entry}.`));
  // Parameters added after the first set draw from a stream of their own, seeded by what the first set drew: a sound
  // made before they existed mutates exactly as it did, and the caller's generator advances as it always has.
  let later: (() => number) | null = null, trace = FIRST_SET;
  for (const [index, spec] of PATCH_PARAMS.entries()) {
    if (spec.kind !== 'number' || spec.integer) continue;
    let draw: number;
    if (index < FIRST_SET) { draw = random(); trace = mixSeed(trace, Math.floor(draw * 0x7fffffff)); }
    else draw = (later ??= createRng(trace))();
    // A locked parameter still draws its number, so locking one does not change how the others move.
    if (locked(spec.path)) continue;
    const value = getAt(patch, spec.path) as number;
    const min = spec.min!, max = spec.max!;
    const offset = (draw * 2 - 1) * amount;
    if (value === spec.off) continue;
    let mutated: number;
    if (spec.scale === 'log') {
      const floor = Math.max(min, 1e-4);
      const span = Math.log(max / floor);
      mutated = Math.max(floor, value) * Math.exp(offset * span * 0.5);
    } else {
      // Parameters resting at an end (a level of 0, no drive) stay there, so a mutation keeps the character of a sound.
      if (value === min || value === max) continue;
      mutated = value + offset * (max - min) * 0.5;
    }
    setAt(next, spec.path, Math.min(max, Math.max(min, mutated)));
  }
  return next as unknown as Patch;
}

/** The parameters of a patch that differ from the defaults, as dotted paths: the compact form patch_params accepts. */
export function patchDelta(patch: Patch): Record<string, PatchValue> {
  const delta: Record<string, PatchValue> = {};
  for (const spec of PATCH_PARAMS) {
    const value = getAt(patch, spec.path) as PatchValue;
    if (JSON.stringify(value) !== JSON.stringify(spec.default)) delta[spec.path] = value;
  }
  return delta;
}

/** One line per parameter for tool descriptions and get_workflow. */
export const paramLegend = () => PATCH_PARAMS.map(spec =>
  spec.kind === 'number' ? `${spec.path} ${spec.min}..${spec.max}${spec.unit ? ` ${spec.unit}` : ''}`
    : spec.kind === 'enum' ? `${spec.path} ${spec.options!.join('|')}`
      : spec.kind === 'boolean' ? `${spec.path} true|false`
        : spec.kind === 'text' ? `${spec.path} sample ID or ""` : `${spec.path} [${spec.min}..${spec.max}] up to ${spec.maxLength}`);

/** White and pink noise and the chip LFSR: the note only colours them, they carry no musical pitch. */
export const isNoise = (osc: Osc) => osc.wave === 'noise' || osc.wave === 'pink' || osc.wave === 'lfsr';
/**
 * A patch sounds a musical pitch when at least one audible oscillator plays a tonal wave. Pure noise patches (rain,
 * crackle, risers, chip noise) are textures: their notes say nothing about harmony, key or clashes.
 */
export const hasPitch = (patch: Pick<Patch, 'osc1' | 'osc2'>) => [patch.osc1, patch.osc2].some(osc => osc.level > 0 && !isNoise(osc));
