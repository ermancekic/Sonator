// Browser-safe building blocks shared by the sound-effect and music halves of the document engine.
import { SFX_MAX_SECONDS } from './dsp/render.js';
import { patchProblems } from './patch.js';
import { findInstrument } from './presets.js';
import type { AudioDiff, Issue, Master, Operation, Patch, SoundProfile } from './types.js';

export const MAX_OPERATIONS = 512;
export const MAX_LAYERS = 8;
export const LIMITS = {
  operationsPerBatch: MAX_OPERATIONS, sfxLayers: MAX_LAYERS, sfxSeconds: SFX_MAX_SECONDS,
  tracks: 16, patternsPerTrack: 64, patternBars: 16, songBars: 256, songMinutes: 10, notesPerPattern: 2048, voicesPerTrack: 16,
  batchesPerRun: 120, correctionRounds: 3,
};

/** What an edit needs to know about its project. */
export interface EngineContext { profile?: SoundProfile }

export function fail(code: string, message: string): never { throw new Error(`${code}: ${message}`); }
export function requireValue(condition: unknown, code: string, message: string): asserts condition {
  if (!condition) fail(code, message);
}
export const isIdentifier = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
export const isName = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 160;
export const inRange = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export const emptyDiff = (): AudioDiff => ({ content: [], instruments: [], mix: [], settings: [], structure: [] });
/** Copies the given keys from source to target where source defines them. */
export const assign = <T extends object>(target: T, source: Partial<T>, keys: (keyof T)[]) => {
  for (const key of keys) if (source[key] !== undefined) target[key] = source[key] as T[keyof T];
};
const defined = (values: object) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
export const merged = <T extends object>(target: T, changes: Partial<T> | undefined): T => changes ? { ...target, ...defined(changes) } : target;

/** A patch from a preset name (project bank first, then built-ins) or a complete patch; undefined when neither is given. */
export function resolvePatch(source: { preset?: string; patch?: Patch }, context: EngineContext): Patch | undefined {
  if (source.preset !== undefined && source.patch !== undefined) fail('INVALID_INSTRUMENT', 'Give either preset or patch, not both.');
  if (source.patch !== undefined) {
    const problems = patchProblems(source.patch);
    if (problems.length) fail('INVALID_PATCH', problems.slice(0, 6).join(' '));
    return structuredClone(source.patch);
  }
  if (source.preset !== undefined) {
    const patch = findInstrument(source.preset, context.profile?.bank);
    if (!patch) fail('UNKNOWN_PRESET', `There is no instrument named ${source.preset}. Use list_presets to see the names.`);
    return patch;
  }
  return undefined;
}

export const REVERB_TYPES = ['classic', 'hall'] as const;

/**
 * A master saved before the reverb type, the pre-delay and the clipper existed lacks them: fill them with the values
 * that keep its sound (classic reverb, no pre-delay, no clipping). Returns the same object when nothing was missing.
 */
export function normalizeMaster(master: Master): Master {
  if (master === null || typeof master !== 'object' || master.reverb === null || typeof master.reverb !== 'object') return master;
  if (master.clip !== undefined && master.reverb.type !== undefined && master.reverb.predelay !== undefined) return master;
  return { ...master, clip: master.clip ?? 0, reverb: { ...master.reverb, type: master.reverb.type ?? 'classic', predelay: master.reverb.predelay ?? 0 } };
}

export function masterProblems(master: Master): string[] {
  const problems: string[] = [];
  if (master === null || typeof master !== 'object') return ['master must be an object.'];
  if (!inRange(master.gain, -24, 12)) problems.push('master.gain must be between -24 and 12 dB.');
  for (const key of ['size', 'damp', 'level'] as const) if (!inRange(master.reverb?.[key], 0, 1)) problems.push(`master.reverb.${key} must be between 0 and 1.`);
  if (!REVERB_TYPES.includes(master.reverb?.type)) problems.push(`master.reverb.type must be one of ${REVERB_TYPES.join(', ')}.`);
  if (!inRange(master.reverb?.predelay, 0, 0.25)) problems.push('master.reverb.predelay must be between 0 and 0.25 seconds.');
  if (!inRange(master.clip, 0, 24)) problems.push('master.clip must be between 0 and 24 dB.');
  if (!inRange(master.delay?.time, 0.01, 2)) problems.push('master.delay.time must be between 0.01 and 2 seconds.');
  if (!inRange(master.delay?.feedback, 0, 0.9)) problems.push('master.delay.feedback must be between 0 and 0.9.');
  if (!inRange(master.delay?.level, 0, 1)) problems.push('master.delay.level must be between 0 and 1.');
  if (typeof master.limiter !== 'boolean') problems.push('master.limiter must be true or false.');
  return problems;
}

export function applyMasterChange(master: Master, change: Extract<Operation, { op: 'set_master' }>) {
  if (change.gain !== undefined) master.gain = change.gain;
  if (change.limiter !== undefined) master.limiter = change.limiter;
  if (change.clip !== undefined) master.clip = change.clip;
  master.reverb = merged(master.reverb, change.reverb);
  master.delay = merged(master.delay, change.delay);
}

/** Flags waveforms the project profile does not allow: an error when the profile is locked, a warning otherwise. */
export function profileIssues(patch: Patch, context: EngineContext, where: Pick<Issue, 'layerId' | 'trackId'>, label: string): Issue[] {
  const allowed = context.profile?.constraints.allowedWaves;
  if (!allowed) return [];
  const used = [patch.osc1, patch.osc2].filter((osc, index) => osc.level > 0 || (index === 1 && patch.fm > 0)).map(osc => osc.wave);
  const foreign = [...new Set(used.filter(wave => !allowed.includes(wave)))];
  if (!foreign.length) return [];
  return [{
    code: 'PROFILE_WAVE', severity: context.profile!.constraints.locked ? 'error' : 'warning', ...where,
    message: `${label} uses ${foreign.join(' and ')}, but the project profile allows only ${allowed.join(', ')}.`,
  }];
}
