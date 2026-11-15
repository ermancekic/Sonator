// Browser-safe document engine: create, validate, edit, diff and scope enforcement. The server commits edits with
// applyOperations; the editor previews them locally with previewOperations.
import { sfxSeconds, SFX_MAX_SECONDS } from './dsp/render.js';
import { mixSeed, createRng } from './dsp/math.js';
import { PATCH_PARAMS, mutatePatch, normalizePatch, patchProblems, withPatchParams } from './patch.js';
import { DEFAULT_MASTER, defaultLayer, generateSfx, SFX_CATEGORIES } from './presets.js';
import { applyMusicOperation, createMusicDocument, describeMusic, diffMusic, validateMusic } from './music.js';
import {
  applyMasterChange, assign, emptyDiff, fail, inRange, isIdentifier, isName, masterProblems, merged, normalizeMaster, profileIssues, requireValue,
  resolvePatch, same, MAX_LAYERS, MAX_OPERATIONS, type EngineContext,
} from './rules.js';
import type {
  AssetInfo, AudioDiff, AudioDocument, CreateAssetInput, EditScope, Issue, MusicDocument, Operation, SfxDocument, SfxLayer,
  ValidationReport,
} from './types.js';

export { LIMITS, MAX_LAYERS, MAX_OPERATIONS, fail, requireValue, emptyDiff, type EngineContext } from './rules.js';

const FULL_SCOPE: EditScope = { allowStructureChanges: true, allowInstrumentChanges: true, allowMixChanges: true, allowSongSettings: true };

// ---------------------------------------------------------------------------------------------------------------------
// Create and describe
// ---------------------------------------------------------------------------------------------------------------------

export function createDocument(input: Pick<CreateAssetInput, 'kind' | 'category' | 'seed' | 'layers' | 'bpm' | 'key' | 'timeSignature' | 'bars' | 'tracks'>, context: EngineContext = {}): AudioDocument {
  if (input.kind === 'music') return createMusicDocument(input, context);
  const seed = input.seed ?? 1;
  requireValue(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, 'INVALID_SEED', 'seed must be a whole number between 0 and 4294967295.');
  let layers: SfxLayer[];
  if (input.category) {
    requireValue(SFX_CATEGORIES.some(category => category.id === input.category), 'UNKNOWN_CATEGORY', `Unknown sound category ${input.category}.`);
    requireValue(!input.layers, 'INVALID_INPUT', 'Give either category or layers, not both.');
    layers = generateSfx(input.category, seed);
  } else {
    layers = (input.layers ?? [{ id: 'main', name: 'Main' }]).map(entry => {
      const created = defaultLayer(entry.id, entry.name ?? entry.id);
      const patch = resolvePatch({ preset: entry.preset }, context);
      return patch ? { ...created, patch } : created;
    });
  }
  const doc: SfxDocument = { kind: 'sfx', schemaVersion: 1, seed, layers, master: structuredClone(DEFAULT_MASTER) };
  const report = validateDocument(doc, context);
  if (!report.valid) fail('INVALID_DOCUMENT', report.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join(' '));
  return doc;
}

/**
 * Brings a document saved by an earlier version up to date: patches gain every parameter added since, with the
 * default that keeps their sound unchanged. Returns the same object when nothing was missing.
 */
export function migrateDocument<T extends AudioDocument>(doc: T): T {
  if (!doc || typeof doc !== 'object') return doc;
  const master = normalizeMaster(doc.master);
  if (master !== doc.master) return migrateDocument({ ...doc, master });
  if (doc.kind === 'sfx') {
    if (!Array.isArray(doc.layers) || doc.layers.every(layer => normalizePatch(layer.patch) === layer.patch)) return doc;
    return { ...doc, layers: doc.layers.map(layer => ({ ...layer, patch: normalizePatch(layer.patch) })) };
  }
  if (!Array.isArray(doc.tracks)) return doc;
  const stale = doc.tracks.some(track => track.kind === 'synth' ? normalizePatch(track.patch) !== track.patch : track.kit?.lanes?.some(lane => normalizePatch(lane.patch) !== lane.patch));
  if (!stale) return doc;
  return {
    ...doc,
    tracks: doc.tracks.map(track => track.kind === 'synth'
      ? { ...track, patch: normalizePatch(track.patch) }
      : { ...track, kit: { ...track.kit, lanes: track.kit.lanes.map(lane => ({ ...lane, patch: normalizePatch(lane.patch) })) } }),
  };
}

export function describeDocument(doc: AudioDocument): AssetInfo {
  if (doc.kind === 'music') return describeMusic(doc);
  return { durationSec: Math.round(sfxSeconds(doc) * 1000) / 1000, layers: doc.layers.length };
}

// ---------------------------------------------------------------------------------------------------------------------
// Validate
// ---------------------------------------------------------------------------------------------------------------------

function validateSfx(doc: SfxDocument, context: EngineContext): Issue[] {
  const issues: Issue[] = [];
  const error = (code: string, message: string, layerId?: string) => issues.push({ code, severity: 'error', message, ...(layerId ? { layerId } : {}) });
  if (!Number.isInteger(doc.seed) || doc.seed < 0 || doc.seed > 0xffffffff) error('INVALID_SEED', 'seed must be a whole number between 0 and 4294967295.');
  if (!Array.isArray(doc.layers) || doc.layers.length < 1 || doc.layers.length > MAX_LAYERS) {
    error('LAYER_COUNT', `A sound effect has 1 to ${MAX_LAYERS} layers.`);
    return issues;
  }
  const seen = new Set<string>();
  for (const layer of doc.layers) {
    if (!isIdentifier(layer.id)) { error('INVALID_ID', 'Layer IDs use 1-100 letters, digits, _ or -.'); continue; }
    if (seen.has(layer.id)) error('DUPLICATE_ID', `Layer ${layer.id} exists twice.`, layer.id);
    seen.add(layer.id);
    if (!isName(layer.name)) error('INVALID_NAME', `Layer ${layer.id} needs a name of at most 160 characters.`, layer.id);
    if (typeof layer.muted !== 'boolean' || typeof layer.locked !== 'boolean') error('INVALID_LAYER', `Layer ${layer.id}: muted and locked must be true or false.`, layer.id);
    if (!inRange(layer.pitch, 0, 127)) error('INVALID_LAYER', `Layer ${layer.id}: pitch must be a MIDI note between 0 and 127 (69 = A4).`, layer.id);
    if (!inRange(layer.start, 0, SFX_MAX_SECONDS)) error('INVALID_LAYER', `Layer ${layer.id}: start must be between 0 and ${SFX_MAX_SECONDS} seconds.`, layer.id);
    if (!inRange(layer.length, 0.001, SFX_MAX_SECONDS)) error('INVALID_LAYER', `Layer ${layer.id}: length must be between 0.001 and ${SFX_MAX_SECONDS} seconds.`, layer.id);
    if (!inRange(layer.velocity, 1, 127)) error('INVALID_LAYER', `Layer ${layer.id}: velocity must be between 1 and 127.`, layer.id);
    if (!inRange(layer.gain, -60, 12)) error('INVALID_LAYER', `Layer ${layer.id}: gain must be between -60 and 12 dB.`, layer.id);
    if (!inRange(layer.pan, -1, 1)) error('INVALID_LAYER', `Layer ${layer.id}: pan must be between -1 (left) and 1 (right).`, layer.id);
    if (!inRange(layer.sends?.reverb, 0, 1) || !inRange(layer.sends?.delay, 0, 1)) error('INVALID_LAYER', `Layer ${layer.id}: sends must be between 0 and 1.`, layer.id);
    const problems = patchProblems(layer.patch);
    if (problems.length) error('INVALID_PATCH', `Layer ${layer.id}: ${problems.slice(0, 4).join(' ')}`, layer.id);
    else issues.push(...profileIssues(layer.patch, context, { layerId: layer.id }, `Layer ${layer.id}`));
  }
  for (const problem of masterProblems(doc.master)) error('INVALID_MASTER', problem);
  if (doc.layers.every(layer => layer.muted)) issues.push({ code: 'EMPTY_ASSET', severity: 'warning', message: 'Every layer is muted, so the sound effect is silent.' });
  return issues;
}

export function validateDocument(doc: AudioDocument, context: EngineContext = {}): ValidationReport {
  const issues = doc.kind === 'music' ? validateMusic(doc, context) : validateSfx(doc, context);
  const valid = !issues.some(issue => issue.severity === 'error');
  // A broken document cannot be measured; report an empty summary instead of failing a second time.
  const info: AssetInfo = valid ? describeDocument(doc) : { durationSec: 0 };
  return { valid, issues, info };
}

// ---------------------------------------------------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------------------------------------------------

function requireLayer(doc: SfxDocument, layerId: unknown): SfxLayer {
  const layer = doc.layers.find(entry => entry.id === layerId);
  if (!layer) fail('UNKNOWN_LAYER', `Layer ${String(layerId)} does not exist. Layers: ${doc.layers.map(entry => entry.id).join(', ')}.`);
  return layer;
}
function applySfxOperation(doc: SfxDocument, operation: Operation, context: EngineContext) {
  switch (operation.op) {
    case 'set_master': applyMasterChange(doc.master, operation); return;
    case 'set_instrument': {
      const layer = requireLayer(doc, operation.layerId);
      const patch = resolvePatch(operation, context);
      requireValue(patch, 'INVALID_INSTRUMENT', 'set_instrument needs a preset name or a complete patch.');
      layer.patch = patch;
      return;
    }
    case 'patch_params': {
      const layer = requireLayer(doc, operation.layerId);
      layer.patch = withPatchParams(layer.patch, operation.params);
      return;
    }
    case 'sfx_generate': {
      const seed = operation.seed ?? doc.seed;
      requireValue(Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff, 'INVALID_SEED', 'seed must be a whole number between 0 and 4294967295.');
      requireValue(SFX_CATEGORIES.some(category => category.id === operation.category), 'UNKNOWN_CATEGORY', `Unknown sound category ${operation.category}.`);
      doc.seed = seed;
      doc.layers = generateSfx(operation.category, seed);
      return;
    }
    case 'sfx_mutate': {
      const amount = operation.amount ?? 0.15;
      requireValue(inRange(amount, 0, 1), 'INVALID_AMOUNT', 'amount must be between 0 and 1.');
      for (const path of operation.lock ?? []) requireValue(PATCH_PARAMS.some(spec => spec.path === path || spec.path.startsWith(`${path}.`)), 'PATCH_PARAM', `lock: ${path} is not a patch parameter or group (for example amp, pitchEnv.amount or osc1.duty).`);
      const seed = operation.seed ?? mixSeed(doc.seed, 0x5eed);
      const targets = operation.layerIds ? operation.layerIds.map(id => requireLayer(doc, id)) : doc.layers.filter(layer => !layer.locked);
      targets.forEach((layer, index) => { layer.patch = mutatePatch(layer.patch, amount, createRng(mixSeed(seed, index + 1)), operation.lock ?? []); });
      return;
    }
    case 'add_layer': {
      requireValue(isIdentifier(operation.id), 'INVALID_ID', 'Layer IDs use 1-100 letters, digits, _ or -.');
      requireValue(!doc.layers.some(layer => layer.id === operation.id), 'DUPLICATE_ID', `Layer ${operation.id} already exists.`);
      requireValue(doc.layers.length < MAX_LAYERS, 'LAYER_COUNT', `A sound effect has at most ${MAX_LAYERS} layers.`);
      const base = operation.copyFrom !== undefined ? structuredClone(requireLayer(doc, operation.copyFrom)) : defaultLayer(operation.id, operation.id);
      const patch = resolvePatch(operation, context);
      const layer: SfxLayer = { ...base, id: operation.id, name: operation.name ?? (operation.copyFrom !== undefined ? `${base.name} copy` : operation.id), locked: false, ...(patch ? { patch } : {}) };
      assign(layer, operation, ['pitch', 'start', 'length', 'velocity', 'gain', 'pan']);
      doc.layers.push(layer);
      return;
    }
    case 'update_layer': {
      const layer = requireLayer(doc, operation.layerId);
      const { sends, ...fields } = operation;
      assign(layer, fields, ['name', 'muted', 'locked', 'pitch', 'start', 'length', 'velocity', 'gain', 'pan']);
      layer.sends = merged(layer.sends, sends);
      return;
    }
    case 'remove_layer': {
      requireLayer(doc, operation.layerId);
      requireValue(doc.layers.length > 1, 'LAYER_COUNT', 'A sound effect needs at least one layer. Mute it or replace its sound instead.');
      doc.layers = doc.layers.filter(layer => layer.id !== operation.layerId);
      return;
    }
    default: fail('WRONG_KIND', `${operation.op} edits music; this asset is a sound effect.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Diff and scope
// ---------------------------------------------------------------------------------------------------------------------

function diffSfx(before: SfxDocument, after: SfxDocument): AudioDiff {
  const diff = emptyDiff();
  const old = new Map(before.layers.map(layer => [layer.id, layer]));
  const now = new Map(after.layers.map(layer => [layer.id, layer]));
  for (const layer of after.layers) {
    const previous = old.get(layer.id);
    if (!previous) { diff.structure.push(`layer ${layer.id} added`); continue; }
    if (previous.pitch !== layer.pitch || previous.start !== layer.start || previous.length !== layer.length || previous.velocity !== layer.velocity) {
      diff.content.push({ id: layer.id, notesAdded: 0, notesRemoved: 0 });
    }
    if (!same(previous.patch, layer.patch)) diff.instruments.push(layer.id);
    if (previous.gain !== layer.gain || previous.pan !== layer.pan || previous.muted !== layer.muted || !same(previous.sends, layer.sends)) diff.mix.push(layer.id);
    if (previous.name !== layer.name) diff.structure.push(`layer ${layer.id} renamed`);
    if (previous.locked !== layer.locked) diff.structure.push(`layer ${layer.id} ${layer.locked ? 'locked' : 'unlocked'}`);
  }
  for (const layer of before.layers) if (!now.has(layer.id)) diff.structure.push(`layer ${layer.id} removed`);
  if (before.seed !== after.seed) diff.settings.push('seed');
  if (!same(before.master, after.master)) diff.mix.push('master');
  return diff;
}

function enforceSfxScope(before: SfxDocument, diff: AudioDiff, scope: EditScope) {
  const writable = scope.layerIds ? new Set(scope.layerIds) : null;
  const locked = new Set(before.layers.filter(layer => layer.locked).map(layer => layer.id));
  const touched = [...diff.content.map(entry => entry.id), ...diff.instruments, ...diff.mix.filter(id => id !== 'master')];
  for (const id of touched) {
    if (locked.has(id)) fail('LAYER_LOCKED', `Layer ${id} is locked. Unlock it in its own batch first, or leave it out of the edit.`);
    if (writable && !writable.has(id)) fail('SCOPE_VIOLATION', `Layer ${id} is outside editScope.layerIds.`);
  }
  for (const entry of diff.structure) {
    const id = entry.split(' ')[1];
    if (entry.endsWith('removed') && locked.has(id)) fail('LAYER_LOCKED', `Layer ${id} is locked and cannot be removed.`);
  }
  if (diff.instruments.length && !scope.allowInstrumentChanges) fail('SCOPE_VIOLATION', 'Changing a patch needs editScope.allowInstrumentChanges.');
  if (diff.mix.length && !scope.allowMixChanges) fail('SCOPE_VIOLATION', 'Changing gain, pan, sends, mute or the master needs editScope.allowMixChanges.');
  if (diff.structure.length && !scope.allowStructureChanges) fail('SCOPE_VIOLATION', 'Adding, removing, renaming or locking layers needs editScope.allowStructureChanges.');
  if (diff.settings.length && !scope.allowStructureChanges) fail('SCOPE_VIOLATION', 'Changing the seed needs editScope.allowStructureChanges.');
}

function editDocument(original: AudioDocument, operations: Operation[], scope: EditScope, context: EngineContext, preview: boolean) {
  requireValue(Array.isArray(operations) && operations.length >= 1, 'NO_OPERATIONS', 'Give at least one operation.');
  requireValue(operations.length <= MAX_OPERATIONS, 'TOO_MANY_OPERATIONS', `At most ${MAX_OPERATIONS} operations per batch.`);
  const document = structuredClone(original);
  operations.forEach((operation, index) => {
    try {
      if (document.kind === 'music') applyMusicOperation(document, operation, context);
      else applySfxOperation(document, operation, context);
    } catch (error) {
      // Name the failing operation so a batch of many can be fixed without guessing.
      if (error instanceof Error && /^[A-Z_]+:/.test(error.message) && operations.length > 1) {
        const colon = error.message.indexOf(':');
        throw new Error(`${error.message.slice(0, colon)}: Operation ${index + 1} (${operation.op}):${error.message.slice(colon + 1)}`);
      }
      throw error;
    }
  });
  if (preview) return { document, diff: emptyDiff(), validation: { valid: true, issues: [], info: { durationSec: 0 } } as ValidationReport };
  const validation = validateDocument(document, context);
  if (!validation.valid) fail('INVALID_DOCUMENT', validation.issues.filter(issue => issue.severity === 'error').slice(0, 4).map(issue => issue.message).join(' '));
  let diff: AudioDiff;
  if (original.kind === 'music') diff = diffMusic(original, document as MusicDocument, scope);
  else { diff = diffSfx(original, document as SfxDocument); enforceSfxScope(original, diff, scope); }
  return { document, diff, validation };
}

/** Applies a batch atomically. Throws `CODE: message` when an operation, the result or the edit scope is invalid. */
export function applyOperations(original: AudioDocument, operations: Operation[], scope: EditScope = FULL_SCOPE, context: EngineContext = {}) {
  return editDocument(original, operations, scope, context, false);
}

/** The document after the operations, without scope checks or validation; for live previews while dragging. */
export function previewOperations(original: AudioDocument, operations: Operation[], context: EngineContext = {}): AudioDocument {
  return editDocument(original, operations, FULL_SCOPE, context, true).document;
}

export const fullScope = (): EditScope => ({ ...FULL_SCOPE });

/** The sound effect after sfx_mutate with this amount and seed, without storing it: for ranking candidates. */
export function mutatePatchDocument(doc: SfxDocument, amount: number, seed: number, lock: string[] = []): SfxDocument {
  return applyOperations(doc, [{ op: 'sfx_mutate', amount, seed, lock }]).document as SfxDocument;
}

/**
 * A sound between two sound effects: amount 0 is a, 1 is b. Layers pair up by position; numbers move between the two
 * values (times and frequencies on a log scale), choices switch at the half. A layer only one sound has fades in or out.
 */
export function morphDocuments(a: SfxDocument, b: SfxDocument, amount: number): SfxDocument {
  requireValue(inRange(amount, 0, 1), 'INVALID_AMOUNT', 'amount must be between 0 and 1.');
  const mix = (x: number, y: number, log = false) => log && x > 0 && y > 0 ? Math.exp(Math.log(x) + (Math.log(y) - Math.log(x)) * amount) : x + (y - x) * amount;
  const patchOf = (first: SfxLayer['patch'], second: SfxLayer['patch']) => {
    const next = structuredClone(amount < 0.5 ? first : second) as unknown as Record<string, unknown>;
    for (const spec of PATCH_PARAMS) {
      if (spec.kind !== 'number') continue;
      const keys = spec.path.split('.');
      const read = (patch: unknown) => keys.reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], patch) as number;
      let value = mix(read(first), read(second), spec.scale === 'log');
      if (spec.integer) value = Math.round(value);
      let node = next;
      for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
      node[keys.at(-1)!] = Math.min(spec.max!, Math.max(spec.min!, value));
    }
    return next as unknown as SfxLayer['patch'];
  };
  const count = Math.max(a.layers.length, b.layers.length);
  const layers: SfxLayer[] = [];
  for (let index = 0; index < count; index++) {
    const x = a.layers[index], y = b.layers[index];
    const only = x ?? y;
    if (!x || !y) {
      // Present in one sound only: its level follows the morph towards silence.
      const weight = x ? 1 - amount : amount;
      layers.push({ ...structuredClone(only), id: `${only.id}-${index}`, gain: Math.max(-60, only.gain + 20 * Math.log10(Math.max(1e-3, weight))) });
      continue;
    }
    layers.push({
      ...structuredClone(amount < 0.5 ? x : y), id: amount < 0.5 ? x.id : y.id,
      patch: patchOf(x.patch, y.patch),
      pitch: mix(x.pitch, y.pitch), start: mix(x.start, y.start), length: mix(x.length, y.length, true), velocity: Math.round(mix(x.velocity, y.velocity)),
      gain: mix(x.gain, y.gain), pan: mix(x.pan, y.pan), sends: { reverb: mix(x.sends.reverb, y.sends.reverb), delay: mix(x.sends.delay, y.sends.delay) },
    });
  }
  // IDs must stay unique after pairing.
  const seen = new Set<string>();
  for (const layer of layers) { let id = layer.id, n = 2; while (seen.has(id)) id = `${layer.id}-${n++}`; layer.id = id; seen.add(id); }
  const master = amount < 0.5 ? a.master : b.master;
  return { kind: 'sfx', schemaVersion: 1, seed: amount < 0.5 ? a.seed : b.seed, layers, master: { ...structuredClone(master), gain: mix(a.master.gain, b.master.gain) } };
}
