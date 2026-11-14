import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { decodeWav } from '../src/wav.js';
import { readOggInfo } from '../src/encode.js';
import type { AnalysisReport, ApplyRequest, ApplyResult, Asset, AssetDetail, McpStatus, PresetCatalog, Project, Revision, RevisionSummary, SoundRun } from '../src/types.js';
import { call, callError, closeAll, mcpHeaders, open, rpc, setup, type ToolResult } from './helpers.js';

afterEach(closeAll);

const edit = (detail: AssetDetail, requestId = 'edit-1', pitch = 72): ApplyRequest => ({
  expectedRevision: detail.revision.id, requestId, editScope: {},
  operations: [{ op: 'update_layer', layerId: detail.revision.document.kind === 'sfx' ? detail.revision.document.layers[0].id : 'x', pitch }],
});

describe('local REST editing', () => {
  it('creates projects and sound effects and serves presets', async () => {
    const app = await open();
    const { project, detail } = await setup(app);
    expect(project.profile.preset).toBe('chiptune-16bit');
    expect(detail.asset).toMatchObject({ kind: 'sfx', name: 'Pickup', projectId: project.id });
    expect(detail.asset.info.durationSec).toBeGreaterThan(0.1);
    expect(detail.revision).toMatchObject({ parentId: null, actor: 'human', label: 'Asset created' });
    const presets = (await app.inject('/api/presets')).json<PresetCatalog>();
    expect(presets.sfxCategories.length).toBeGreaterThan(5);
    expect(presets.profiles.synthwave.defaults.bpm).toBe(100);
    expect((await app.inject(`/api/assets?projectId=${project.id}&kind=sfx&q=pick`)).json<Asset[]>()).toHaveLength(1);
    expect((await app.inject(`/api/assets?projectId=${project.id}&kind=music`)).json<Asset[]>()).toHaveLength(0);
    expect((await app.inject('/api/assets')).statusCode).toBe(400);
    const bad = await app.inject({ method: 'POST', url: '/api/assets', payload: { projectId: project.id, name: 'X', kind: 'sfx', width: 8 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('INVALID_INPUT');
  });
  it('edits with optimistic concurrency and replays identical requests', async () => {
    const app = await open();
    const { detail } = await setup(app);
    const url = `/api/assets/${detail.asset.id}/operations`;
    const first = await app.inject({ method: 'POST', url, payload: edit(detail) });
    expect(first.statusCode, first.body).toBe(200);
    const result = first.json<ApplyResult>();
    expect(result.revision.parentId).toBe(detail.revision.id);
    expect(result.diff.content).toHaveLength(1);
    expect(result.asset.headRevisionId).toBe(result.revision.id);
    // The same request again returns the stored result without a new revision.
    const replay = await app.inject({ method: 'POST', url, payload: edit(detail) });
    expect(replay.json<ApplyResult>().revision.id).toBe(result.revision.id);
    expect((await app.inject(`${`/api/assets/${detail.asset.id}`}/revisions?summary=true`)).json<RevisionSummary[]>()).toHaveLength(2);
    const reused = await app.inject({ method: 'POST', url, payload: edit(detail, 'edit-1', 80) });
    expect(reused.statusCode).toBe(409);
    expect(reused.json().error.code).toBe('IDEMPOTENCY_CONFLICT');
    const stale = await app.inject({ method: 'POST', url, payload: edit(detail, 'edit-2') });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.code).toBe('REVISION_CONFLICT');
    const scoped = await app.inject({ method: 'POST', url, payload: { ...edit({ ...detail, revision: result.revision }, 'edit-3'), operations: [{ op: 'set_master', gain: -3 }] } });
    expect(scoped.statusCode).toBe(400);
    expect(scoped.json().error.code).toBe('SCOPE_VIOLATION');
  });
  it('restores, creates variants and lists revisions newest first', async () => {
    const app = await open();
    const { detail } = await setup(app);
    const base = `/api/assets/${detail.asset.id}`;
    const edited = (await app.inject({ method: 'POST', url: `${base}/operations`, payload: edit(detail) })).json<ApplyResult>();
    const restored = (await app.inject({ method: 'POST', url: `${base}/restore`, payload: { revisionId: detail.revision.id, expectedRevision: edited.revision.id, requestId: 'undo-1' } })).json<AssetDetail>();
    expect(restored.revision.document).toEqual(detail.revision.document);
    expect(restored.revision).toMatchObject({ parentId: edited.revision.id, label: 'Restored: Asset created', operations: [] });
    const summaries = (await app.inject(`${base}/revisions?summary=true`)).json<RevisionSummary[]>();
    expect(summaries.map(summary => summary.id)).toEqual([restored.revision.id, edited.revision.id, detail.revision.id]);
    expect((await app.inject(`${base}/revisions/${edited.revision.id}`)).json<Revision>().operations).toHaveLength(1);
    const variant = (await app.inject({ method: 'POST', url: `${base}/variant`, payload: { name: 'Pickup B' } })).json<AssetDetail>();
    expect(variant.asset).toMatchObject({ name: 'Pickup B', sourceAssetId: detail.asset.id, kind: 'sfx' });
    expect(variant.revision.document).toEqual(restored.revision.document);
    const renamed = (await app.inject({ method: 'PATCH', url: base, payload: { name: 'Coin', tags: ['pickup', 'ui'] } })).json<Asset>();
    expect(renamed).toMatchObject({ name: 'Coin', tags: ['pickup', 'ui'], headRevisionId: restored.revision.id });
  });
  it('renders thumbnail, audio, analysis and exports of a revision', async () => {
    const app = await open();
    const { detail } = await setup(app);
    const base = `/api/assets/${detail.asset.id}`;
    const thumbnail = await app.inject(`${base}/thumbnail?revisionId=${detail.revision.id}`);
    expect(thumbnail.headers['content-type']).toBe('image/png');
    // Revalidated by an ETag that also covers samples and loudness targets: an unchanged view costs a 304.
    expect(thumbnail.headers['cache-control']).toBe('no-cache');
    const again = await app.inject({ url: `${base}/thumbnail?revisionId=${detail.revision.id}`, headers: { 'if-none-match': String(thumbnail.headers.etag) } });
    expect(again.statusCode).toBe(304);
    expect(PNG.sync.read(thumbnail.rawPayload)).toMatchObject({ width: 240, height: 80 });
    const audio = await app.inject(`${base}/audio`);
    expect(audio.headers['content-type']).toBe('audio/wav');
    const wav = decodeWav(audio.rawPayload);
    expect(wav).toMatchObject({ sampleRate: 44100, channels: 2, bitDepth: 16 });
    expect(Math.abs(wav.frames / 44100 - detail.asset.info.durationSec)).toBeLessThan(0.002);
    const analysis = (await app.inject(`${base}/analysis`)).json<AnalysisReport>();
    expect(analysis.valid).toBe(true);
    expect(analysis.sfx!.pitch.endHz!).toBeGreaterThan(analysis.sfx!.pitch.startHz!);
    expect(PNG.sync.read((await app.inject(`${base}/inspect.png`)).rawPayload)).toMatchObject({ width: 1000, height: 600 });
    const exported = await app.inject(`${base}/export?format=wav&bitDepth=24&channels=1&sampleRate=48000`);
    expect(exported.headers['content-disposition']).toBe('attachment; filename="Pickup.wav"');
    expect(decodeWav(exported.rawPayload)).toMatchObject({ sampleRate: 48000, channels: 1, bitDepth: 24 });
    const ogg = await app.inject(`${base}/export?format=ogg&channels=1&quality=3`);
    expect(ogg.headers['content-type']).toBe('audio/ogg');
    expect(ogg.headers['content-disposition']).toBe('attachment; filename="Pickup.ogg"');
    expect(readOggInfo(ogg.rawPayload)).toMatchObject({ channels: 1, sampleRate: 44100, frames: wav.frames });
    expect((await app.inject(`${base}/export?format=midi`)).json().error.code).toBe('WRONG_KIND');
    const json = await app.inject(`${base}/export?format=json`);
    expect(json.headers['content-disposition']).toBe('attachment; filename="Pickup.sonator.json"');
    expect(json.json()).toMatchObject({ kind: 'sonator-project', assets: [{ id: detail.asset.id }] });
    expect((await app.inject(`${base}/export?format=mp3`)).statusCode).toBe(400);
  });
  it('stores an empty song and still serves its card', async () => {
    const app = await open();
    const { project } = await setup(app);
    const song = await app.inject({ method: 'POST', url: '/api/assets', payload: { projectId: project.id, name: 'Theme', kind: 'music', bpm: 96 } });
    expect(song.statusCode, song.body).toBe(200);
    expect(song.json<AssetDetail>().asset.info).toMatchObject({ bpm: 96, bars: 8, tracks: 0 });
    const thumbnail = await app.inject(`/api/assets/${song.json<AssetDetail>().asset.id}/thumbnail`);
    expect(thumbnail.statusCode).toBe(200);
    expect(PNG.sync.read(thumbnail.rawPayload).width).toBe(240);
  });
  it('deletes assets and projects and returns safe errors for removed content', async () => {
    const app = await open();
    const { project, detail } = await setup(app);
    expect((await app.inject({ method: 'DELETE', url: `/api/assets/${detail.asset.id}` })).json()).toEqual({ id: detail.asset.id, projectId: project.id });
    const gone = await app.inject(`/api/assets/${detail.asset.id}`);
    expect(gone.statusCode).toBe(404);
    expect(gone.json().error).toMatchObject({ code: 'NOT_FOUND' });
    expect((await app.inject({ method: 'DELETE', url: `/api/projects/${project.id}` })).statusCode).toBe(200);
    expect((await app.inject('/api/projects')).json()).toEqual([]);
  });
  it('exports and imports a project with fresh IDs', async () => {
    const app = await open();
    const { project, detail } = await setup(app);
    await app.inject({ method: 'POST', url: `/api/assets/${detail.asset.id}/operations`, payload: edit(detail) });
    const bundle = (await app.inject(`/api/projects/${project.id}/export`)).json();
    const imported = await app.inject({ method: 'POST', url: '/api/projects/import', payload: { project: bundle } });
    expect(imported.statusCode, imported.body).toBe(200);
    const copy = imported.json<Project>();
    expect(copy).toMatchObject({ name: 'Game audio (Import)' });
    expect(copy.id).not.toBe(project.id);
    const assets = (await app.inject(`/api/assets?projectId=${copy.id}`)).json<Asset[]>();
    expect(assets).toHaveLength(1);
    expect(assets[0].id).not.toBe(detail.asset.id);
    expect((await app.inject(`/api/assets/${assets[0].id}/revisions?summary=true`)).json()).toHaveLength(2);
    const broken = structuredClone(bundle); broken.assets[0].headRevisionId = 'rev_missing';
    expect((await app.inject({ method: 'POST', url: '/api/projects/import', payload: { project: broken } })).json().error.code).toBe('INVALID_IMPORT');
  });
  it('updates the sound profile and refuses foreign hosts and origins', async () => {
    const app = await open();
    const { project } = await setup(app);
    const profile = { ...project.profile, sampleRate: 48000, direction: 'Dark and heavy.' };
    const updated = await app.inject({ method: 'PATCH', url: `/api/projects/${project.id}`, payload: { profile } });
    expect(updated.json<Project>().profile).toMatchObject({ sampleRate: 48000, direction: 'Dark and heavy.' });
    expect((await app.inject({ method: 'PATCH', url: `/api/projects/${project.id}`, payload: { profile: { ...profile, sampleRate: 22050 } } })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/projects', headers: { host: 'evil.example' } })).json().error.code).toBe('HOST_DENIED');
    expect((await app.inject({ url: '/api/projects', headers: { origin: 'https://evil.example' } })).json().error.code).toBe('ORIGIN_DENIED');
    expect((await app.inject({ url: '/api/projects', headers: { origin: 'http://127.0.0.1:4318' } })).statusCode).toBe(200);
    expect((await app.inject('/api/health')).json()).toMatchObject({ ok: true, name: 'Sonator' });
  });
});

describe('MCP', () => {
  it('lists the tools and serves workflow, guide and presets', async () => {
    const app = await open();
    const init = await rpc<{ serverInfo: { name: string }; instructions: string }>(app, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    expect(init.serverInfo.name).toBe('sonator');
    expect(init.instructions).toContain('cannot hear');
    const { tools } = await rpc<{ tools: { name: string; annotations: { readOnlyHint: boolean } }[] }>(app, 'tools/list', {});
    expect(tools.map(tool => tool.name).sort()).toEqual([
      'apply_mix_preset', 'apply_operations', 'balance_mix', 'cancel_run', 'create_asset', 'create_project', 'create_variant', 'create_variant_set', 'export_asset', 'export_sprite',
      'find_assets', 'find_idioms', 'finish_run', 'get_asset', 'get_feedback', 'get_run', 'get_workflow', 'import_midi', 'import_sample', 'inspect_asset', 'list_presets',
      'list_projects', 'list_revisions', 'list_runs', 'list_samples', 'listen', 'morph_assets', 'normalize_loudness', 'read_notes', 'read_score', 'record_review',
      'resolve_feedback', 'restore_revision', 'resume_run', 'save_idiom', 'sfx_search', 'start_run', 'update_asset', 'update_project', 'update_sample', 'validate_asset',
    ]);
    expect(tools.find(tool => tool.name === 'listen')!.annotations).toMatchObject({ openWorldHint: true });
    expect(tools.find(tool => tool.name === 'get_asset')!.annotations.readOnlyHint).toBe(true);
    expect(tools.find(tool => tool.name === 'apply_operations')!.annotations.readOnlyHint).toBe(false);
    const workflow = await call<{ workflow: string; soundGuide: { version: string; text: string }; patchParameters: string[]; presets: { sfxCategories: string[] } }>(app, 'get_workflow');
    expect(workflow.workflow).toContain('# Sound Artist');
    expect(workflow.soundGuide.version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
    expect(workflow.soundGuide.text).toContain(`Version ${workflow.soundGuide.version}`);
    expect(workflow.patchParameters).toContain('amp.decay 0.001..5 s');
    expect(workflow.presets.sfxCategories).toContain('coin');
    const { resources } = await rpc<{ resources: { uri: string }[] }>(app, 'resources/list', {});
    expect(resources.map(resource => resource.uri).sort()).toEqual(['sonator://sound-guide', 'sonator://workflow']);
    const guide = await rpc<{ contents: { text: string }[] }>(app, 'resources/read', { uri: 'sonator://sound-guide' });
    expect(guide.contents[0].text).toContain('Review checklist');
    const bell = await call<{ patch: { fm: number }; params: Record<string, unknown>; parameters: unknown[] }>(app, 'list_presets', { name: 'bell' });
    expect(bell.patch.fm).toBe(2.4);
    expect(bell.params.fm).toBe(2.4);
    expect(bell.parameters.length).toBeGreaterThan(30);
    // Kits name the lanes their drum notation uses.
    const catalog = await call<{ kits: { name: string; lanes: string[] }[] }>(app, 'list_presets', {});
    expect(catalog.kits.find(kit => kit.name === 'electro')!.lanes).toEqual(expect.arrayContaining(['kick', 'snare', 'hat']));
    expect((await callError(app, 'list_presets', { name: 'nope' })).code).toBe('UNKNOWN_PRESET');
  });

  it('runs a complete sound task: create, edit, inspect, review, finish, export', async () => {
    const app = await open();
    const project = await call<Project>(app, 'create_project', { name: 'Platformer', preset: 'chiptune-8bit' });
    const run = await call<SoundRun & { soundGuide: { version: string } }>(app, 'start_run', { projectId: project.id, prompt: 'A coin pickup sound.' });
    expect(run.status).toBe('active');
    expect(run.soundGuide.version).toBeTruthy();
    const created = await call<{ asset: Asset; revision: { id: string; document: { layers: { id: string; params: Record<string, unknown>; patch?: unknown }[] } } }>(app, 'create_asset', { projectId: project.id, name: 'Coin', kind: 'sfx', category: 'coin', seed: 3, runId: run.id });
    const assetId = created.asset.id; const layerId = created.revision.document.layers[0].id;
    // Summaries carry the compact parameter form, not the full patch.
    expect(created.revision.document.layers[0].patch).toBeUndefined();
    expect(Object.keys(created.revision.document.layers[0].params)).toContain('arp.steps');

    // Finishing needs an inspection and a review of exactly the current revision.
    expect((await callError(app, 'finish_run', { runId: run.id, status: 'completed' })).code).toBe('REVIEW_REQUIRED');
    expect((await callError(app, 'record_review', { runId: run.id, revisionId: created.revision.id, observations: 'x', issues: [] })).code).toBe('INSPECTION_REQUIRED');

    const applied = await call<{ revisionId: string; parentId: string; diff: { instruments: string[]; content: unknown[] }; info: { durationSec: number }; validation: { valid: boolean } }>(app, 'apply_operations', {
      assetId, expectedRevision: created.revision.id, requestId: 'shape-1', runId: run.id,
      editScope: { layerIds: [layerId], allowInstrumentChanges: true },
      operations: [{ op: 'patch_params', layerId, params: { 'amp.decay': 0.5 } }, { op: 'update_layer', layerId, length: 0.6 }],
    });
    expect(applied.parentId).toBe(created.revision.id);
    expect(applied.diff.instruments).toEqual([layerId]);
    expect(applied.validation.valid).toBe(true);
    expect((await call<{ revision: { actor: string; runId: string } }>(app, 'get_asset', { assetId })).revision).toMatchObject({ actor: 'agent', runId: run.id });

    const inspected = await rpc<ToolResult>(app, 'tools/call', { name: 'inspect_asset', arguments: { assetId, runId: run.id, compareTo: created.revision.id } });
    expect(inspected.isError).toBeFalsy();
    expect(inspected.content.map(item => item.type)).toEqual(['image', 'text']);
    const png = PNG.sync.read(Buffer.from(inspected.content[0].data!, 'base64'));
    expect([png.width, png.height]).toEqual([1000, 600]);
    const summary = inspected.structuredContent as { revisionId: string; analysis: AnalysisReport; comparedTo: string; note: string };
    expect(summary.revisionId).toBe(applied.revisionId);
    expect(summary.analysis.valid).toBe(true);
    expect(summary.analysis.sfx!.pitch.startHz).toBeGreaterThan(800);
    expect(summary.analysis.delta!.durationSec[1]).toBeGreaterThan(summary.analysis.delta!.durationSec[0]);
    expect(summary.note).toContain('Nobody has listened');
    expect(JSON.parse(inspected.content[1].text!)).toEqual(summary);

    const reviewed = await call<SoundRun>(app, 'record_review', { runId: run.id, revisionId: applied.revisionId, observations: 'Envelope: 0.6 s, instant attack. Pitch rises a fifth. Level -2 dBFS.', issues: [] });
    expect(reviewed.reviews).toHaveLength(1);
    const finished = await call<SoundRun>(app, 'finish_run', { runId: run.id, status: 'completed' });
    expect(finished.status).toBe('completed');
    expect((await callError(app, 'apply_operations', { assetId, expectedRevision: applied.revisionId, requestId: 'late', runId: run.id, editScope: {}, operations: [{ op: 'update_layer', layerId, pitch: 80 }] })).code).toBe('RUN_INACTIVE');

    const dir = mkdtempSync(join(tmpdir(), 'sonator-export-'));
    try {
      const exported = await call<{ path: string; files: { path: string; bytes: number }[]; downloadUrl: string }>(app, 'export_asset', { assetId, outputDir: dir, fileName: 'coin_pickup' });
      expect(exported.path).toBe(join(dir, 'coin_pickup.wav'));
      const wav = decodeWav(readFileSync(exported.path));
      expect(wav.sampleRate).toBe(44100);
      expect(Math.abs(wav.frames / 44100 - summary.analysis.durationSec)).toBeLessThan(0.002);
      expect(exported.downloadUrl).toContain(`/api/assets/${assetId}/export?format=wav`);
      const json = await call<{ path: string }>(app, 'export_asset', { assetId, format: 'json', outputDir: dir });
      expect(existsSync(join(dir, 'Coin.sonator.json'))).toBe(true);
      expect(json.path).toBe(join(dir, 'Coin.sonator.json'));
      expect((await callError(app, 'export_asset', { assetId, outputDir: 'relative/dir' })).code).toBe('INVALID_PATH');
    } finally {
      // Guard the cleanup: only ever remove the temporary folder this test created.
      if (dir.startsWith(tmpdir()) && dir.includes('sonator-export-')) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('invalidates the inspection on every edit and blocks completion on technical errors', async () => {
    const app = await open();
    const { project, detail } = await setup(app);
    const assetId = detail.asset.id; const layers = detail.revision.document.kind === 'sfx' ? detail.revision.document.layers.map(layer => layer.id) : [];
    const run = await call<SoundRun>(app, 'start_run', { projectId: project.id, assetId, prompt: 'Make it quieter.' });
    await call(app, 'inspect_asset', { assetId, runId: run.id });
    expect((await call<SoundRun>(app, 'get_run', { runId: run.id })).inspectedRevisionId).toBe(detail.revision.id);
    const muted = await call<{ revisionId: string }>(app, 'apply_operations', {
      assetId, expectedRevision: detail.revision.id, requestId: 'mute', runId: run.id, editScope: { allowMixChanges: true },
      operations: layers.map(layerId => ({ op: 'update_layer', layerId, muted: true })),
    });
    const afterEdit = await call<SoundRun>(app, 'get_run', { runId: run.id });
    expect(afterEdit.inspectedRevisionId).toBeUndefined();
    expect(afterEdit.batchCount).toBe(1);
    // Inspecting an old revision does not count for the run.
    expect((await callError(app, 'inspect_asset', { assetId, runId: run.id, revisionId: detail.revision.id })).code).toBe('REVISION_CONFLICT');
    const silent = await call<{ analysis: AnalysisReport }>(app, 'inspect_asset', { assetId, runId: run.id });
    expect(silent.analysis.valid).toBe(false);
    expect(silent.analysis.issues.map(issue => issue.code)).toContain('SILENT');
    await call(app, 'record_review', { runId: run.id, revisionId: muted.revisionId, observations: 'Silent after muting.', issues: [] });
    expect((await callError(app, 'finish_run', { runId: run.id, status: 'completed' })).code).toBe('NEEDS_REVIEW');
    expect((await call<SoundRun>(app, 'finish_run', { runId: run.id, status: 'needs_review' })).status).toBe('needs_review');
    const audio = await call<{ audio: { valid: boolean; issues: { code: string }[] }; structure: { valid: boolean } }>(app, 'validate_asset', { assetId });
    expect(audio.structure.valid).toBe(true);
    expect(audio.audio.valid).toBe(false);
    const listed = await call<{ total: number; runs: { id: string; status: string; reviews: number }[] }>(app, 'list_runs', { projectId: project.id, status: 'needs_review' });
    expect(listed).toMatchObject({ total: 1, runs: [{ id: run.id, reviews: 1 }] });
  });

  it('enforces the edit scope, locked layers and unknown input through MCP', async () => {
    const app = await open();
    const { detail } = await setup(app, { layers: [{ id: 'tone', name: 'Tone' }, { id: 'snap', name: 'Snap' }] });
    const base = { assetId: detail.asset.id, expectedRevision: detail.revision.id };
    const scope = await callError(app, 'apply_operations', { ...base, requestId: 'a', editScope: { layerIds: ['tone'] }, operations: [{ op: 'update_layer', layerId: 'snap', pitch: 50 }] });
    expect(scope).toMatchObject({ code: 'SCOPE_VIOLATION', status: 400 });
    expect((await callError(app, 'apply_operations', { ...base, requestId: 'b', editScope: {}, operations: [{ op: 'patch_params', layerId: 'tone', params: { 'amp.dekay': 1 } }] })).code).toBe('PATCH_PARAM');
    const unknown = await rpc<ToolResult & { isError: boolean }>(app, 'tools/call', { name: 'apply_operations', arguments: { ...base, requestId: 'c', editScope: {}, operations: [{ op: 'paint', layerId: 'tone' }] } });
    expect(unknown.isError).toBe(true);
    // Nothing was saved by the failed batches.
    expect((await call<{ revisions: unknown[] }>(app, 'list_revisions', { assetId: detail.asset.id })).revisions).toHaveLength(1);
    const full = await call<{ revision: { document: { layers: { patch: { gain: number } }[] } }; diff: unknown }>(app, 'apply_operations', { ...base, requestId: 'd', response: 'full', editScope: { allowStructureChanges: true }, operations: [{ op: 'update_layer', layerId: 'snap', locked: true }] });
    expect(full.revision.document.layers[0].patch).toBeUndefined();
    const withPatches = await call<{ revision: { id: string; document: { layers: { patch: { gain: number } }[] } } }>(app, 'get_asset', { assetId: detail.asset.id, includePatches: true });
    expect(withPatches.revision.document.layers[0].patch.gain).toBe(-6);
    expect((await callError(app, 'apply_operations', { assetId: detail.asset.id, expectedRevision: withPatches.revision.id, requestId: 'e', editScope: {}, operations: [{ op: 'update_layer', layerId: 'snap', pitch: 50 }] })).code).toBe('LAYER_LOCKED');
  });

  it('composes a song: tracks, notation, arrangement, score inspection and exports', async () => {
    const app = await open();
    const project = await call<Project>(app, 'create_project', { name: 'Platformer', preset: 'chiptune-16bit' });
    const run = await call<SoundRun>(app, 'start_run', { projectId: project.id, prompt: 'A short looping level theme in A minor.' });
    const created = await call<{ asset: Asset; revision: { id: string; document: { tracks: { id: string; sequence: string; params?: unknown; lanes?: unknown[] }[] } } }>(app, 'create_asset', {
      projectId: project.id, name: 'Level 1', kind: 'music', bars: 4, runId: run.id,
      tracks: [{ id: 'lead', preset: 'chip-lead' }, { id: 'bass', preset: 'square-bass' }, { id: 'drums', kind: 'drums', kit: 'chip' }],
    });
    const assetId = created.asset.id;
    expect(created.asset.info).toMatchObject({ bpm: 128, key: 'A minor', bars: 4, tracks: 3 });
    expect(created.revision.document.tracks.map(track => track.sequence)).toEqual(['. . . .', '. . . .', '. . . .']);
    expect(created.revision.document.tracks[2].lanes!.length).toBeGreaterThan(8);

    // A wrong bar length is rejected with its position and nothing is saved.
    const wrong = await callError(app, 'apply_operations', {
      assetId, expectedRevision: created.revision.id, requestId: 'w', runId: run.id, editScope: { allowStructureChanges: true },
      operations: [{ op: 'add_pattern', trackId: 'lead', id: 'A', bars: 2 }, { op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['A4:4 C5:4 E5:4 C5:4 | D5:4 C5:4 B4:4'] }],
    });
    expect(wrong).toMatchObject({ code: 'NOTATION_BAR_LENGTH' });
    expect(wrong.message).toBe('Operation 2 (write_notes): line 1, bar 2 has 12 steps, expected 16 ("D5:4 C5:4 B4:4").');

    const written = await call<{ revisionId: string; diff: { content: { id: string; bars: string }[]; structure: string[] }; info: { notes: number } }>(app, 'apply_operations', {
      assetId, expectedRevision: created.revision.id, requestId: 'compose', runId: run.id, editScope: { allowStructureChanges: true, allowSongSettings: true },
      operations: [
        { op: 'add_pattern', trackId: 'lead', id: 'A', bars: 2 },
        { op: 'write_notes', trackId: 'lead', patternId: 'A', lines: ['A4:4 C5:4 E5:4 C5:4 | D5:4 C5:4 B4:4 r:4'] },
        { op: 'add_pattern', trackId: 'bass', id: 'A' },
        { op: 'write_notes', trackId: 'bass', patternId: 'A', lines: ['A2:4 A2:4 E2:4 A2:4'] },
        { op: 'add_pattern', trackId: 'drums', id: 'A' },
        { op: 'write_drums', trackId: 'drums', patternId: 'A', lanes: { kick: 'x---x---x---x---', snare: '----x-------x---', hat: 'x-x-x-x-x-x-x-x-' } },
        { op: 'arrange', trackId: 'lead', sequence: 'A _ A _' }, { op: 'arrange', trackId: 'bass', sequence: 'A A A A' }, { op: 'arrange', trackId: 'drums', sequence: 'A A A A' },
        { op: 'song_settings', loop: { from: 1, to: 4 } },
      ],
    });
    expect(written.diff.content.map(entry => [entry.id, entry.bars])).toEqual([['lead', '1-4'], ['bass', '1-4'], ['drums', '1-4']]);
    expect(written.info.notes).toBe(14 + 16 + 56);

    const notes = await call<{ sequence: string; patterns: { id: string; grid: number; lines: string[]; fromBar: number }[] }>(app, 'read_notes', { assetId, trackId: 'lead' });
    expect(notes).toMatchObject({ sequence: 'A _ A _', patterns: [{ id: 'A', grid: 4, fromBar: 1, lines: ['A4:4 C5:4 E5:4 C5:4 | D5:4 C5:4 B4:4 r:4'] }] });
    expect((await call<{ patterns: { lines: string[]; fromBar: number }[] }>(app, 'read_notes', { assetId, trackId: 'lead', patternId: 'A', bars: { from: 2, to: 2 } })).patterns[0]).toMatchObject({ lines: ['D5:4 C5:4 B4:4 r:4'], fromBar: 2 });
    const drums = await call<{ kind: string; lanes: string[]; patterns: { lanes: Record<string, string> }[] }>(app, 'read_notes', { assetId, trackId: 'drums', patternId: 'A' });
    expect(drums.kind).toBe('drums');
    expect(drums.patterns[0].lanes).toEqual({ kick: 'x---x---x---x---', snare: '----x-------x---', hat: 'x-x-x-x-x-x-x-x-' });
    expect((await callError(app, 'read_notes', { assetId, trackId: 'pad' })).code).toBe('UNKNOWN_TRACK');

    const inspected = await rpc<ToolResult>(app, 'tools/call', { name: 'inspect_asset', arguments: { assetId, runId: run.id, compareTo: created.revision.id } });
    expect(inspected.isError, inspected.content.at(-1)?.text).toBeFalsy();
    expect(inspected.content.map(item => item.type)).toEqual(['image', 'text']);
    expect(PNG.sync.read(Buffer.from(inspected.content[0].data!, 'base64')).width).toBe(1000);
    const summary = inspected.structuredContent as { analysis: AnalysisReport; changedBars: { trackId: string; bars: string }[]; shownBars: { from: number; to: number }; images: { view: string }[] };
    expect(summary.images[0].view).toBe('score');
    expect(summary.shownBars).toEqual({ from: 1, to: 4 });
    expect(summary.changedBars).toEqual([{ trackId: 'lead', bars: '1-4' }, { trackId: 'bass', bars: '1-4' }, { trackId: 'drums', bars: '1-4' }]);
    const { music, level } = summary.analysis;
    expect(music!.chords).toHaveLength(4);
    expect(music!.chords[0]).toMatch(/^Am/);
    expect(music!.inKeyPct).toBe(100);
    expect(music!.tracks.map(track => track.id)).toEqual(['lead', 'bass', 'drums']);
    expect(music!.tracks.every(track => track.rmsDb > -40)).toBe(true);
    expect(music!.loopSeam).not.toBeNull();
    expect(level.lufs).toBeLessThan(-8);
    expect(summary.analysis.valid).toBe(true);
    expect((await callError(app, 'inspect_asset', { assetId, bars: { from: 3, to: 9 } })).code).toBe('INVALID_BARS');

    // An edit confined to one bar must not leak into the other bars the pattern is placed on.
    const leak = await callError(app, 'apply_operations', {
      assetId, expectedRevision: written.revisionId, requestId: 'leak', runId: run.id, editScope: { trackIds: ['lead'], bars: { from: 4, to: 4 } },
      operations: [{ op: 'write_notes', trackId: 'lead', patternId: 'A', fromBar: 2, lines: ['E5:8 D5:8'] }],
    });
    expect(leak.code).toBe('SCOPE_VIOLATION');
    expect(leak.message).toContain('bar(s) 2');

    const dir = mkdtempSync(join(tmpdir(), 'sonator-export-'));
    try {
      const loopFrames = Math.round(60 / 128 * 4 * 4 * 44100);
      const whole = decodeWav(readFileSync((await call<{ path: string }>(app, 'export_asset', { assetId, outputDir: dir })).path));
      expect(whole.frames).toBeGreaterThan(loopFrames);
      expect(whole.loop).toEqual({ start: 0, end: loopFrames });
      const wrapped = decodeWav(readFileSync((await call<{ path: string }>(app, 'export_asset', { assetId, outputDir: dir, fileName: 'loop', loop: 'wrap' })).path));
      expect(wrapped.frames).toBe(loopFrames);
      expect(wrapped.loop).toEqual({ start: 0, end: loopFrames });
      expect(decodeWav(readFileSync((await call<{ path: string }>(app, 'export_asset', { assetId, outputDir: dir, fileName: 'cut', loop: 'cut' })).path)).frames).toBe(loopFrames);
      // Ogg Vorbis keeps the exact length, so the wrapped loop stays seamless in a compressed build too.
      const ogg = await call<{ path: string }>(app, 'export_asset', { assetId, outputDir: dir, fileName: 'loop', format: 'ogg', loop: 'wrap', quality: 4 });
      expect(ogg.path).toBe(join(dir, 'loop.ogg'));
      expect(readOggInfo(readFileSync(ogg.path))).toMatchObject({ channels: 2, sampleRate: 44100, frames: loopFrames });
      const stems = await call<{ files: { path: string; downloadUrl: string }[] }>(app, 'export_asset', { assetId, format: 'stems', outputDir: dir });
      expect(stems.files.map(file => file.path)).toEqual(['lead', 'bass', 'drums'].map(track => join(dir, `Level_1.${track}.wav`)));
      expect(stems.files[2].downloadUrl).toContain('format=stems&track=drums');
      const midi = readFileSync((await call<{ path: string }>(app, 'export_asset', { assetId, format: 'midi', outputDir: dir })).path);
      expect(midi.subarray(0, 4).toString('latin1')).toBe('MThd');
      expect(midi.readUInt16BE(10)).toBe(4);
      const stem = await app.inject(`/api/assets/${assetId}/export?format=stems&track=bass&loop=cut`);
      expect(stem.headers['content-disposition']).toBe('attachment; filename="Level_1.bass.wav"');
      expect(decodeWav(stem.rawPayload).frames).toBe(loopFrames);
      expect((await app.inject(`/api/assets/${assetId}/export?format=midi`)).headers['content-disposition']).toBe('attachment; filename="Level_1.mid"');
    } finally {
      if (dir.startsWith(tmpdir()) && dir.includes('sonator-export-')) rmSync(dir, { recursive: true, force: true });
    }
    await call(app, 'record_review', { runId: run.id, revisionId: written.revisionId, observations: 'Am vamp, 4 bars, in key, loop seam fine.', issues: [] });
    expect((await call<SoundRun>(app, 'finish_run', { runId: run.id, status: 'completed' })).status).toBe('completed');
  });

  it('adds a small audio preview on request and warns about a low level', async () => {
    const app = await open();
    const { detail } = await setup(app, { layers: [{ id: 'tone' }] });
    const quiet = await call<{ revisionId: string }>(app, 'apply_operations', { assetId: detail.asset.id, expectedRevision: detail.revision.id, requestId: 'q', editScope: { allowMixChanges: true }, operations: [{ op: 'set_master', gain: -20 }] });
    const result = await rpc<ToolResult>(app, 'tools/call', { name: 'inspect_asset', arguments: { assetId: detail.asset.id, includeAudio: true } });
    expect(result.content.map(item => item.type)).toEqual(['image', 'audio', 'text']);
    expect(result.content[1].mimeType).toBe('audio/wav');
    const preview = decodeWav(Buffer.from(result.content[1].data!, 'base64'));
    expect(preview).toMatchObject({ sampleRate: 22050, channels: 1 });
    const summary = result.structuredContent as { revisionId: string; analysis: AnalysisReport; audio: { seconds: number } };
    expect(summary.revisionId).toBe(quiet.revisionId);
    expect(summary.audio.seconds).toBeGreaterThan(0.1);
    expect(summary.analysis.issues.map(issue => issue.code)).toContain('LEVEL_LOW');
    expect((await callError(app, 'inspect_asset', { assetId: detail.asset.id, compareTo: quiet.revisionId })).code).toBe('INVALID_COMPARE');
  });

  it('can be switched off and on, and reports sessions and agents', async () => {
    const app = await open();
    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } } };
    const started = await app.inject({ method: 'POST', url: '/mcp', headers: mcpHeaders, payload: initialize });
    const sessionId = started.headers['mcp-session-id'] as string;
    expect(sessionId).toBeTruthy();
    const status = (await app.inject('/api/mcp/status')).json<McpStatus>();
    expect(status).toMatchObject({ running: true, endpoint: 'http://127.0.0.1:4318/mcp', agents: { claude: { connected: true, sessions: 1 } } });
    const listed = await app.inject({ method: 'POST', url: '/mcp', headers: { ...mcpHeaders, 'mcp-session-id': sessionId }, payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} } });
    expect(listed.statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/mcp/stop' })).json<McpStatus>()).toMatchObject({ running: false, agents: { claude: { connected: false } } });
    const refused = await app.inject({ method: 'POST', url: '/mcp', headers: mcpHeaders, payload: { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} } });
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ id: 7, error: { code: -32000, message: 'The MCP server is stopped. Start it in Sonator.' } });
    expect((await app.inject({ method: 'POST', url: '/api/mcp/start' })).json<McpStatus>().running).toBe(true);
    const ended = await app.inject({ method: 'POST', url: '/mcp', headers: { ...mcpHeaders, 'mcp-session-id': sessionId }, payload: { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} } });
    expect(ended.statusCode).toBe(404);
    expect(ended.json().error.code).toBe(-32001);
    expect((await app.inject({ method: 'GET', url: '/mcp' })).statusCode).toBe(405);
    expect((await app.inject({ method: 'POST', url: '/api/mcp/pause' })).statusCode).toBe(400);
  });
});
