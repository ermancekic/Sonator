import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../src/types.js';
import { call, callError, closeAll, open, rpc, type ToolResult } from './helpers.js';

// A stand-in for CLAP that needs no download: "bright" texts match audio with many zero crossings.
vi.mock('../src/clap.js', async () => {
  const actual = await vi.importActual<typeof import('../src/clap.js')>('../src/clap.js');
  return {
    ...actual,
    loadClap: async () => ({
      embedText: async (texts: string[]) => texts.map(text => (text.includes('bright') ? Float32Array.from([1, 0]) : Float32Array.from([0, 1]))),
      embedAudio: async (clips: Float32Array[]) => clips.map(clip => {
        let crossings = 0;
        for (let i = 1; i < clip.length; i++) if ((clip[i - 1] < 0) !== (clip[i] < 0)) crossings++;
        const rate = Math.min(1, crossings / Math.max(1, clip.length) * 20);
        return Float32Array.from([rate, 1 - rate]);
      }),
    }),
  };
});

afterEach(closeAll);

describe('sfx_search', () => {
  it('ranks generator seeds and mutations against a description and returns recipes with images', async () => {
    const app = await open();
    const project = await call<Project>(app, 'create_project', { name: 'Search' });
    const result = await rpc<ToolResult>(app, 'tools/call', { name: 'sfx_search', arguments: { projectId: project.id, prompt: 'a bright blip', category: 'blip', count: 6, keep: 2 } });
    expect(result.isError).toBeFalsy();
    expect(result.content.filter(item => item.type === 'image')).toHaveLength(2);
    const summary = JSON.parse(result.content.at(-1)!.text!) as { candidates: number; best: { rank: number; score: number; recipe: { create_asset: { category: string; seed: number } } }[] };
    expect(summary.candidates).toBe(6);
    expect(summary.best.map(entry => entry.rank)).toEqual([1, 2]);
    expect(summary.best[0].score).toBeGreaterThanOrEqual(summary.best[1].score);
    expect(summary.best[0].recipe.create_asset.category).toBe('blip');
    const created = await call<{ asset: { id: string } }>(app, 'create_asset', { projectId: project.id, name: 'Pick', kind: 'sfx', ...summary.best[0].recipe.create_asset });
    const mutations = await rpc<ToolResult>(app, 'tools/call', { name: 'sfx_search', arguments: { projectId: project.id, prompt: 'bright', baseAssetId: created.asset.id, count: 4, keep: 1 } });
    const best = JSON.parse(mutations.content.at(-1)!.text!).best[0];
    expect(best.recipe).toMatchObject({ baseAssetId: created.asset.id, op: { op: 'sfx_mutate' } });
    // Arguments the schema rejects come back as a tool error before the search starts.
    expect((await rpc<ToolResult>(app, 'tools/call', { name: 'sfx_search', arguments: { projectId: project.id, prompt: 'x' } })).isError).toBe(true);
    expect((await callError(app, 'sfx_search', { projectId: project.id, prompt: 'bright', baseAssetId: 'asset_missing' })).code).toBe('NOT_FOUND');
  });
});
