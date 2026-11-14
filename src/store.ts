import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { EventEmitter } from 'node:events';
import * as schema from './contracts.js';
import { applyOperations, createDocument, describeDocument, migrateDocument, validateDocument } from './engine.js';
import { normalizePatch } from './patch.js';
import { PROFILE_PRESETS } from './presets.js';
import { MAX_SAMPLE_SECONDS, prepareSample, sampleProblems } from './samples.js';
import type {
  ApplyRequest, ApplyResult, Asset, AssetDetail, AudioDiff, AudioDocument, CreateAssetInput, Feedback, Project, ProjectOverview, Revision,
  RevisionSummary, SampleData, SampleInfo, SoundRun,
} from './types.js';

import { AppError } from './errors.js';
export { AppError } from './errors.js';
const newId = (prefix: string) => `${prefix}_${randomUUID()}`;
const now = () => new Date().toISOString();
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)]));
  return value;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');
const errorText = (report: { issues: { severity: string; message: string }[] }) => report.issues.filter(issue => issue.severity === 'error').map(issue => issue.message).join(' ');

export const MAX_RUN_BATCHES = 120;
export const MAX_RUN_REVIEWS = 4;

export class Store extends EventEmitter {
  readonly db: DatabaseSync;
  constructor(path: string) {
    super();
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS revisions (id TEXT PRIMARY KEY, asset_id TEXT NOT NULL REFERENCES assets(id), summary TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS asset_project ON assets(project_id);
      CREATE INDEX IF NOT EXISTS revision_asset ON revisions(asset_id);
      CREATE INDEX IF NOT EXISTS revision_summary ON revisions(asset_id,summary);
      CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, hash TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, project_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS feedback_asset ON feedback(asset_id);
      CREATE TABLE IF NOT EXISTS samples (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL, audio BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS idioms (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL);
      PRAGMA user_version=1;`);
    // A restart ends every agent session; their runs can be resumed explicitly.
    for (const run of this.listRuns()) {
      if (run.status === 'active') this.putRun({ ...run, status: 'interrupted', updatedAt: now() });
    }
  }
  close() { this.db.close(); }
  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  private read<T>(table: 'projects' | 'assets' | 'revisions' | 'runs', id: string): T {
    const row = this.db.prepare(`SELECT data FROM ${table} WHERE id=?`).get(id) as { data: string } | undefined;
    if (!row) throw new AppError('NOT_FOUND', `${table} ${id} was not found.`, 404);
    return JSON.parse(row.data) as T;
  }
  private putAsset(asset: Asset) { this.db.prepare('UPDATE assets SET data=? WHERE id=?').run(JSON.stringify(asset), asset.id); }
  private putRun(run: SoundRun) { this.db.prepare('INSERT OR REPLACE INTO runs(id,data) VALUES(?,?)').run(run.id, JSON.stringify(run)); }
  private insertRevision(revision: Revision) {
    const { id, assetId, parentId, label, actor, createdAt } = revision;
    this.db.prepare('INSERT INTO revisions(id,asset_id,summary,data) VALUES(?,?,?,?)').run(id, assetId, JSON.stringify({ id, assetId, parentId, label, actor, createdAt }), JSON.stringify(revision));
  }
  private changed(type: string, projectId: string, assetId?: string) { this.emit('change', { type, projectId, assetId }); }

  // --- projects ------------------------------------------------------------------------------------------------------
  /** Bank instruments saved by an earlier version gain the parameters added since. */
  private upgradeProject(project: Project): Project {
    if (!project.profile?.bank?.length) return project;
    return { ...project, profile: { ...project.profile, bank: project.profile.bank.map(entry => ({ ...entry, patch: normalizePatch(entry.patch) })) } };
  }
  /** Revisions saved by an earlier version get their documents brought up to date on the way out. */
  private upgradeRevision(revision: Revision): Revision {
    const document = migrateDocument(revision.document);
    return document === revision.document ? revision : { ...revision, document };
  }
  listProjects(): Project[] { return (this.db.prepare('SELECT data FROM projects ORDER BY rowid').all() as { data: string }[]).map(row => this.upgradeProject(JSON.parse(row.data))); }
  getProject(id: string): Project { return this.upgradeProject(this.read('projects', id)); }
  /** Every project with its asset count, latest change and up to four most recently changed assets, in one query. */
  projectOverview(previews = 4): ProjectOverview[] {
    const rows = this.db.prepare("SELECT project_id AS projectId, json_extract(data,'$.id') AS id, json_extract(data,'$.name') AS name, json_extract(data,'$.headRevisionId') AS headRevisionId, json_extract(data,'$.updatedAt') AS updatedAt FROM assets ORDER BY updatedAt DESC, rowid DESC").all() as { projectId: string; id: string; name: string; headRevisionId: string; updatedAt: string }[];
    return this.listProjects().map(project => {
      const assets = rows.filter(row => row.projectId === project.id);
      return { ...project, assetCount: assets.length, updatedAt: assets[0]?.updatedAt ?? project.createdAt, previews: assets.slice(0, previews).map(({ id, name, headRevisionId }) => ({ id, name, headRevisionId })) };
    });
  }
  createProject(input: unknown): Project {
    const parsed = schema.projectInput.parse(input);
    const project: Project = { id: newId('project'), name: parsed.name, profile: structuredClone(PROFILE_PRESETS[parsed.preset ?? 'chiptune-16bit']), createdAt: now() };
    this.db.prepare('INSERT INTO projects(id,data) VALUES(?,?)').run(project.id, JSON.stringify(project));
    this.changed('project', project.id);
    return project;
  }
  updateProject(id: string, input: unknown): Project {
    const changes = schema.projectUpdate.parse(input);
    if (changes.name === undefined && changes.profile === undefined) throw new AppError('NOTHING_TO_UPDATE', 'Give a new name or a complete profile.');
    const names = changes.profile?.bank.map(entry => entry.name) ?? [];
    if (new Set(names).size !== names.length) throw new AppError('DUPLICATE_ID', 'Instrument names in the project bank must be unique.');
    const result = this.transaction(() => {
      const project = { ...this.getProject(id), ...changes } as Project;
      this.db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify(project), id);
      return project;
    });
    this.changed('project', id);
    return result;
  }
  deleteProject(id: string): { id: string } {
    this.transaction(() => {
      this.getProject(id);
      this.db.prepare("UPDATE assets SET data=json_remove(data,'$.sourceAssetId') WHERE json_extract(data,'$.sourceAssetId') IN (SELECT id FROM assets WHERE project_id=?)").run(id);
      this.db.prepare("DELETE FROM requests WHERE substr(id,1,instr(id,':')-1) IN (SELECT id FROM assets WHERE project_id=?)").run(id);
      this.db.prepare("DELETE FROM runs WHERE json_extract(data,'$.projectId')=?").run(id);
      this.db.prepare('DELETE FROM revisions WHERE asset_id IN (SELECT id FROM assets WHERE project_id=?)').run(id);
      this.db.prepare('DELETE FROM feedback WHERE project_id=?').run(id);
      this.db.prepare('DELETE FROM samples WHERE project_id=?').run(id);
      this.db.prepare('DELETE FROM idioms WHERE project_id=?').run(id);
      this.db.prepare('DELETE FROM assets WHERE project_id=?').run(id);
      this.db.prepare('DELETE FROM projects WHERE id=?').run(id);
    });
    this.changed('project-deleted', id);
    return { id };
  }

  // --- assets --------------------------------------------------------------------------------------------------------
  listAssets(projectId: string, q = '', kind = ''): Asset[] {
    this.getProject(projectId);
    const words = q.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return (this.db.prepare('SELECT data FROM assets WHERE project_id=? ORDER BY rowid DESC').all(projectId) as { data: string }[])
      .map(row => JSON.parse(row.data) as Asset)
      .filter(asset => (!kind || asset.kind === kind) && words.every(word => `${asset.name} ${asset.tags.join(' ')} ${asset.kind}`.toLocaleLowerCase().includes(word)));
  }
  getAsset(id: string): AssetDetail {
    const asset = this.read<Asset>('assets', id);
    return { asset, revision: this.getRevision(id, asset.headRevisionId) };
  }
  deleteAsset(id: string): { id: string; projectId: string } {
    const asset = this.transaction(() => {
      const asset = this.read<Asset>('assets', id);
      this.db.prepare("UPDATE assets SET data=json_remove(data,'$.sourceAssetId') WHERE json_extract(data,'$.sourceAssetId')=?").run(id);
      this.db.prepare("DELETE FROM requests WHERE substr(id,1,instr(id,':')-1)=?").run(id);
      this.db.prepare("DELETE FROM runs WHERE json_extract(data,'$.assetId')=?").run(id);
      this.db.prepare('DELETE FROM revisions WHERE asset_id=?').run(id);
      this.db.prepare('DELETE FROM feedback WHERE asset_id=?').run(id);
      this.db.prepare('DELETE FROM assets WHERE id=?').run(id);
      return asset;
    });
    this.changed('asset-deleted', asset.projectId, id);
    return { id, projectId: asset.projectId };
  }
  /** Renames or retags an asset; metadata only, so no revision is added. */
  updateAsset(id: string, input: unknown): Asset {
    const changes = schema.assetUpdate.parse(input);
    if (changes.name === undefined && changes.tags === undefined) throw new AppError('NOTHING_TO_UPDATE', 'Give a new name or tags.');
    const asset = this.transaction(() => {
      const updated: Asset = { ...this.read<Asset>('assets', id), ...changes, updatedAt: now() };
      this.putAsset(updated);
      return updated;
    });
    this.changed('asset', asset.projectId, id);
    return asset;
  }
  getRevision(assetId: string, revisionId?: string): Revision {
    const id = revisionId ?? this.read<Asset>('assets', assetId).headRevisionId;
    const revision = this.read<Revision>('revisions', id);
    if (revision.assetId !== assetId) throw new AppError('WRONG_ASSET', 'The revision belongs to another asset.');
    return this.upgradeRevision(revision);
  }
  listRevisions(assetId: string): Revision[] {
    this.getAsset(assetId);
    return (this.db.prepare('SELECT data FROM revisions WHERE asset_id=? ORDER BY rowid DESC').all(assetId) as { data: string }[]).map(row => this.upgradeRevision(JSON.parse(row.data)));
  }
  listRevisionSummaries(assetId: string): RevisionSummary[] {
    this.read<Asset>('assets', assetId);
    return (this.db.prepare('SELECT summary FROM revisions INDEXED BY revision_summary WHERE asset_id=? ORDER BY rowid DESC').all(assetId) as { summary: string }[]).map(row => JSON.parse(row.summary));
  }
  private insertAsset(input: CreateAssetInput, document?: AudioDocument, actor: Revision['actor'] = 'human', label?: string): AssetDetail {
    const project = this.getProject(input.projectId);
    if (input.sourceAssetId) this.getAsset(input.sourceAssetId);
    const context = { profile: project.profile };
    const maxTracks = project.profile.constraints.maxTracks;
    if (input.kind === 'music' && project.profile.constraints.locked && maxTracks && (input.tracks?.length ?? 0) > maxTracks) throw new AppError('PROFILE_TRACKS', `The locked project profile allows at most ${maxTracks} tracks.`);
    const doc = document ?? createDocument(input, context);
    const validation = validateDocument(doc, context);
    if (!validation.valid) throw new AppError('INVALID_DOCUMENT', errorText(validation));
    const timestamp = now();
    const asset: Asset = {
      id: newId('asset'), projectId: input.projectId, name: input.name, kind: input.kind,
      tags: input.tags ?? [], headRevisionId: newId('rev'), sourceAssetId: input.sourceAssetId,
      info: describeDocument(doc), createdAt: timestamp, updatedAt: timestamp,
    };
    const revision: Revision = { id: asset.headRevisionId, assetId: asset.id, parentId: null, document: doc, label: label ?? (input.sourceAssetId ? 'Variant created' : 'Asset created'), actor, runId: input.runId, operations: [], validation, createdAt: timestamp };
    this.db.prepare('INSERT INTO assets(id,project_id,data) VALUES(?,?,?)').run(asset.id, asset.projectId, JSON.stringify(asset));
    this.insertRevision(revision);
    if (input.runId) {
      const run = this.requireActiveRun(input.runId);
      if (run.projectId !== project.id || (run.assetId && run.assetId !== asset.id)) throw new AppError('RUN_ASSET', 'The run belongs to another project or asset.');
      this.putRun({ ...run, assetId: asset.id, inspectedRevisionId: undefined, inspectionErrors: undefined, updatedAt: timestamp });
    }
    return { asset, revision };
  }
  createAsset(input: unknown): AssetDetail {
    const parsed = schema.createAssetInput.parse(input);
    if (parsed.sourceAssetId) throw new AppError('USE_VARIANT', 'Use create_variant for copies.');
    const result = this.transaction(() => this.insertAsset(parsed, undefined, parsed.runId ? 'agent' : 'human'));
    this.changed('asset', result.asset.projectId, result.asset.id);
    return result;
  }
  /** A new asset from a finished document, such as an imported MIDI file or a morph of two sounds. */
  createAssetFromDocument(input: { projectId: string; name: string; tags?: string[]; runId?: string; label?: string }, document: AudioDocument, actor: Revision['actor'] = 'import'): AssetDetail {
    const parsed = schema.createAssetInput.parse({ projectId: input.projectId, name: input.name, kind: document.kind, tags: input.tags, runId: input.runId });
    const result = this.transaction(() => this.insertAsset(parsed, document, actor, input.label));
    this.changed('asset', result.asset.projectId, result.asset.id);
    return result;
  }
  createVariant(assetId: string, name: string): AssetDetail {
    const base = this.getAsset(assetId);
    const input = schema.createAssetInput.parse({ projectId: base.asset.projectId, name, kind: base.asset.kind, tags: base.asset.tags, sourceAssetId: assetId });
    const result = this.transaction(() => this.insertAsset(input, structuredClone(base.revision.document)));
    this.changed('asset', result.asset.projectId, result.asset.id);
    return result;
  }

  // --- editing -------------------------------------------------------------------------------------------------------
  private replay<T>(assetId: string, requestId: string, payload: unknown): T | undefined {
    const row = this.db.prepare('SELECT hash,data FROM requests WHERE id=?').get(`${assetId}:${requestId}`) as { hash: string; data: string } | undefined;
    if (!row) return undefined;
    if (row.hash !== hash(payload)) throw new AppError('IDEMPOTENCY_CONFLICT', 'This requestId was already used with different content.', 409);
    // Records point at the revision; the asset then had that revision as head, and nothing else on it changes.
    const stored = JSON.parse(row.data) as { revisionId: string; diff?: AudioDiff };
    const revision = this.getRevision(assetId, stored.revisionId);
    const asset: Asset = { ...this.read<Asset>('assets', assetId), headRevisionId: revision.id, info: revision.validation.info, updatedAt: revision.createdAt };
    return { asset, revision, ...(stored.diff ? { diff: stored.diff } : {}) } as T;
  }
  private saveRequest(assetId: string, requestId: string, payload: unknown, result: { revision: Revision; diff?: AudioDiff }) {
    this.db.prepare('INSERT INTO requests(id,hash,data) VALUES(?,?,?)').run(`${assetId}:${requestId}`, hash(payload), JSON.stringify({ revisionId: result.revision.id, ...(result.diff ? { diff: result.diff } : {}) }));
  }
  private appendRevision(asset: Asset, revision: Revision) {
    this.insertRevision(revision);
    asset.headRevisionId = revision.id;
    asset.updatedAt = revision.createdAt;
    asset.info = revision.validation.info;
    this.putAsset(asset);
  }
  apply(assetId: string, input: unknown): ApplyResult {
    const request: ApplyRequest = schema.applyRequest.parse(input) as ApplyRequest;
    const result = this.transaction(() => {
      const replay = this.replay<ApplyResult>(assetId, request.requestId, { method: 'apply', ...request });
      if (replay) return replay;
      const { asset, revision: base } = this.getAsset(assetId);
      if (base.id !== request.expectedRevision) throw new AppError('REVISION_CONFLICT', 'The asset has changed in the meantime. Reload the current revision.', 409);
      let run: SoundRun | undefined;
      if (request.runId) {
        run = this.requireActiveRun(request.runId);
        if (run.projectId !== asset.projectId || (run.assetId && run.assetId !== assetId)) throw new AppError('RUN_ASSET', 'Run and asset do not match.');
        if (run.batchCount >= MAX_RUN_BATCHES || run.reviews.length >= MAX_RUN_REVIEWS) throw new AppError('RUN_LIMIT', 'The correction budget is used up. Review the current state and finish.');
      }
      const applied = applyOperations(base.document, request.operations, request.editScope, { profile: this.getProject(asset.projectId).profile });
      const revision: Revision = {
        id: newId('rev'), assetId, parentId: base.id, document: applied.document,
        label: request.label ?? (asset.kind === 'music' ? 'Music edited' : 'Sound edited'), actor: request.actor ?? 'human', runId: request.runId,
        operations: request.operations, validation: applied.validation, createdAt: now(),
      };
      this.appendRevision(asset, revision);
      const response: ApplyResult = { asset, revision, diff: applied.diff };
      // Any edit invalidates the last inspection: what was looked at is no longer the head.
      if (run) this.putRun({ ...run, assetId, batchCount: run.batchCount + 1, inspectedRevisionId: undefined, inspectionErrors: undefined, updatedAt: revision.createdAt });
      this.saveRequest(assetId, request.requestId, { method: 'apply', ...request }, response);
      return response;
    });
    this.changed('asset', result.asset.projectId, assetId);
    return result;
  }
  restore(assetId: string, input: unknown): AssetDetail {
    const request = schema.restoreInput.parse(input);
    const payload = { method: 'restore', ...request };
    const result = this.transaction(() => {
      const replay = this.replay<AssetDetail>(assetId, request.requestId, payload);
      if (replay) return replay;
      const { asset, revision: current } = this.getAsset(assetId);
      if (current.id !== request.expectedRevision) throw new AppError('REVISION_CONFLICT', 'The current revision has changed.', 409);
      const source = this.getRevision(assetId, request.revisionId);
      const revision: Revision = { ...structuredClone(source), id: newId('rev'), parentId: current.id, actor: 'human', runId: undefined, label: request.label ?? `Restored: ${source.label}`, operations: [], createdAt: now() };
      this.appendRevision(asset, revision);
      const response = { asset, revision };
      this.saveRequest(assetId, request.requestId, payload, response);
      return response;
    });
    this.changed('asset', result.asset.projectId, assetId);
    return result;
  }

  // --- runs ----------------------------------------------------------------------------------------------------------
  listRuns(): SoundRun[] { return (this.db.prepare('SELECT data FROM runs ORDER BY rowid DESC').all() as { data: string }[]).map(row => JSON.parse(row.data)); }
  getRun(id: string): SoundRun { return this.read('runs', id); }
  startRun(input: unknown): SoundRun {
    const parsed = schema.runInput.parse(input);
    this.getProject(parsed.projectId);
    if (parsed.assetId && this.getAsset(parsed.assetId).asset.projectId !== parsed.projectId) throw new AppError('RUN_ASSET', 'Asset and project do not match.');
    const timestamp = now();
    const run: SoundRun = { ...parsed, id: newId('run'), status: 'active', reviews: [], batchCount: 0, createdAt: timestamp, updatedAt: timestamp };
    this.putRun(run);
    this.changed('run', run.projectId, run.assetId);
    return run;
  }
  private requireActiveRun(id: string): SoundRun {
    const run = this.getRun(id);
    if (run.status !== 'active') throw new AppError('RUN_INACTIVE', `The run is ${run.status}. Resume it or begin a new run first.`, 409);
    return run;
  }
  resumeRun(id: string): SoundRun {
    return this.transaction(() => {
      const run = this.getRun(id);
      if (run.status !== 'interrupted') throw new AppError('RUN_STATUS', 'Only interrupted runs can be resumed.');
      const resumed = { ...run, status: 'active' as const, inspectedRevisionId: undefined, inspectionErrors: undefined, updatedAt: now() };
      this.putRun(resumed);
      return resumed;
    });
  }
  /** Records that the run's agent received the analysis and images of the current revision, and what they found. */
  inspected(runId: string, assetId: string, revisionId: string, result: { errors: number }) {
    this.transaction(() => {
      const run = this.requireActiveRun(runId);
      if (run.assetId !== assetId) throw new AppError('RUN_ASSET', 'The asset does not belong to this run.');
      if (this.getAsset(assetId).revision.id !== revisionId) throw new AppError('REVISION_CONFLICT', 'Only the current revision can be inspected for completion.', 409);
      this.putRun({ ...run, inspectedRevisionId: revisionId, inspectionErrors: result.errors, updatedAt: now() });
    });
  }
  recordReview(runId: string, input: unknown): SoundRun {
    const parsed = schema.reviewInput.parse(input);
    const result = this.transaction(() => {
      const run = this.requireActiveRun(runId);
      if (run.inspectedRevisionId !== parsed.revisionId || !run.assetId || this.getAsset(run.assetId).revision.id !== parsed.revisionId) throw new AppError('INSPECTION_REQUIRED', 'First inspect exactly the current revision with inspect_asset and this runId.');
      if (run.reviews.length >= MAX_RUN_REVIEWS) throw new AppError('RUN_LIMIT', 'At most one first review and three correction rounds.');
      const updated = { ...run, reviews: [...run.reviews, { ...parsed, createdAt: now() }], updatedAt: now() };
      this.putRun(updated);
      return updated;
    });
    this.changed('run', result.projectId, result.assetId);
    return result;
  }
  finishRun(id: string, status: 'completed' | 'needs_review' | 'cancelled'): SoundRun {
    const result = this.transaction(() => {
      const run = this.requireActiveRun(id);
      if (status === 'completed') {
        if (!run.assetId) throw new AppError('ASSET_REQUIRED', 'The run has no asset.');
        const revision = this.getAsset(run.assetId).revision;
        const review = run.reviews.at(-1);
        if (run.inspectedRevisionId !== revision.id || review?.revisionId !== revision.id) throw new AppError('REVIEW_REQUIRED', 'The final revision must be inspected and reviewed.');
        if (!revision.validation.valid || run.inspectionErrors || review.issues.length) throw new AppError('NEEDS_REVIEW', 'Open issues or technical errors in the rendered audio only allow needs_review.');
        const open = this.listFeedback(run.assetId, 'open').filter(note => note.text);
        if (open.length) throw new AppError('FEEDBACK_OPEN', `${open.length} listening note(s) from a person are still open. Deal with each and mark it with resolve_feedback, or finish as needs_review.`);
      }
      const updated = { ...run, status, updatedAt: now() };
      this.putRun(updated);
      return updated;
    });
    this.changed('run', result.projectId, result.assetId);
    return result;
  }

  // --- listening notes -----------------------------------------------------------------------------------------------
  addFeedback(assetId: string, input: unknown): Feedback {
    const parsed = schema.feedbackInput.parse(input);
    const result = this.transaction(() => {
      const { asset, revision } = this.getAsset(assetId);
      if (parsed.revisionId) this.getRevision(assetId, parsed.revisionId);
      const timestamp = now();
      const note: Feedback = {
        id: newId('note'), projectId: asset.projectId, assetId, revisionId: parsed.revisionId ?? revision.id, text: parsed.text,
        ...(parsed.rating ? { rating: parsed.rating } : {}), ...(parsed.bar !== undefined ? { bar: parsed.bar } : {}), ...(parsed.timeSec !== undefined ? { timeSec: parsed.timeSec } : {}),
        ...(parsed.trackId ? { trackId: parsed.trackId } : {}), ...(parsed.layerId ? { layerId: parsed.layerId } : {}),
        // A rating alone is a judgement, not a request: it is filed as resolved.
        status: parsed.text ? 'open' : 'resolved', createdAt: timestamp, updatedAt: timestamp,
      };
      this.db.prepare('INSERT INTO feedback(id,asset_id,project_id,data) VALUES(?,?,?,?)').run(note.id, assetId, asset.projectId, JSON.stringify(note));
      return note;
    });
    this.changed('feedback', result.projectId, assetId);
    return result;
  }
  listFeedback(assetId: string, status?: Feedback['status']): Feedback[] {
    return (this.db.prepare('SELECT data FROM feedback WHERE asset_id=? ORDER BY rowid').all(assetId) as { data: string }[])
      .map(row => JSON.parse(row.data) as Feedback).filter(note => !status || note.status === status);
  }
  getFeedback(id: string): Feedback {
    const row = this.db.prepare('SELECT data FROM feedback WHERE id=?').get(id) as { data: string } | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Listening note ${id} was not found.`, 404);
    return JSON.parse(row.data);
  }
  updateFeedback(id: string, input: unknown): Feedback {
    const changes = schema.feedbackUpdate.parse(input);
    const result = this.transaction(() => {
      const note = this.getFeedback(id);
      if (changes.resolvedRevisionId) this.getRevision(note.assetId, changes.resolvedRevisionId);
      const updated: Feedback = { ...note, ...changes, updatedAt: now() };
      if (updated.status === 'open') { delete updated.resolution; delete updated.resolvedRevisionId; }
      this.db.prepare('UPDATE feedback SET data=? WHERE id=?').run(JSON.stringify(updated), id);
      return updated;
    });
    this.changed('feedback', result.projectId, result.assetId);
    return result;
  }
  deleteFeedback(id: string): { id: string } {
    const note = this.getFeedback(id);
    this.db.prepare('DELETE FROM feedback WHERE id=?').run(id);
    this.changed('feedback', note.projectId, note.assetId);
    return { id };
  }

  // --- samples -------------------------------------------------------------------------------------------------------
  importSample(projectId: string, input: unknown, audio: Float32Array, sampleRate: number): SampleInfo {
    const parsed = schema.sampleImport.parse(input);
    this.getProject(projectId);
    if (!audio.length) throw new AppError('EMPTY_SAMPLE', 'The file holds no audio.');
    if (audio.length > MAX_SAMPLE_SECONDS * sampleRate) throw new AppError('SAMPLE_TOO_LONG', `A sample may last at most ${MAX_SAMPLE_SECONDS} seconds.`);
    const info: SampleInfo = {
      id: newId('sample'), projectId, name: parsed.name, sampleRate, frames: audio.length, root: parsed.root ?? 60,
      trim: parsed.trim ?? { start: 0, end: audio.length }, loop: parsed.loop ?? null, fadeIn: parsed.fadeIn ?? 0, fadeOut: parsed.fadeOut ?? 0.005, gain: parsed.gain ?? 0,
      source: parsed.source, license: parsed.license, createdAt: now(),
    };
    const problems = sampleProblems(info);
    if (problems.length) throw new AppError('INVALID_SAMPLE', problems.join(' '));
    this.db.prepare('INSERT INTO samples(id,project_id,data,audio) VALUES(?,?,?,?)').run(info.id, projectId, JSON.stringify(info), Buffer.from(audio.buffer, audio.byteOffset, audio.byteLength));
    this.changed('sample', projectId);
    return info;
  }
  listSamples(projectId: string): SampleInfo[] {
    return (this.db.prepare('SELECT data FROM samples WHERE project_id=? ORDER BY rowid').all(projectId) as { data: string }[]).map(row => JSON.parse(row.data));
  }
  getSample(id: string): SampleInfo {
    const row = this.db.prepare('SELECT data FROM samples WHERE id=?').get(id) as { data: string } | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Sample ${id} was not found.`, 404);
    return JSON.parse(row.data);
  }
  sampleAudio(id: string): Float32Array {
    const row = this.db.prepare('SELECT audio FROM samples WHERE id=?').get(id) as { audio: Uint8Array } | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Sample ${id} was not found.`, 404);
    const bytes = new Uint8Array(row.audio);
    return new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 4));
  }
  updateSample(id: string, input: unknown): SampleInfo {
    const changes = schema.sampleUpdate.parse(input);
    const updated = { ...this.getSample(id), ...changes } as SampleInfo;
    const problems = sampleProblems(updated);
    if (problems.length) throw new AppError('INVALID_SAMPLE', problems.join(' '));
    this.db.prepare('UPDATE samples SET data=? WHERE id=?').run(JSON.stringify(updated), id);
    this.changed('sample', updated.projectId);
    return updated;
  }
  /** Deletes a sample and names the assets whose current revision still plays it; their oscillators fall silent. */
  deleteSample(id: string): { id: string; usedBy: { assetId: string; name: string }[] } {
    const info = this.getSample(id);
    const marker = `"sample":"${id}"`;
    const usedBy = this.listAssets(info.projectId)
      .filter(asset => JSON.stringify(this.getRevision(asset.id, asset.headRevisionId).document).includes(marker))
      .map(asset => ({ assetId: asset.id, name: asset.name }));
    this.db.prepare('DELETE FROM samples WHERE id=?').run(id);
    this.changed('sample', info.projectId);
    return { id, usedBy };
  }
  /** Every sample of a project, ready to play. */
  sampleData(projectId: string): Map<string, SampleData> {
    return new Map(this.listSamples(projectId).map(info => [info.id, prepareSample(info, this.sampleAudio(info.id))]));
  }

  // --- saved idioms --------------------------------------------------------------------------------------------------
  saveIdiom(projectId: string, idiom: Record<string, unknown>): Record<string, unknown> {
    this.getProject(projectId);
    const entry = { ...idiom, id: newId('idiom'), projectId, createdAt: now() };
    this.db.prepare('INSERT INTO idioms(id,project_id,data) VALUES(?,?,?)').run(entry.id, projectId, JSON.stringify(entry));
    this.changed('idiom', projectId);
    return entry;
  }
  listIdioms(projectId: string): Record<string, unknown>[] {
    return (this.db.prepare('SELECT data FROM idioms WHERE project_id=? ORDER BY rowid').all(projectId) as { data: string }[]).map(row => JSON.parse(row.data));
  }
  deleteIdiom(id: string): { id: string } {
    const row = this.db.prepare('SELECT project_id FROM idioms WHERE id=?').get(id) as { project_id: string } | undefined;
    if (!row) throw new AppError('NOT_FOUND', `Idiom ${id} was not found.`, 404);
    this.db.prepare('DELETE FROM idioms WHERE id=?').run(id);
    this.changed('idiom', row.project_id);
    return { id };
  }

  // --- bundles -------------------------------------------------------------------------------------------------------
  exportProject(id: string) {
    const assets = this.listAssets(id);
    return { kind: 'sonator-project' as const, schemaVersion: 1 as const, project: this.getProject(id), assets, revisions: assets.flatMap(asset => this.listRevisions(asset.id)), runs: this.listRuns().filter(run => run.projectId === id) };
  }
  exportAsset(assetId: string) {
    const { asset } = this.getAsset(assetId);
    return { kind: 'sonator-project' as const, schemaVersion: 1 as const, project: this.getProject(asset.projectId), assets: [asset], revisions: this.listRevisions(assetId), runs: this.listRuns().filter(run => run.assetId === assetId) };
  }
  importProject(input: unknown): Project {
    const bundle = schema.projectBundle.parse(input);
    const assetIds = new Set(bundle.assets.map(asset => asset.id));
    const revisionIds = new Set(bundle.revisions.map(revision => revision.id));
    const runs = bundle.runs ?? [];
    const runIds = new Set(runs.map(run => run.id));
    if (assetIds.size !== bundle.assets.length || revisionIds.size !== bundle.revisions.length || runIds.size !== runs.length) throw new AppError('INVALID_IMPORT', 'Duplicate asset, revision or run IDs.');
    const revisionMap = new Map(bundle.revisions.map(revision => [revision.id, revision]));
    const context = { profile: bundle.project.profile as Project['profile'] };
    for (const asset of bundle.assets) {
      const head = revisionMap.get(asset.headRevisionId);
      if (asset.projectId !== bundle.project.id || head?.assetId !== asset.id) throw new AppError('INVALID_IMPORT', 'An asset has no valid head revision.');
      if (head.document.kind !== asset.kind) throw new AppError('INVALID_IMPORT', 'An asset and its document disagree about being a sound effect or music.');
    }
    for (const revision of bundle.revisions) {
      if (!assetIds.has(revision.assetId) || (revision.parentId && revisionMap.get(revision.parentId)?.assetId !== revision.assetId)) throw new AppError('INVALID_IMPORT', 'Invalid revision assignment.');
      // Profile rules may have been relaxed since a revision was saved; history only needs to be structurally sound.
      if (!validateDocument(revision.document as AudioDocument).valid) throw new AppError('INVALID_IMPORT', 'The project file contains an invalid document.');
      if (revision.runId && !runs.some(run => run.id === revision.runId && run.assetId === revision.assetId)) throw new AppError('INVALID_IMPORT', 'A revision references an invalid run.');
    }
    const checked = new Set<string>();
    for (const revision of bundle.revisions) {
      const path = new Set<string>();
      let cursor: string | null = revision.id;
      while (cursor && !checked.has(cursor)) {
        if (path.has(cursor)) throw new AppError('INVALID_IMPORT', 'The revision history contains a cycle.');
        path.add(cursor);
        cursor = revisionMap.get(cursor)!.parentId;
      }
      for (const item of path) checked.add(item);
    }
    for (const run of runs) {
      if (run.projectId !== bundle.project.id || (run.assetId && !assetIds.has(run.assetId))) throw new AppError('INVALID_IMPORT', 'A run references an invalid project or asset.');
      const reviewIds = [...run.reviews.map(review => review.revisionId), ...(run.inspectedRevisionId ? [run.inspectedRevisionId] : [])];
      if (reviewIds.some(id => !run.assetId || revisionMap.get(id)?.assetId !== run.assetId)) throw new AppError('INVALID_IMPORT', 'A run reviews an invalid revision.');
    }
    const project = this.transaction(() => {
      const project: Project = { ...(bundle.project as Project), id: newId('project'), name: `${bundle.project.name.slice(0, 151)} (Import)`, createdAt: now() };
      const assets = new Map(bundle.assets.map(asset => [asset.id, newId('asset')]));
      const revisions = new Map(bundle.revisions.map(revision => [revision.id, newId('rev')]));
      const newRunIds = new Map(runs.map(run => [run.id, newId('run')]));
      this.db.prepare('INSERT INTO projects(id,data) VALUES(?,?)').run(project.id, JSON.stringify(project));
      for (const source of [...bundle.assets].reverse()) {
        const head = revisionMap.get(source.headRevisionId)!;
        const asset: Asset = { ...source, id: assets.get(source.id)!, projectId: project.id, headRevisionId: revisions.get(source.headRevisionId)!, sourceAssetId: source.sourceAssetId ? assets.get(source.sourceAssetId) : undefined, info: describeDocument(head.document as AudioDocument) };
        this.db.prepare('INSERT INTO assets(id,project_id,data) VALUES(?,?,?)').run(asset.id, project.id, JSON.stringify(asset));
      }
      for (const source of [...bundle.revisions].reverse()) {
        const document = source.document as AudioDocument;
        const revision: Revision = { ...source, document, operations: source.operations as Revision['operations'], id: revisions.get(source.id)!, assetId: assets.get(source.assetId)!, parentId: source.parentId ? revisions.get(source.parentId)! : null, runId: source.runId ? newRunIds.get(source.runId) : undefined, validation: validateDocument(document, context) };
        this.insertRevision(revision);
      }
      for (const source of [...runs].reverse()) {
        const run: SoundRun = { ...source, id: newRunIds.get(source.id)!, projectId: project.id, assetId: source.assetId ? assets.get(source.assetId) : undefined, status: source.status === 'active' ? 'interrupted' : source.status, inspectedRevisionId: source.inspectedRevisionId ? revisions.get(source.inspectedRevisionId) : undefined, reviews: source.reviews.map(review => ({ ...review, revisionId: revisions.get(review.revisionId)! })) };
        this.putRun(run);
      }
      return project;
    });
    this.changed('project', project.id);
    return project;
  }
}
