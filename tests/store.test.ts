import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, MAX_RUN_BATCHES, MAX_RUN_REVIEWS } from '../src/store.js';
import { PROFILE_PRESETS } from '../src/presets.js';
import type { ApplyRequest, SfxDocument } from '../src/types.js';

const stores = new Set<Store>();
const folders = new Set<string>();
function open(path = ':memory:') { const store = new Store(path); stores.add(store); return store; }
function folder() { const dir = mkdtempSync(join(tmpdir(), 'sonator-store-')); folders.add(dir); return dir; }
afterEach(() => {
  for (const store of stores) { try { store.close(); } catch { /* already closed by the test */ } }
  stores.clear();
  // Only ever remove folders this file created under the temp directory.
  for (const dir of folders) if (dir.startsWith(tmpdir()) && dir.includes('sonator-store-')) rmSync(dir, { recursive: true, force: true });
  folders.clear();
});

function seed(store: Store) {
  const project = store.createProject({ name: 'Game' });
  const detail = store.createAsset({ projectId: project.id, name: 'Jump', kind: 'sfx', category: 'jump', seed: 2 });
  return { project, detail };
}
const layerOf = (document: unknown) => (document as SfxDocument).layers[0].id;
const edit = (expectedRevision: string, layerId: string, requestId: string, pitch: number, runId?: string): ApplyRequest => ({
  expectedRevision, requestId, runId, editScope: {}, operations: [{ op: 'update_layer', layerId, pitch }],
});

describe('store', () => {
  it('persists projects, assets and revisions across a restart', () => {
    const path = join(folder(), 'sonator.sqlite');
    const first = open(path);
    const { project, detail } = seed(first);
    const applied = first.apply(detail.asset.id, edit(detail.revision.id, layerOf(detail.revision.document), 'a', 70));
    first.close();
    const second = open(path);
    expect(second.listProjects()).toEqual([project]);
    const loaded = second.getAsset(detail.asset.id);
    expect(loaded.revision.id).toBe(applied.revision.id);
    expect(loaded.asset.info).toEqual(applied.revision.validation.info);
    expect(second.listRevisionSummaries(detail.asset.id).map(summary => summary.id)).toEqual([applied.revision.id, detail.revision.id]);
    // The idempotency log survives too: the same request replays, a different one conflicts.
    expect(second.apply(detail.asset.id, edit(detail.revision.id, layerOf(detail.revision.document), 'a', 70)).revision.id).toBe(applied.revision.id);
    expect(() => second.apply(detail.asset.id, edit(detail.revision.id, layerOf(detail.revision.document), 'a', 71))).toThrow(/different content/);
  });
  it('interrupts active runs on restart and lets them resume', () => {
    const path = join(folder(), 'sonator.sqlite');
    const first = open(path);
    const { project, detail } = seed(first);
    const run = first.startRun({ projectId: project.id, assetId: detail.asset.id, prompt: 'Higher.' });
    first.inspected(run.id, detail.asset.id, detail.revision.id, { errors: 0 });
    first.close();
    const second = open(path);
    expect(second.getRun(run.id)).toMatchObject({ status: 'interrupted', inspectedRevisionId: detail.revision.id });
    expect(() => second.apply(detail.asset.id, edit(detail.revision.id, layerOf(detail.revision.document), 'b', 75, run.id))).toThrow(/interrupted/);
    const resumed = second.resumeRun(run.id);
    expect(resumed.status).toBe('active');
    expect(resumed.inspectedRevisionId).toBeUndefined();
    expect(() => second.resumeRun(run.id)).toThrow(/Only interrupted runs/);
  });
  it('limits batches and reviews per run', () => {
    const store = open();
    const { project, detail } = seed(store);
    const layerId = layerOf(detail.revision.document);
    const run = store.startRun({ projectId: project.id, assetId: detail.asset.id, prompt: 'Iterate.' });
    let head = detail.revision.id;
    for (let i = 0; i < MAX_RUN_REVIEWS; i++) {
      head = store.apply(detail.asset.id, edit(head, layerId, `e${i}`, 60 + i, run.id)).revision.id;
      store.inspected(run.id, detail.asset.id, head, { errors: 0 });
      store.recordReview(run.id, { revisionId: head, observations: `Round ${i}`, issues: i < MAX_RUN_REVIEWS - 1 ? ['still too low'] : [] });
    }
    expect(() => store.apply(detail.asset.id, edit(head, layerId, 'over', 90, run.id))).toThrow(/correction budget/);
    expect(store.finishRun(run.id, 'completed').status).toBe('completed');
    expect(MAX_RUN_BATCHES).toBe(120);
  });
  it('keeps runs and assets of different projects apart', () => {
    const store = open();
    const a = seed(store), b = seed(store);
    expect(() => store.startRun({ projectId: a.project.id, assetId: b.detail.asset.id, prompt: 'x' })).toThrow(/do not match/);
    const run = store.startRun({ projectId: a.project.id, prompt: 'New sound' });
    expect(() => store.apply(b.detail.asset.id, edit(b.detail.revision.id, layerOf(b.detail.revision.document), 'x', 70, run.id))).toThrow(/do not match/);
    expect(() => store.finishRun(run.id, 'completed')).toThrow(/no asset/);
    const created = store.createAsset({ projectId: a.project.id, name: 'Fresh', kind: 'sfx', runId: run.id });
    expect(store.getRun(run.id).assetId).toBe(created.asset.id);
    expect(created.revision.actor).toBe('agent');
    expect(() => store.getRevision(a.detail.asset.id, b.detail.revision.id)).toThrow(/another asset/);
  });
  it('removes everything that belongs to a deleted project and unlinks variants', () => {
    const store = open();
    const { project, detail } = seed(store);
    const other = store.createProject({ name: 'Other' });
    store.createVariant(detail.asset.id, 'Jump B');
    store.startRun({ projectId: project.id, assetId: detail.asset.id, prompt: 'x' });
    store.deleteAsset(detail.asset.id);
    expect(store.listAssets(project.id)).toMatchObject([{ name: 'Jump B' }]);
    expect(store.listAssets(project.id)[0].sourceAssetId).toBeUndefined();
    expect(store.listRuns()).toEqual([]);
    store.deleteProject(project.id);
    expect(store.listProjects().map(entry => entry.id)).toEqual([other.id]);
    expect(store.db.prepare('SELECT count(*) AS n FROM revisions').get()).toEqual({ n: 0 });
  });
  it('applies the profile to edits and announces every change', () => {
    const store = open();
    const events: unknown[] = [];
    store.on('change', event => events.push(event));
    const { project, detail } = seed(store);
    const locked = structuredClone(PROFILE_PRESETS['chiptune-8bit']); locked.constraints.locked = true;
    store.updateProject(project.id, { profile: locked });
    const layerId = layerOf(detail.revision.document);
    expect(() => store.apply(detail.asset.id, { expectedRevision: detail.revision.id, requestId: 's', editScope: { allowInstrumentChanges: true }, operations: [{ op: 'patch_params', layerId, params: { 'osc1.wave': 'saw' } }] })).toThrow(/project profile allows only/);
    expect(() => store.updateProject(project.id, {})).toThrow(/NOTHING_TO_UPDATE|Give a new name/);
    const bank = structuredClone(locked); bank.bank = [{ name: 'a', patch: detail.revision.document.kind === 'sfx' ? detail.revision.document.layers[0].patch : undefined as never }, { name: 'a', patch: (detail.revision.document as SfxDocument).layers[0].patch }];
    expect(() => store.updateProject(project.id, { profile: bank })).toThrow(/unique/);
    expect(events).toEqual([
      { type: 'project', projectId: project.id, assetId: undefined },
      { type: 'asset', projectId: project.id, assetId: detail.asset.id },
      { type: 'project', projectId: project.id, assetId: undefined },
    ]);
    expect(store.projectOverview()).toMatchObject([{ id: project.id, assetCount: 1, previews: [{ id: detail.asset.id }] }]);
  });
});
