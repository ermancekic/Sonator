// Server-only input schemas. REST routes and MCP tools both parse with these inside the Store, so they share one
// validation layer. Ranges mirror PATCH_PARAMS (src/patch.ts); tests/engine.test.ts keeps the two in step.
import { z } from 'zod';
import { FILTER_TYPES, LFO_SHAPES, MAX_ARP_STEPS, WAVES } from './patch.js';

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/, 'Use 1-100 letters, digits, _ or -.');
const ref = z.string().min(1).max(100);
const name = z.string().trim().min(1).max(160);
const tags = z.array(z.string().max(80)).max(30);
const unit = z.number().min(0).max(1);
const seed = z.number().int().min(0).max(0xffffffff);
export const assetKind = z.enum(['sfx', 'music']);
export const profilePreset = z.enum(['chiptune-8bit', 'chiptune-16bit', 'synthwave', 'lofi', 'custom']);
export const sfxCategory = z.enum(['coin', 'laser', 'explosion', 'powerup', 'hit', 'jump', 'blip', 'click', 'alarm', 'random']);

// --- synth voice -----------------------------------------------------------------------------------------------------
const wave = z.enum(WAVES);
const osc = z.object({ wave, level: unit, semi: z.number().min(-48).max(48), detune: z.number().min(-100).max(100), duty: z.number().min(0.05).max(0.95) }).strict();
const adsr = z.object({ attack: z.number().min(0).max(5), decay: z.number().min(0.001).max(5), sustain: unit, release: z.number().min(0.001).max(10) }).strict();
export const patch = z.object({
  osc1: osc, osc2: osc, fm: z.number().min(0).max(12), amp: adsr,
  pitchEnv: z.object({ amount: z.number().min(-48).max(48), time: z.number().min(0.001).max(5) }).strict(),
  lfo: z.object({
    shape: z.enum(LFO_SHAPES), rate: z.number().min(0.05).max(40), delay: z.number().min(0).max(2),
    pitch: z.number().min(0).max(12), amp: unit, cutoff: z.number().min(0).max(48), duty: z.number().min(0).max(0.45),
  }).strict(),
  arp: z.object({ steps: z.array(z.number().min(-24).max(24)).max(MAX_ARP_STEPS), rate: z.number().min(1).max(60), loop: z.boolean() }).strict(),
  filter: z.object({
    type: z.enum(FILTER_TYPES), cutoff: z.number().min(20).max(20000), resonance: unit,
    envAmount: z.number().min(-96).max(96), keyTrack: unit, env: adsr,
  }).strict(),
  fx: z.object({ drive: unit, bits: z.number().int().min(1).max(16), downsample: z.number().int().min(1).max(64), chorus: unit }).strict(),
  gain: z.number().min(-60).max(12),
}).strict();
const patchValue = z.union([z.number(), z.string().max(40), z.boolean(), z.array(z.number()).max(MAX_ARP_STEPS)]);
const sends = z.object({ reverb: unit, delay: unit }).strict();
const reverb = z.object({ size: unit, damp: unit, level: unit }).strict();
const delay = z.object({ time: z.number().min(0.01).max(2), feedback: z.number().min(0).max(0.9), level: unit }).strict();
const master = z.object({ gain: z.number().min(-24).max(12), reverb, delay, limiter: z.boolean() }).strict();

// --- documents -------------------------------------------------------------------------------------------------------
const pitch = z.number().min(0).max(127);
const velocity = z.number().min(1).max(127);
const gain = z.number().min(-60).max(12);
const pan = z.number().min(-1).max(1);
const seconds = z.number().min(0).max(10);
const gate = z.number().min(0.001).max(10);
const sfxLayer = z.object({
  id, name, muted: z.boolean(), locked: z.boolean(), patch,
  pitch, start: seconds, length: gate, velocity, gain, pan, sends,
}).strict();
const sfxDocument = z.object({ kind: z.literal('sfx'), schemaVersion: z.literal(1), seed, layers: z.array(sfxLayer).min(1).max(8), master }).strict();

const tick = z.number().int().min(0);
const note = z.object({ start: tick, length: z.number().int().min(1), pitch: z.number().int().min(0).max(127), velocity: z.number().int().min(1).max(127) }).strict();
const bar = z.number().int().min(1).max(256);
const patternBars = z.number().int().min(1).max(16);
const pattern = z.object({ id, name, bars: patternBars, notes: z.array(note).max(2048) }).strict();
const clip = z.object({ bar, patternId: id }).strict();
const drumLane = z.object({
  id, name, midi: z.number().int().min(0).max(127), patch, pitch, length: gate, gain, pan, choke: id.optional(),
}).strict();
const kit = z.object({ lanes: z.array(drumLane).min(1).max(24) }).strict();
const trackBase = {
  id, name, volume: gain, pan, muted: z.boolean(), locked: z.boolean(), sends,
  patterns: z.array(pattern).max(64), clips: z.array(clip).max(256),
};
const track = z.discriminatedUnion('kind', [
  z.object({ ...trackBase, kind: z.literal('synth'), patch, polyphony: z.number().int().min(1).max(16) }).strict(),
  z.object({ ...trackBase, kind: z.literal('drums'), kit }).strict(),
]);
const timeSignature = z.tuple([z.number().int().min(1).max(12), z.union([z.literal(2), z.literal(4), z.literal(8), z.literal(16)])]);
const songKey = z.object({ tonic: z.string().regex(/^[A-G][#b]?$/, 'Use a note name such as C, F# or Bb.'), scale: z.string().min(1).max(30) }).strict();
const bpm = z.number().min(20).max(300);
const swing = z.number().min(0).max(0.6);
const barRange = z.object({ from: bar, to: bar }).strict();
const musicDocument = z.object({
  kind: z.literal('music'), schemaVersion: z.literal(1), seed, bpm, timeSignature, key: songKey, swing,
  bars: bar, loop: barRange.nullable(), tracks: z.array(track).max(16), master,
}).strict();
export const documentSchema = z.discriminatedUnion('kind', [sfxDocument, musicDocument]);

// --- projects --------------------------------------------------------------------------------------------------------
export const soundProfile = z.object({
  preset: profilePreset,
  sampleRate: z.union([z.literal(44100), z.literal(48000)]),
  loudness: z.object({ musicLufs: z.number().min(-40).max(-6), sfxPeakDb: z.number().min(-30).max(0) }).strict(),
  defaults: z.object({ bpm, key: songKey, timeSignature }).strict(),
  constraints: z.object({ allowedWaves: z.array(wave).min(1).max(WAVES.length).optional(), maxTracks: z.number().int().min(1).max(16).optional(), locked: z.boolean() }).strict(),
  bank: z.array(z.object({ name: id, patch }).strict()).max(64),
  direction: z.string().max(2000),
}).strict();
export const projectInput = z.object({ name, preset: profilePreset.optional() }).strict();
export const projectUpdate = z.object({ name: name.optional(), profile: soundProfile.optional() }).strict();
export const assetSearch = z.object({ projectId: ref, q: z.string().max(300).optional(), kind: z.union([assetKind, z.literal('')]).optional() }).strict();
export const assetUpdate = z.object({ name: name.optional(), tags: tags.optional() }).strict();
export const createAssetInput = z.object({
  projectId: ref, name, kind: assetKind, tags: tags.optional(),
  category: sfxCategory.optional(), seed: seed.optional(),
  layers: z.array(z.object({ id, name: name.optional(), preset: id.optional() }).strict()).min(1).max(8).optional(),
  bpm: bpm.optional(), key: songKey.optional(), timeSignature: timeSignature.optional(), bars: bar.optional(),
  tracks: z.array(z.object({ id, name: name.optional(), kind: z.enum(['synth', 'drums']).optional(), preset: id.optional(), kit: id.optional() }).strict()).min(1).max(16).optional(),
  sourceAssetId: ref.optional(), runId: ref.optional(),
}).strict();

// --- editing ---------------------------------------------------------------------------------------------------------
export const editScope = z.object({
  layerIds: z.array(id).max(8).optional(), trackIds: z.array(id).max(16).optional(), bars: barRange.optional(),
  allowStructureChanges: z.boolean().optional(), allowInstrumentChanges: z.boolean().optional(),
  allowMixChanges: z.boolean().optional(), allowSongSettings: z.boolean().optional(),
}).strict();
const target = { layerId: id.optional(), trackId: id.optional(), laneId: id.optional() };
const notation = z.string().min(1).max(4000);
export const operation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_master'), gain: master.shape.gain.optional(), reverb: reverb.partial().optional(), delay: delay.partial().optional(), limiter: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('set_instrument'), ...target, preset: id.optional(), patch: patch.optional(), kit: id.optional() }).strict(),
  z.object({ op: z.literal('patch_params'), ...target, params: z.record(z.string().max(40), patchValue) }).strict(),
  z.object({ op: z.literal('sfx_generate'), category: sfxCategory, seed: seed.optional() }).strict(),
  z.object({ op: z.literal('sfx_mutate'), amount: unit.optional(), seed: seed.optional(), layerIds: z.array(id).min(1).max(8).optional() }).strict(),
  z.object({
    op: z.literal('add_layer'), id, name: name.optional(), copyFrom: id.optional(), preset: id.optional(), patch: patch.optional(),
    pitch: pitch.optional(), start: seconds.optional(), length: gate.optional(), velocity: velocity.optional(), gain: gain.optional(), pan: pan.optional(),
  }).strict(),
  z.object({
    op: z.literal('update_layer'), layerId: id, name: name.optional(), muted: z.boolean().optional(), locked: z.boolean().optional(),
    pitch: pitch.optional(), start: seconds.optional(), length: gate.optional(), velocity: velocity.optional(), gain: gain.optional(), pan: pan.optional(),
    sends: sends.partial().optional(),
  }).strict(),
  z.object({ op: z.literal('remove_layer'), layerId: id }).strict(),
  z.object({
    op: z.literal('song_settings'), bpm: bpm.optional(), timeSignature: timeSignature.optional(), key: songKey.optional(), swing: swing.optional(),
    bars: bar.optional(), loop: barRange.nullable().optional(),
  }).strict(),
  z.object({
    op: z.literal('add_track'), id, name: name.optional(), kind: z.enum(['synth', 'drums']).optional(), copyFrom: id.optional(),
    preset: id.optional(), patch: patch.optional(), kit: id.optional(), index: z.number().int().min(0).max(16).optional(),
  }).strict(),
  z.object({
    op: z.literal('update_track'), trackId: id, name: name.optional(), volume: gain.optional(), pan: pan.optional(), muted: z.boolean().optional(),
    locked: z.boolean().optional(), sends: sends.partial().optional(), polyphony: z.number().int().min(1).max(16).optional(),
  }).strict(),
  z.object({ op: z.literal('remove_track'), trackId: id }).strict(),
  z.object({ op: z.literal('reorder_tracks'), trackIds: z.array(id).min(1).max(16) }).strict(),
  z.object({ op: z.literal('add_pattern'), trackId: id, id, name: name.optional(), bars: patternBars.optional(), copyFrom: id.optional() }).strict(),
  z.object({ op: z.literal('update_pattern'), trackId: id, patternId: id, name: name.optional(), bars: patternBars.optional() }).strict(),
  z.object({ op: z.literal('remove_pattern'), trackId: id, patternId: id }).strict(),
  z.object({ op: z.literal('arrange'), trackId: id, sequence: notation.optional(), clips: z.array(clip).max(256).optional(), from: bar.optional() }).strict(),
  z.object({
    op: z.literal('write_notes'), trackId: id, patternId: id, lines: z.array(notation).min(1).max(16),
    grid: z.number().int().optional(), mode: z.enum(['replace', 'merge']).optional(), fromBar: patternBars.optional(), velocity: z.number().int().min(1).max(127).optional(),
  }).strict(),
  z.object({
    op: z.literal('write_drums'), trackId: id, patternId: id, lanes: z.record(id, notation),
    grid: z.number().int().optional(), mode: z.enum(['replace', 'merge']).optional(), fromBar: patternBars.optional(),
  }).strict(),
  z.object({
    op: z.literal('edit_notes'), trackId: id, patternId: id,
    remove: z.array(z.object({ start: tick, pitch: z.number().int().min(0).max(127) }).strict()).max(2048).optional(), add: z.array(note).max(2048).optional(),
  }).strict(),
  z.object({
    op: z.literal('transform_notes'), trackId: id, patternId: id, bars: z.object({ from: patternBars, to: patternBars }).strict().optional(),
    transpose: z.number().int().min(-48).max(48).optional(), shift: z.number().int().optional(),
    velocityScale: z.number().min(0).max(4).optional(), velocityAdd: z.number().int().min(-126).max(126).optional(),
  }).strict(),
]);
export const applyRequest = z.object({
  expectedRevision: ref, requestId: ref, label: z.string().max(300).optional(), actor: z.enum(['human', 'agent']).optional(),
  runId: ref.optional(), editScope, operations: z.array(operation).min(1).max(512),
}).strict();
export const restoreInput = z.object({ revisionId: ref, expectedRevision: ref, requestId: ref, label: z.string().max(300).optional() }).strict();

// --- runs and import -------------------------------------------------------------------------------------------------
export const runInput = z.object({ projectId: ref, assetId: ref.optional(), prompt: z.string().trim().min(1).max(12000) }).strict();
export const reviewInput = z.object({
  revisionId: ref, observations: z.string().trim().min(1).max(6000),
  issues: z.array(z.string().max(1000)).max(30),
}).strict();
const timestamp = z.string().datetime();
export const soundRunImport = runInput.extend({
  id: ref, status: z.enum(['active', 'completed', 'needs_review', 'cancelled', 'interrupted']),
  reviews: z.array(reviewInput.extend({ createdAt: timestamp })).max(4),
  inspectedRevisionId: ref.optional(), inspectionErrors: z.number().int().min(0).optional(), batchCount: z.number().int().min(0).max(120),
  createdAt: timestamp, updatedAt: timestamp,
}).strict();
export const revisionImport = z.object({
  id: ref, assetId: ref, parentId: ref.nullable(), document: documentSchema,
  label: z.string().max(300), actor: z.enum(['human', 'agent', 'import']),
  runId: ref.optional(), operations: z.array(operation).max(512),
  validation: z.unknown().optional(), createdAt: timestamp,
}).strict();
export const projectBundle = z.object({
  kind: z.literal('sonator-project'), schemaVersion: z.literal(1),
  project: z.object({ id: ref, name, profile: soundProfile, createdAt: timestamp }).strict(),
  assets: z.array(z.object({
    id: ref, projectId: ref, name, kind: assetKind, tags, headRevisionId: ref, sourceAssetId: ref.optional(),
    info: z.unknown().optional(), createdAt: timestamp, updatedAt: timestamp,
  }).strict()).max(500),
  revisions: z.array(revisionImport).max(10000),
  runs: z.array(soundRunImport).max(10000).optional(),
}).strict();
