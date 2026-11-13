import { expect } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../src/server.js';
import { DEFAULT_MASTER } from '../src/presets.js';
import { makePatch } from '../src/patch.js';
import { createSfxRenderer, renderAll } from '../src/dsp/render.js';
import type { AssetDetail, Project, SfxDocument, SfxLayer } from '../src/types.js';

export const mcpHeaders = {
  accept: 'application/json, text/event-stream',
  'content-type': 'application/json',
  'mcp-protocol-version': '2025-11-25',
};
export interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string; data?: string; mimeType?: string }[];
  structuredContent?: Record<string, unknown>;
}
const apps = new Set<FastifyInstance>();

export async function open(options: { dataDir?: string; databasePath?: string } = {}) {
  const { app, store, studio } = await createApp({ databasePath: ':memory:', logger: false, ...options });
  // The MCP transport (@hono/node-server) drains a request body Fastify already consumed and, 500 ms later, calls
  // net.Socket#destroySoon. light-my-request's mock socket lacks it, so long tests crashed; real sockets are unaffected.
  app.addHook('onRequest', async request => { const socket = request.raw.socket as { destroySoon?: () => void }; socket.destroySoon ??= () => undefined; });
  apps.add(app);
  return Object.assign(app, { store, studio });
}
export async function closeAll() {
  await Promise.all([...apps].map(app => app.close()));
  apps.clear();
}

export async function rpc<T>(app: FastifyInstance, method: string, params: unknown, id = 1): Promise<T> {
  const response = await app.inject({ method: 'POST', url: '/mcp', headers: mcpHeaders, payload: { jsonrpc: '2.0', id, method, params } });
  expect(response.statusCode, response.body).toBe(200);
  const body = response.json<{ jsonrpc: string; id: number; result: T; error?: unknown }>();
  expect(body).toMatchObject({ jsonrpc: '2.0', id });
  expect(body.error).toBeUndefined();
  return body.result;
}
/** Calls a tool and returns its JSON payload; fails the test when the tool reports an error. */
export async function call<T = Record<string, unknown>>(app: FastifyInstance, name: string, args: unknown = {}): Promise<T> {
  const result = await rpc<ToolResult>(app, 'tools/call', { name, arguments: args });
  expect(result.isError, result.content.find(item => item.type === 'text')?.text).toBeFalsy();
  return JSON.parse(result.content.findLast(item => item.type === 'text')!.text!) as T;
}
/** Calls a tool that is expected to fail and returns its error. */
export async function callError(app: FastifyInstance, name: string, args: unknown = {}): Promise<{ code: string; message: string; status: number }> {
  const result = await rpc<ToolResult>(app, 'tools/call', { name, arguments: args });
  expect(result.isError).toBe(true);
  return JSON.parse(result.content[0].text!).error;
}

export async function setup(app: FastifyInstance, asset: Record<string, unknown> = { category: 'coin', seed: 7 }) {
  const projectResponse = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Game audio' } });
  expect(projectResponse.statusCode, projectResponse.body).toBe(200);
  const project = projectResponse.json<Project>();
  const assetResponse = await app.inject({ method: 'POST', url: '/api/assets', payload: { projectId: project.id, name: 'Pickup', kind: 'sfx', ...asset } });
  expect(assetResponse.statusCode, assetResponse.body).toBe(200);
  return { project, detail: assetResponse.json<AssetDetail>() };
}

type PatchOverrides = Parameters<typeof makePatch>[0];
/** One plain layer for DSP tests: full level, no envelope shaping unless overridden. */
export function testLayer(patch: PatchOverrides = {}, overrides: Partial<SfxLayer> = {}): SfxLayer {
  return {
    id: 'a', name: 'A', muted: false, locked: false,
    patch: makePatch({ osc1: { wave: 'sine', level: 1 }, amp: { attack: 0, decay: 0.01, sustain: 1, release: 0.01 }, gain: 0, ...patch }),
    pitch: 69, start: 0, length: 0.5, velocity: 127, gain: 0, pan: 0, sends: { reverb: 0, delay: 0 }, ...overrides,
  };
}
export function testSound(layers: SfxLayer[] = [testLayer()], master: Partial<SfxDocument['master']> = {}): SfxDocument {
  return { kind: 'sfx', schemaVersion: 1, seed: 1, layers, master: { ...structuredClone(DEFAULT_MASTER), limiter: false, ...master } };
}
export const render = (doc: SfxDocument, sampleRate = 44100) => renderAll(createSfxRenderer(doc, sampleRate));
