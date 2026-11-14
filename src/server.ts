import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, join, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { Store, AppError } from './store.js';
import { compactApplyResult, createMcpServer, publicError } from './mcp.js';
import { applyOperations } from './engine.js';
import { parseMidi } from './midi.js';
import { songFromMidi } from './midi-import.js';
import { presetCatalog } from './presets.js';
import { encodePng } from './images.js';
import { COLORS, createCanvas } from './plots.js';
import { toMono } from './samples.js';
import { EXPORT_FORMATS, Studio, safeName } from './studio.js';
import { decodeWav, encodeWav } from './wav.js';
import * as schema from './contracts.js';
import type { McpAgent, McpStatus } from './types.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const revisionQuery = z.object({ revisionId: z.string().min(1).max(100).optional() }).strict();
let blankThumbnail: Buffer | undefined;

export async function createApp(options: { databasePath?: string; dataDir?: string; port?: number; logger?: boolean } = {}) {
  const dataDir = options.dataDir ?? resolve(process.env.SONATOR_DATA_DIR ?? join(root, 'data'));
  const port = options.port ?? 4318;
  const store = new Store(options.databasePath ?? join(dataDir, 'sonator.sqlite'));
  const studio = new Studio(store, dataDir);
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 16 * 1024 * 1024 });
  const clients = new Set<import('node:http').ServerResponse>();
  const mcpStatus: McpStatus = { running: true, endpoint: `http://127.0.0.1:${port}/mcp`, startedAt: new Date().toISOString(), requests: 0, toolCalls: 0, activeRequests: 0, lastRequestAt: null, agents: { claude: { connected: false, sessions: 0, lastSeenAt: null }, codex: { connected: false, sessions: 0, lastSeenAt: null }, antigravity: { connected: false, sessions: 0, lastSeenAt: null } } };
  type McpSession = { mcp: ReturnType<typeof createMcpServer>; transport: NodeStreamableHTTPServerTransport; agent: McpAgent | null; lastSeen: number; activeRequests: number; streams: number; closing: boolean };
  const sessions = new Map<string, McpSession>();
  const broadcastMcpStatus = () => {
    for (const agent of Object.values(mcpStatus.agents)) { agent.connected = false; agent.sessions = 0; }
    for (const session of sessions.values()) {
      if (!session.agent || session.closing) continue;
      const agent = mcpStatus.agents[session.agent];
      agent.connected = true; agent.sessions++;
      const lastSeen = new Date(session.lastSeen).toISOString();
      if (!agent.lastSeenAt || lastSeen > agent.lastSeenAt) agent.lastSeenAt = lastSeen;
    }
    for (const client of clients) client.write(`data: ${JSON.stringify({ type: 'mcp', status: mcpStatus })}\n\n`);
  };
  const expireSessions = async () => {
    // shortcut: clients without an open stream expire after five idle minutes; their next request must reinitialize.
    await Promise.all([...sessions.values()].filter(session => !session.activeRequests && !session.streams && Date.now() - session.lastSeen >= 300_000).map(session => session.mcp.close()));
  };
  const sessionCleanup = setInterval(() => { void expireSessions().catch(error => app.log.error(error)); }, 10_000);
  sessionCleanup.unref();
  app.decorate('sonatorStore', store);
  app.addHook('onRequest', async (request, reply) => {
    const host = request.hostname;
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return reply.code(403).send({ error: { code: 'HOST_DENIED', message: 'Only local access is allowed.' } });
    const origin = request.headers.origin;
    if (origin) {
      try {
        const parsed = new URL(origin);
        const allowedOrigins = [`http://127.0.0.1:${port}`, `http://localhost:${port}`, 'http://127.0.0.1:5173', 'http://localhost:5173'];
        if (!allowedOrigins.includes(parsed.origin)) throw new Error();
      } catch { return reply.code(403).send({ error: { code: 'ORIGIN_DENIED', message: 'This browser origin is not allowed.' } }); }
    }
  });
  app.setErrorHandler((error, _request, reply) => {
    const formatted = publicError(error);
    if (formatted.status === 500) app.log.error(error);
    reply.code(formatted.status).send({ error: { code: formatted.code, message: formatted.message } });
  });

  app.get('/api/health', () => ({ ok: true, name: 'Sonator', version: '0.1.0', mode: 'external-agent', dataDir }));
  app.get('/api/mcp/status', async (_request, reply) => { await expireSessions(); return reply.header('Cache-Control', 'no-store').send(mcpStatus); });
  app.post('/api/mcp/:action', async (request, reply) => {
    const { action } = z.object({ action: z.enum(['start', 'stop']) }).parse(request.params);
    const running = action === 'start';
    if (running !== mcpStatus.running) {
      mcpStatus.running = running;
      mcpStatus.startedAt = running ? new Date().toISOString() : null;
      if (!running) {
        for (const session of sessions.values()) session.closing = true;
        await Promise.all([...sessions.values()].filter(session => !session.activeRequests).map(session => session.mcp.close()));
      }
      broadcastMcpStatus();
    }
    return reply.header('Cache-Control', 'no-store').send(mcpStatus);
  });
  app.get('/api/presets', () => presetCatalog());
  app.get('/api/projects', () => store.listProjects());
  app.get('/api/projects/overview', (_request, reply) => reply.header('Cache-Control', 'no-store').send(store.projectOverview()));
  app.post('/api/projects', request => store.createProject(request.body));
  app.patch<{ Params: { id: string } }>('/api/projects/:id', request => store.updateProject(request.params.id, request.body));
  app.delete<{ Params: { id: string } }>('/api/projects/:id', request => store.deleteProject(request.params.id));
  app.get<{ Querystring: { projectId: string; q?: string; kind?: string } }>('/api/assets', request => {
    if (!request.query.projectId) throw new AppError('PROJECT_REQUIRED', 'projectId is required.');
    const input = schema.assetSearch.parse(request.query);
    return store.listAssets(input.projectId, input.q, input.kind);
  });
  app.post('/api/assets', request => store.createAsset(request.body));
  app.get<{ Params: { id: string } }>('/api/assets/:id', request => store.getAsset(request.params.id));
  app.patch<{ Params: { id: string } }>('/api/assets/:id', request => store.updateAsset(request.params.id, request.body));
  app.delete<{ Params: { id: string } }>('/api/assets/:id', request => store.deleteAsset(request.params.id));
  app.post<{ Params: { id: string } }>('/api/assets/:id/operations', request => store.apply(request.params.id, request.body));
  app.get<{ Params: { id: string }; Querystring: { summary?: string } }>('/api/assets/:id/revisions', request => {
    const { summary } = z.object({ summary: z.enum(['true', 'false']).optional() }).strict().parse(request.query);
    return summary === 'true' ? store.listRevisionSummaries(request.params.id) : store.listRevisions(request.params.id);
  });
  app.get<{ Params: { id: string; revisionId: string } }>('/api/assets/:id/revisions/:revisionId', request => store.getRevision(request.params.id, request.params.revisionId));
  app.post<{ Params: { id: string } }>('/api/assets/:id/restore', request => store.restore(request.params.id, request.body));
  app.post<{ Params: { id: string } }>('/api/assets/:id/variant', request => {
    const body = z.object({ name: z.string().trim().min(1).max(160) }).strict().parse(request.body);
    return store.createVariant(request.params.id, body.name);
  });

  // Rendered views of a revision. They depend on the revision, the project's samples and its loudness targets, so the
  // browser revalidates them with an ETag of all three: unchanged views cost a 304, a changed sample refreshes them.
  const fresh = (request: { headers: Record<string, string | string[] | undefined> }, reply: import('fastify').FastifyReply, tag: string) => {
    reply.header('Cache-Control', 'no-cache').header('ETag', tag);
    if (request.headers['if-none-match'] !== tag) return false;
    void reply.code(304).send();
    return true;
  };
  app.get<{ Params: { id: string } }>('/api/assets/:id/thumbnail', async (request, reply) => {
    const { revisionId } = revisionQuery.parse(request.query);
    if (fresh(request, reply, studio.renderTag(request.params.id, revisionId))) return reply;
    try {
      return reply.type('image/png').send(await studio.thumbnail(request.params.id, revisionId));
    } catch (error) {
      // Lists must not break on an asset that cannot be rendered; show an empty card instead.
      if (!(error instanceof AppError) || !['NOT_AVAILABLE', 'INVALID_DOCUMENT'].includes(error.code)) throw error;
      blankThumbnail ??= encodePng(createCanvas(240, 80, COLORS.panel));
      return reply.type('image/png').removeHeader('ETag').send(blankThumbnail);
    }
  });
  app.get<{ Params: { id: string } }>('/api/assets/:id/audio', async (request, reply) => {
    const { revisionId } = revisionQuery.parse(request.query);
    if (fresh(request, reply, studio.renderTag(request.params.id, revisionId))) return reply;
    const { left, right, sampleRate } = await studio.render(request.params.id, revisionId);
    return reply.type('audio/wav').send(Buffer.from(encodeWav(left, right, sampleRate)));
  });
  app.get<{ Params: { id: string } }>('/api/assets/:id/analysis', async (request, reply) => {
    const { revisionId } = revisionQuery.parse(request.query);
    if (fresh(request, reply, studio.renderTag(request.params.id, revisionId))) return reply;
    return reply.send((await studio.render(request.params.id, revisionId)).report);
  });
  app.get<{ Params: { id: string } }>('/api/assets/:id/inspect.png', async (request, reply) => {
    const query = z.object({
      revisionId: z.string().min(1).max(100).optional(), compareTo: z.string().min(1).max(100).optional(),
      from: z.coerce.number().int().min(1).optional(), to: z.coerce.number().int().min(1).optional(),
    }).strict().parse(request.query);
    const inspection = await studio.inspect(request.params.id, { revisionId: query.revisionId, compareTo: query.compareTo, ...(query.from && query.to ? { bars: { from: query.from, to: query.to } } : {}) });
    return reply.type('image/png').header('Cache-Control', 'no-cache').send(inspection.images[0].png);
  });
  app.get<{ Params: { id: string } }>('/api/assets/:id/export', async (request, reply) => {
    const query = z.object({
      format: z.enum(EXPORT_FORMATS).default('wav'), bitDepth: z.coerce.number().pipe(z.union([z.literal(16), z.literal(24)])).optional(),
      channels: z.coerce.number().pipe(z.union([z.literal(1), z.literal(2)])).optional(),
      sampleRate: z.coerce.number().pipe(z.union([z.literal(44100), z.literal(48000)])).optional(),
      loop: z.enum(['off', 'cut', 'wrap']).optional(), track: z.string().min(1).max(100).optional(),
      quality: z.coerce.number().int().min(0).max(10).optional(),
    }).strict().parse(request.query);
    if (query.format === 'adaptive') throw new AppError('USE_EXPORT_FILES', 'An adaptive export has many files; use POST /api/assets/:id/export-files.');
    const { files } = await studio.buildExport(request.params.id, query);
    const [file] = files;
    return reply.type(file.mime).header('Content-Disposition', `attachment; filename="${safeName(file.name.replace(/\.[a-z.]+$/, '')) || 'asset'}${file.name.slice(file.name.indexOf('.'))}"`).send(file.bytes);
  });
  // Exports with several files (adaptive bundles, stems with metadata) are written to disk; the reply lists them.
  app.post<{ Params: { id: string } }>('/api/assets/:id/export-files', async request => {
    const body = z.object({
      format: z.enum(EXPORT_FORMATS), bitDepth: z.union([z.literal(16), z.literal(24)]).optional(), channels: z.union([z.literal(1), z.literal(2)]).optional(),
      sampleRate: z.union([z.literal(44100), z.literal(48000)]).optional(), loop: z.enum(['off', 'cut', 'wrap']).optional(), track: z.string().min(1).max(100).optional(),
      quality: z.number().int().min(0).max(10).optional(), metadata: z.boolean().optional(), audio: z.enum(['wav', 'ogg']).optional(),
      outputDir: z.string().min(1).max(1000).optional(),
    }).strict().parse(request.body);
    if (body.outputDir !== undefined && !isAbsolute(body.outputDir)) throw new AppError('INVALID_PATH', 'outputDir must be an absolute path.');
    const { asset } = store.getAsset(request.params.id);
    const dir = body.outputDir ? resolve(body.outputDir) : join(dataDir, 'exports');
    const { files } = await studio.buildExport(request.params.id, body, safeName(asset.name) || 'asset');
    mkdirSync(dir, { recursive: true });
    return { files: files.map(file => { const path = join(dir, file.name); writeFileSync(path, file.bytes); return { path, bytes: file.bytes.length }; }) };
  });
  app.get<{ Params: { id: string } }>('/api/assets/:id/score', async request => {
    const query = z.object({ from: z.coerce.number().int().min(1).optional(), to: z.coerce.number().int().min(1).optional(), revisionId: z.string().min(1).max(100).optional() }).strict().parse(request.query);
    return studio.score(request.params.id, { from: query.from, to: query.to }, query.revisionId);
  });
  // Level helpers for the mixer: the same computations as normalize_loudness and balance_mix.
  const editBody = z.object({ expectedRevision: z.string().min(1).max(100), requestId: z.string().min(1).max(100), target: z.number().min(-40).max(0).optional() }).strict();
  app.post<{ Params: { id: string } }>('/api/assets/:id/normalize', async request => {
    const body = editBody.parse(request.body);
    const level = await studio.normalizeGain(request.params.id, body.target);
    // Already on target: no revision that changes nothing (a stale expectedRevision still gets its conflict).
    const head = store.getAsset(request.params.id).revision;
    if (head.id === body.expectedRevision && head.document.master.gain === level.gain) return { changed: false, revisionId: head.id, level };
    const result = store.apply(request.params.id, { expectedRevision: body.expectedRevision, requestId: body.requestId, label: `Normalized to ${level.target} ${level.unit}`, editScope: { allowMixChanges: true }, operations: [{ op: 'set_master', gain: level.gain }] });
    return { ...compactApplyResult(result), level };
  });
  app.post<{ Params: { id: string } }>('/api/assets/:id/balance', async request => {
    const body = editBody.parse(request.body);
    const balance = await studio.balanceTracks(request.params.id);
    const { asset, revision } = store.getAsset(request.params.id);
    const candidate = balance.operations.length ? applyOperations(revision.document, balance.operations, { allowMixChanges: true }).document : revision.document;
    const level = await studio.gainFor(asset.projectId, candidate, body.target);
    const operations = [...balance.operations, ...(level.gain !== candidate.master.gain ? [{ op: 'set_master' as const, gain: level.gain }] : [])];
    if (!operations.length) {
      if (revision.id !== body.expectedRevision) throw new AppError('REVISION_CONFLICT', 'The asset has changed in the meantime. Reload the current revision.', 409);
      return { changed: false, revisionId: revision.id, tracks: balance.tracks, level };
    }
    const result = store.apply(request.params.id, { expectedRevision: body.expectedRevision, requestId: body.requestId, label: 'Mix balanced', editScope: { allowMixChanges: true }, operations });
    return { ...compactApplyResult(result), tracks: balance.tracks, level };
  });
  // Listening notes.
  app.get<{ Params: { id: string } }>('/api/assets/:id/feedback', request => store.listFeedback(request.params.id));
  app.post<{ Params: { id: string } }>('/api/assets/:id/feedback', request => store.addFeedback(request.params.id, request.body));
  app.patch<{ Params: { id: string } }>('/api/feedback/:id', request => store.updateFeedback(request.params.id, request.body));
  app.delete<{ Params: { id: string } }>('/api/feedback/:id', request => store.deleteFeedback(request.params.id));
  // Samples and MIDI files arrive as base64 inside JSON, like project imports.
  app.get<{ Params: { id: string } }>('/api/projects/:id/samples', request => store.listSamples(request.params.id));
  app.post<{ Params: { id: string } }>('/api/projects/:id/samples', { bodyLimit: 96 * 1024 * 1024 }, request => {
    const body = z.object({ data: z.string().min(1) }).passthrough().parse(request.body);
    const { data, ...settings } = body;
    const decoded = decodeWav(new Uint8Array(Buffer.from(data, 'base64')));
    return store.importSample(request.params.id, settings, toMono(decoded.left, decoded.right), decoded.sampleRate);
  });
  app.patch<{ Params: { id: string } }>('/api/samples/:id', request => store.updateSample(request.params.id, request.body));
  app.delete<{ Params: { id: string } }>('/api/samples/:id', request => store.deleteSample(request.params.id));
  // Playable sample audio for the editor's own renderer: trimmed, faded mono floats as base64.
  app.get<{ Params: { id: string } }>('/api/projects/:id/samples/prepared', request => {
    const prepared = studio.samplesFor(request.params.id);
    return { signature: prepared.signature, samples: Object.fromEntries([...prepared.data].map(([id, sample]) => [id, { sampleRate: sample.sampleRate, root: sample.root, loopStart: sample.loopStart, loopEnd: sample.loopEnd, data: Buffer.from(sample.data.buffer, sample.data.byteOffset, sample.data.byteLength).toString('base64') }])) };
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/import-midi', { bodyLimit: 8 * 1024 * 1024 }, request => {
    const body = z.object({ name: z.string().trim().min(1).max(160), data: z.string().min(1), patternBars: z.number().int().min(1).max(16).optional() }).strict().parse(request.body);
    const { document, report } = songFromMidi(parseMidi(new Uint8Array(Buffer.from(body.data, 'base64'))), { patternBars: body.patternBars });
    return { ...store.createAssetFromDocument({ projectId: request.params.id, name: body.name, label: 'Imported from MIDI' }, document, 'import'), import: report };
  });
  app.get<{ Params: { id: string } }>('/api/projects/:id/export', (request, reply) => reply.type('application/json').header('Content-Disposition', 'attachment; filename="project.sonator.json"').send(store.exportProject(request.params.id)));
  // shortcut: project imports are capped at 128 MiB; use a streaming container for larger histories.
  app.post('/api/projects/import', { bodyLimit: 128 * 1024 * 1024 }, request => {
    const input = z.object({ project: z.unknown() }).strict().parse(request.body);
    return store.importProject(input.project);
  });
  app.get('/api/runs', () => store.listRuns());
  app.get('/api/events', (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    reply.raw.write(': sonator connected\n\n');
    reply.raw.write(`data: ${JSON.stringify({ type: 'mcp', status: mcpStatus })}\n\n`);
    clients.add(reply.raw);
    const heartbeat = setInterval(() => reply.raw.write(': heartbeat\n\n'), 25000);
    reply.raw.on('close', () => { clearInterval(heartbeat); clients.delete(reply.raw); });
  });
  store.on('change', event => { for (const client of clients) client.write(`data: ${JSON.stringify(event)}\n\n`); });

  app.route({ method: ['POST', 'GET', 'DELETE'], url: '/mcp', handler: async (request, reply) => {
    if (!mcpStatus.running && request.method !== 'DELETE') {
      const id = z.object({ id: z.union([z.string(), z.number()]).optional() }).passthrough().safeParse(request.body);
      return reply.code(503).send({ jsonrpc: '2.0', id: id.success ? id.data.id ?? null : null, error: { code: -32000, message: 'The MCP server is stopped. Start it in Sonator.' } });
    }
    await expireSessions();
    const sessionId = request.headers['mcp-session-id'];
    if (sessionId !== undefined && typeof sessionId !== 'string') throw new AppError('INVALID_SESSION', 'Invalid MCP session.');
    let session = sessionId ? sessions.get(sessionId) : undefined;
    if (sessionId && (!session || session.closing)) return reply.code(404).send({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'MCP session ended. Please reconnect.' } });
    if (!session && request.method !== 'POST') return reply.code(405).header('Allow', 'POST').send({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Without an MCP session, use POST.' } });
    const method = typeof request.body === 'object' && request.body !== null && 'method' in request.body ? request.body.method : undefined;
    if (!session) {
      const mcp = createMcpServer(store, studio, join(dataDir, 'exports'), `http://127.0.0.1:${port}`);
      const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: method === 'initialize' ? randomUUID : undefined, enableJsonResponse: true, onsessioninitialized: id => { sessions.set(id, created); } });
      const created: McpSession = { mcp, transport, agent: null, lastSeen: Date.now(), activeRequests: 0, streams: 0, closing: false };
      mcp.server.onclose = () => { if (transport.sessionId) { sessions.delete(transport.sessionId); broadcastMcpStatus(); } };
      try { await mcp.connect(transport); } catch (error) { await mcp.close(); throw error; }
      session = created;
    }
    const current = session;
    const post = request.method === 'POST'; const stream = request.method === 'GET';
    current.lastSeen = Date.now();
    if (post) {
      current.activeRequests++; mcpStatus.requests++; mcpStatus.activeRequests++;
      if (method === 'tools/call') mcpStatus.toolCalls++;
      mcpStatus.lastRequestAt = new Date().toISOString();
    }
    if (stream) current.streams++;
    broadcastMcpStatus();
    try {
      reply.hijack();
      await current.transport.handleRequest(request.raw, reply.raw, request.body);
      if (method === 'initialize') {
        const name = current.mcp.server.getClientVersion()?.name.toLowerCase();
        current.agent = name?.includes('antigravity') ? 'antigravity' : name?.includes('claude') ? 'claude' : name?.includes('codex') ? 'codex' : null;
      }
    } finally {
      if (post) { current.activeRequests--; mcpStatus.activeRequests--; }
      if (stream) current.streams--;
      if (!current.transport.sessionId || !current.mcp.server.getClientVersion() || current.closing && !current.activeRequests) await current.mcp.close();
      broadcastMcpStatus();
    }
  } });

  const webDir = join(root, 'dist', 'web');
  if (existsSync(webDir)) await app.register(fastifyStatic, { root: webDir, index: 'index.html' });
  else app.get('/', (_request, reply) => reply.type('text/html').send('<p>Sonator is running. Run <code>npm run build</code> first to open the editor.</p>'));
  app.addHook('preClose', async () => { clearInterval(sessionCleanup); for (const client of clients) client.end(); clients.clear(); await Promise.all([...sessions.values()].map(session => session.mcp.close())); });
  app.addHook('onClose', async () => { store.close(); });
  return { app, store, studio };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const port = z.coerce.number().int().min(1024).max(65535).parse(process.env.PORT ?? 4318);
  const { app } = await createApp({ port, logger: true });
  try { await app.listen({ host: '127.0.0.1', port }); }
  catch (error) { app.log.error(error); await app.close(); process.exitCode = 1; }
  const shutdown = async () => { await app.close(); process.exit(0); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
