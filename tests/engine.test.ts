import { describe, expect, it } from 'vitest';
import * as schema from '../src/contracts.js';
import { applyOperations, createDocument, describeDocument, fullScope, previewOperations, validateDocument } from '../src/engine.js';
import { PATCH_PARAMS, defaultPatch, getPatchParam, paramLegend, patchDelta, patchProblems, withPatchParams } from '../src/patch.js';
import { INSTRUMENTS, PROFILE_PRESETS, presetCatalog } from '../src/presets.js';
import type { EditScope, Operation, SfxDocument, SoundProfile } from '../src/types.js';

const coin = () => createDocument({ kind: 'sfx', category: 'coin', seed: 7 }) as SfxDocument;
const two = () => createDocument({ kind: 'sfx', layers: [{ id: 'tone', name: 'Tone' }, { id: 'snap', name: 'Snap', preset: 'pluck' }] }) as SfxDocument;
const apply = (doc: SfxDocument, operations: Operation[], scope: EditScope = fullScope(), profile?: SoundProfile) =>
  applyOperations(doc, operations, scope, { profile }) as { document: SfxDocument; diff: ReturnType<typeof applyOperations>['diff']; validation: ReturnType<typeof applyOperations>['validation'] };

describe('documents', () => {
  it('creates sound effects from a generator, from layers and by default', () => {
    expect(coin().layers.length).toBeGreaterThanOrEqual(1);
    expect(coin()).toEqual(coin());
    const layered = two();
    expect(layered.layers.map(layer => layer.id)).toEqual(['tone', 'snap']);
    expect(layered.layers[1].patch).toEqual(INSTRUMENTS.find(instrument => instrument.name === 'pluck')!.patch);
    expect((createDocument({ kind: 'sfx' }) as SfxDocument).layers).toHaveLength(1);
    expect(() => createDocument({ kind: 'sfx', category: 'coin', layers: [{ id: 'a' }] })).toThrow(/INVALID_INPUT/);
    expect(() => createDocument({ kind: 'sfx', layers: [{ id: 'a', preset: 'nope' }] })).toThrow(/UNKNOWN_PRESET/);
    expect(() => createDocument({ kind: 'sfx', seed: -1 })).toThrow(/INVALID_SEED/);
  });
  it('describes and validates a document', () => {
    const doc = coin();
    const report = validateDocument(doc);
    expect(report.valid).toBe(true);
    expect(report.info).toEqual(describeDocument(doc));
    expect(report.info.durationSec).toBeGreaterThan(0.1);
    expect(report.info.layers).toBe(doc.layers.length);
  });
  it('rejects broken documents with a clear reason', () => {
    const cases: [(doc: SfxDocument) => void, string][] = [
      [doc => { doc.layers = []; }, 'LAYER_COUNT'],
      [doc => { doc.layers.push(structuredClone(doc.layers[0])); }, 'DUPLICATE_ID'],
      [doc => { doc.layers[0].id = 'bad id'; }, 'INVALID_ID'],
      [doc => { doc.layers[0].pitch = 200; }, 'INVALID_LAYER'],
      [doc => { doc.layers[0].length = 0; }, 'INVALID_LAYER'],
      [doc => { doc.layers[0].pan = 2; }, 'INVALID_LAYER'],
      [doc => { doc.layers[0].patch.amp.decay = -1; }, 'INVALID_PATCH'],
      [doc => { (doc.layers[0].patch as unknown as Record<string, unknown>).extra = 1; }, 'INVALID_PATCH'],
      [doc => { doc.master.delay.feedback = 1.5; }, 'INVALID_MASTER'],
      [doc => { doc.seed = 1.5; }, 'INVALID_SEED'],
    ];
    for (const [breakIt, code] of cases) {
      const doc = coin(); breakIt(doc);
      const report = validateDocument(doc);
      expect(report.valid, code).toBe(false);
      expect(report.issues.map(issue => issue.code), code).toContain(code);
    }
    const muted = coin(); muted.layers.forEach(layer => { layer.muted = true; });
    expect(validateDocument(muted)).toMatchObject({ valid: true, issues: [{ code: 'EMPTY_ASSET', severity: 'warning' }] });
  });
  it('applies the project profile: a warning when open, an error when locked', () => {
    const profile = structuredClone(PROFILE_PRESETS['chiptune-8bit']);
    const plain = () => createDocument({ kind: 'sfx', layers: [{ id: 'tone' }] }) as SfxDocument;
    const saw = plain(); saw.layers[0].patch.osc1.wave = 'saw';
    expect(validateDocument(saw, { profile })).toMatchObject({ valid: true, issues: [{ code: 'PROFILE_WAVE', severity: 'warning', layerId: 'tone' }] });
    profile.constraints.locked = true;
    expect(validateDocument(saw, { profile }).valid).toBe(false);
    expect(() => apply(plain(), [{ op: 'patch_params', layerId: 'tone', params: { 'osc1.wave': 'saw' } }], fullScope(), profile)).toThrow(/INVALID_DOCUMENT.*saw/);
    // An oscillator that is switched off does not count.
    const silentSaw = plain(); silentSaw.layers[0].patch.osc2.wave = 'saw';
    expect(validateDocument(silentSaw, { profile }).valid).toBe(true);
  });
  it('resolves instruments from the project bank before the built-ins', () => {
    const profile = structuredClone(PROFILE_PRESETS.custom);
    const own = defaultPatch(); own.gain = -20;
    profile.bank = [{ name: 'pluck', patch: own }, { name: 'house-bell', patch: own }];
    const { document } = apply(two(), [{ op: 'set_instrument', layerId: 'tone', preset: 'pluck' }, { op: 'add_layer', id: 'bell', preset: 'house-bell' }], fullScope(), profile);
    expect(document.layers[0].patch.gain).toBe(-20);
    expect(document.layers[2].patch.gain).toBe(-20);
  });
});

describe('patch parameters', () => {
  it('keeps the zod schema and the parameter table in step', () => {
    expect(schema.patch.safeParse(defaultPatch()).success).toBe(true);
    for (const spec of PATCH_PARAMS) {
      if (spec.kind !== 'number') continue;
      for (const [value, ok] of [[spec.min!, true], [spec.max!, true], [spec.min! - 1, false], [spec.max! + 1, false]] as const) {
        const patch = withValue(spec.path, value);
        expect(schema.patch.safeParse(patch).success, `${spec.path}=${value}`).toBe(ok);
        expect(patchProblems(patch).length === 0, `${spec.path}=${value}`).toBe(ok);
      }
    }
    expect(paramLegend()).toHaveLength(PATCH_PARAMS.length);
  });
  it('sets values by dotted path and names what is wrong', () => {
    const patch = withPatchParams(defaultPatch(), { 'amp.decay': 0.3, 'osc1.wave': 'saw', 'arp.steps': [0, 12], 'arp.loop': true, 'fx.bits': 8 });
    expect(patch.amp.decay).toBe(0.3); expect(patch.osc1.wave).toBe('saw'); expect(patch.arp).toMatchObject({ steps: [0, 12], loop: true });
    expect(getPatchParam(patch, 'fx.bits')).toBe(8);
    expect(patchDelta(patch)).toEqual({ 'amp.decay': 0.3, 'osc1.wave': 'saw', 'arp.steps': [0, 12], 'arp.loop': true, 'fx.bits': 8 });
    expect(patchDelta(defaultPatch())).toEqual({});
    expect(() => withPatchParams(defaultPatch(), { 'amp.decoy': 1 })).toThrow(/PATCH_PARAM: amp.decoy is not a patch parameter/);
    expect(() => withPatchParams(defaultPatch(), { 'amp.decay': 99 })).toThrow(/between 0.001 and 5 s/);
    expect(() => withPatchParams(defaultPatch(), { 'osc1.wave': 'sqare' })).toThrow(/one of sine, triangle/);
    expect(() => withPatchParams(defaultPatch(), { 'fx.bits': 7.5 })).toThrow(/whole number/);
    expect(() => withPatchParams(defaultPatch(), { 'arp.steps': [99] })).toThrow(/semitone offsets/);
  });
  it('lists every built-in in the catalog', () => {
    const catalog = presetCatalog();
    expect(Object.keys(catalog.profiles)).toEqual(['chiptune-8bit', 'chiptune-16bit', 'synthwave', 'lofi', 'techno', 'custom']);
    expect(catalog.instruments.length).toBe(INSTRUMENTS.length);
    expect(catalog.sfxCategories.map(category => category.id)).toContain('explosion');
    for (const profile of Object.values(catalog.profiles)) expect(schema.soundProfile.safeParse(profile).success, profile.preset).toBe(true);
  });
});
function withValue(path: string, value: number) {
  const patch = defaultPatch() as unknown as Record<string, unknown>;
  const keys = path.split('.');
  let node = patch;
  for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
  node[keys.at(-1)!] = value;
  return patch;
}

describe('operations', () => {
  it('edits layers, patches and the master in one atomic batch', () => {
    const { document, diff, validation } = apply(two(), [
      { op: 'patch_params', layerId: 'tone', params: { 'amp.decay': 0.4 } },
      { op: 'update_layer', layerId: 'tone', pitch: 72, length: 0.3, gain: -3, sends: { reverb: 0.2 } },
      { op: 'set_instrument', layerId: 'snap', preset: 'bell' },
      { op: 'add_layer', id: 'thump', name: 'Thump', preset: 'sub-bass', pitch: 36, start: 0.01 },
      { op: 'set_master', gain: -2, reverb: { level: 0.5 }, limiter: false },
    ]);
    expect(document.layers.map(layer => layer.id)).toEqual(['tone', 'snap', 'thump']);
    expect(document.layers[0]).toMatchObject({ pitch: 72, length: 0.3, gain: -3, sends: { reverb: 0.2, delay: 0 } });
    expect(document.layers[0].patch.amp.decay).toBe(0.4);
    expect(document.layers[2]).toMatchObject({ pitch: 36, start: 0.01, name: 'Thump' });
    expect(document.master).toMatchObject({ gain: -2, limiter: false, reverb: { level: 0.5, size: 0.5 } });
    expect(diff.content).toEqual([{ id: 'tone', notesAdded: 0, notesRemoved: 0 }]);
    expect(diff.instruments.sort()).toEqual(['snap', 'tone']);
    expect(diff.mix.sort()).toEqual(['master', 'tone']);
    expect(diff.structure).toEqual(['layer thump added']);
    expect(validation.valid).toBe(true);
    expect(validation.info.layers).toBe(3);
  });
  it('leaves the original untouched and fails as a whole', () => {
    const doc = two(); const before = structuredClone(doc);
    expect(() => apply(doc, [{ op: 'update_layer', layerId: 'tone', pitch: 80 }, { op: 'remove_layer', layerId: 'ghost' }])).toThrow(/UNKNOWN_LAYER: Operation 2 \(remove_layer\)/);
    expect(doc).toEqual(before);
    expect(() => apply(doc, [])).toThrow(/NO_OPERATIONS/);
    expect(() => apply(doc, [{ op: 'update_layer', layerId: 'tone', pitch: 500 }])).toThrow(/INVALID_DOCUMENT.*pitch/);
  });
  it('copies, removes and guards the last layer', () => {
    const copied = apply(two(), [{ op: 'add_layer', id: 'tone2', copyFrom: 'tone', pitch: 81 }]).document;
    expect(copied.layers[2]).toMatchObject({ id: 'tone2', name: 'Tone copy', pitch: 81 });
    expect(copied.layers[2].patch).toEqual(copied.layers[0].patch);
    expect(apply(copied, [{ op: 'remove_layer', layerId: 'tone2' }]).diff.structure).toEqual(['layer tone2 removed']);
    expect(() => apply(two(), [{ op: 'add_layer', id: 'tone' }])).toThrow(/DUPLICATE_ID/);
    const single = createDocument({ kind: 'sfx' }) as SfxDocument;
    expect(() => apply(single, [{ op: 'remove_layer', layerId: 'main' }])).toThrow(/LAYER_COUNT/);
    const many = Array.from({ length: 7 }, (_, index): Operation => ({ op: 'add_layer', id: `l${index}` }));
    expect(apply(single, many).document.layers).toHaveLength(8);
    expect(() => apply(single, [...many, { op: 'add_layer', id: 'one-too-many' }])).toThrow(/LAYER_COUNT/);
  });
  it('generates and mutates reproducibly', () => {
    const generated = apply(two(), [{ op: 'sfx_generate', category: 'laser', seed: 11 }]);
    expect(generated.document.seed).toBe(11);
    expect(generated.document.layers).toEqual((createDocument({ kind: 'sfx', category: 'laser', seed: 11 }) as SfxDocument).layers);
    expect(generated.diff.structure.length).toBeGreaterThan(0);
    const mutate = (seed: number) => apply(coin(), [{ op: 'sfx_mutate', amount: 0.2, seed }]).document;
    expect(mutate(3)).toEqual(mutate(3));
    expect(mutate(3)).not.toEqual(mutate(4));
    expect(mutate(3).layers.map(layer => layer.id)).toEqual(coin().layers.map(layer => layer.id));
    expect(apply(coin(), [{ op: 'sfx_mutate', amount: 0.2, seed: 3 }]).diff).toMatchObject({ content: [], structure: [] });
    expect(() => apply(coin(), [{ op: 'sfx_mutate', amount: 2 }])).toThrow(/INVALID_AMOUNT/);
  });
  it('rejects music operations on a sound effect', () => {
    expect(() => apply(two(), [{ op: 'song_settings', bpm: 120 }])).toThrow(/WRONG_KIND/);
  });
  it('previews without scope checks or validation', () => {
    const doc = two(); doc.layers[0].locked = true;
    const preview = previewOperations(doc, [{ op: 'update_layer', layerId: 'tone', pitch: 90 }]) as SfxDocument;
    expect(preview.layers[0].pitch).toBe(90);
    expect(doc.layers[0].pitch).toBe(69);
  });
});

describe('edit scope', () => {
  it('needs the matching permission for patches, mix and structure', () => {
    const doc = two();
    expect(() => apply(doc, [{ op: 'patch_params', layerId: 'tone', params: { 'amp.decay': 0.4 } }], {})).toThrow(/SCOPE_VIOLATION.*allowInstrumentChanges/);
    expect(() => apply(doc, [{ op: 'update_layer', layerId: 'tone', gain: -3 }], {})).toThrow(/SCOPE_VIOLATION.*allowMixChanges/);
    expect(() => apply(doc, [{ op: 'set_master', gain: -3 }], { allowInstrumentChanges: true })).toThrow(/allowMixChanges/);
    expect(() => apply(doc, [{ op: 'add_layer', id: 'x' }], { allowMixChanges: true })).toThrow(/allowStructureChanges/);
    expect(() => apply(doc, [{ op: 'update_layer', layerId: 'tone', name: 'New' }], {})).toThrow(/allowStructureChanges/);
    expect(() => apply(doc, [{ op: 'sfx_generate', category: 'coin', seed: 9 }], { allowInstrumentChanges: true, allowMixChanges: true })).toThrow(/allowStructureChanges/);
    // Timing and pitch of a layer are its content: no flag needed, only the layer scope.
    expect(apply(doc, [{ op: 'update_layer', layerId: 'tone', pitch: 72 }], {}).document.layers[0].pitch).toBe(72);
  });
  it('protects layers outside layerIds and locked layers', () => {
    const doc = two();
    expect(() => apply(doc, [{ op: 'update_layer', layerId: 'snap', pitch: 72 }], { layerIds: ['tone'] })).toThrow(/SCOPE_VIOLATION: Layer snap is outside editScope.layerIds/);
    expect(() => apply(doc, [{ op: 'sfx_mutate', seed: 1 }], { layerIds: ['tone'], allowInstrumentChanges: true })).toThrow(/Layer snap is outside/);
    expect(apply(doc, [{ op: 'sfx_mutate', seed: 1, layerIds: ['tone'] }], { layerIds: ['tone'], allowInstrumentChanges: true }).diff.instruments).toEqual(['tone']);
    const locked = apply(doc, [{ op: 'update_layer', layerId: 'snap', locked: true }]).document;
    expect(() => apply(locked, [{ op: 'update_layer', layerId: 'snap', pitch: 72 }])).toThrow(/LAYER_LOCKED/);
    expect(() => apply(locked, [{ op: 'patch_params', layerId: 'snap', params: { gain: -9 } }])).toThrow(/LAYER_LOCKED/);
    expect(() => apply(locked, [{ op: 'remove_layer', layerId: 'snap' }])).toThrow(/LAYER_LOCKED/);
    expect(() => apply(locked, [{ op: 'sfx_generate', category: 'coin', seed: 1 }])).toThrow(/LAYER_LOCKED/);
    // Mutating everything skips locked layers instead of failing.
    expect(apply(locked, [{ op: 'sfx_mutate', seed: 1 }]).diff.instruments).toEqual(['tone']);
    expect(apply(locked, [{ op: 'update_layer', layerId: 'snap', locked: false }]).document.layers[1].locked).toBe(false);
  });
  it('reports no change as an empty diff', () => {
    const { diff } = apply(two(), [{ op: 'update_layer', layerId: 'tone', pitch: 69 }], {});
    expect(diff).toEqual({ content: [], instruments: [], mix: [], settings: [], structure: [] });
  });
});

describe('contracts', () => {
  it('accepts every operation shape the engine understands and rejects unknown fields', () => {
    const operations: Operation[] = [
      { op: 'set_master', gain: -1, delay: { time: 0.3 } },
      { op: 'set_instrument', layerId: 'a', preset: 'bell' },
      { op: 'patch_params', layerId: 'a', params: { 'amp.decay': 0.2, 'osc1.wave': 'saw', 'arp.steps': [0, 7], 'arp.loop': true } },
      { op: 'sfx_generate', category: 'hit', seed: 4 },
      { op: 'sfx_mutate', amount: 0.1, layerIds: ['a'] },
      { op: 'add_layer', id: 'b', copyFrom: 'a' },
      { op: 'update_layer', layerId: 'a', muted: true, sends: { delay: 0.3 } },
      { op: 'remove_layer', layerId: 'b' },
    ];
    for (const operation of operations) expect(schema.operation.safeParse(operation).success, operation.op).toBe(true);
    expect(schema.operation.safeParse({ op: 'update_layer', layerId: 'a', volume: 1 }).success).toBe(false);
    expect(schema.operation.safeParse({ op: 'paint', layerId: 'a' }).success).toBe(false);
    expect(schema.applyRequest.safeParse({ expectedRevision: 'r', requestId: 'q', editScope: {}, operations: [] }).success).toBe(false);
    expect(schema.documentSchema.safeParse(coin()).success).toBe(true);
  });
});
