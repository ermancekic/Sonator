import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOggComments } from '../src/encode.js';
import { createSongRenderer, renderAll } from '../src/dsp/render.js';
import { createDocument, applyOperations, fullScope } from '../src/engine.js';
import { encodeMidi } from '../src/midi.js';
import { encodeWav } from '../src/wav.js';
import type { AnalysisReport, MusicDocument, Project } from '../src/types.js';
import { call, callError, closeAll, open, rpc, type ToolResult } from './helpers.js';

afterEach(closeAll);
// These tests render whole songs several times (stems, seams, exports); under a full parallel run they need time.
vi.setConfig({ testTimeout: 60_000 });

type App = Awaited<ReturnType<typeof open>>;
async function project(app: App, preset = 'synthwave') {
  return call<Project>(app, 'create_project', { name: 'Features', preset });
}
/** A planned 20-bar song with a chord track, following bass and arpeggio, a melody and drums. */
async function plannedSong(app: App, projectId: string) {
  const created = await call<{ asset: { id: string }; revision: { id: string } }>(app, 'create_asset', {
    projectId, name: 'Planned', kind: 'music', bpm: 120, key: { tonic: 'A', scale: 'minor' }, bars: 20,
    tracks: [{ id: 'lead', preset: 'soft-lead' }, { id: 'arp', preset: 'pluck' }, { id: 'bass', preset: 'sub-bass' }, { id: 'drums', kind: 'drums', kit: 'electro' }],
  });
  const result = await call<{ revisionId: string }>(app, 'apply_operations', {
    assetId: created.asset.id, expectedRevision: created.revision.id, requestId: 'plan', editScope: { allowStructureChanges: true, allowSongSettings: true, allowMixChanges: true },
    operations: [
      { op: 'set_plan', sections: [{ name: 'A', from: 1, to: 8, energy: 2 }, { name: 'B', from: 9, to: 16, energy: 4 }, { name: 'hit', from: 17, to: 18, kind: 'stinger' }], roles: [{ trackId: 'lead', role: 'melody', low: 'C4', high: 'C6' }, { trackId: 'bass', role: 'bass' }], chords: 'i | VI | III | VII | i | VI | III | V7 | i | VI | III | VII | i | VI | III | V7 | i | i | VI | V7' },
      { op: 'add_pattern', trackId: 'bass', id: 'R', follow: 'chord' },
      { op: 'write_notes', trackId: 'bass', patternId: 'R', relativeTo: 'chord', octave: 2, lines: ['1:4 1:4 5:4 8:4'] },
      { op: 'arrange', trackId: 'bass', sequence: 'R R R R R R R R R R R R R R R R R R R R' },
      { op: 'add_pattern', trackId: 'arp', id: 'P', follow: 'chord' },
      { op: 'write_notes', trackId: 'arp', patternId: 'P', lines: ['(A3:2 C4:2 E4:2 C4:2)!2'] },
      { op: 'arrange', trackId: 'arp', sequence: '. . . . P P P P P P P P P P P P P P P P' },
      { op: 'add_pattern', trackId: 'lead', id: 'M', bars: 2 },
      { op: 'write_notes', trackId: 'lead', patternId: 'M', lines: ['A4:4 C5:4 E5:6 r:2 | D5:4 C5:4 B4:4 r:4'] },
      { op: 'arrange', trackId: 'lead', sequence: '. . . . M _ M _ M _ M _ M _ M _ . . . .' },
      { op: 'add_pattern', trackId: 'drums', id: 'D' },
      { op: 'write_drums', trackId: 'drums', patternId: 'D', lanes: { kick: 'x---x---x---x---', snare: '----x-------x---', hat: '[x-x-]!4' } },
      { op: 'arrange', trackId: 'drums', sequence: '. . . . D D D D D D D D D D D D D D D D' },
      { op: 'song_settings', loop: { from: 1, to: 16 } },
    ],
  });
  return { assetId: created.asset.id, revisionId: result.revisionId };
}

describe('composing with a plan', () => {
  it('reports the plan, the critic, Roman numerals, audibility and an overview for long songs', async () => {
    const app = await open();
    const { id } = await project(app);
    const song = await plannedSong(app, id);
    const result = await rpc<ToolResult>(app, 'tools/call', { name: 'inspect_asset', arguments: { assetId: song.assetId } });
    const summary = JSON.parse(result.content.at(-1)!.text!) as { analysis: AnalysisReport; images: { view: string }[] };
    expect(summary.images.map(image => image.view)).toEqual(['score', 'overview']);
    const music = summary.analysis.music!;
    // Bars 1-4 have only the bass (root and fifth): power chords. From bar 5 the arpeggio fills in the triads.
    expect(music.romans!.slice(0, 4)).toEqual(['I5', 'VI5', 'III5', 'VII5']);
    expect(music.romans![4]).toBe('i');
    expect(music.plan!.sections.map(section => section.name)).toEqual(['A', 'B', 'hit']);
    expect(music.plan!.sections[1].energyDb).toBeGreaterThan(music.plan!.sections[0].energyDb);
    expect(music.critic!.metrics.roles).toContain('lead=melody');
    expect(music.critic!.metrics.bassRootPct).toBe(100);
    expect(Array.isArray(music.critic!.findings)).toBe(true);
    expect(music.audibility!.map(entry => entry.id).sort()).toEqual(['arp', 'bass', 'drums', 'lead']);
    expect(music.loopSeam).toMatchObject({ typicalJumpDb: expect.any(Number), clickDb: expect.any(Number) });
    expect(summary.analysis.sharpness).toBeGreaterThan(0);
    // The chords sound as planned: the following bass and arpeggio play them.
    expect(music.plan!.chords.filter(entry => entry.bar <= 16)).toEqual([]);
  });
  it('reads the score bar by bar as it sounds', async () => {
    const app = await open();
    const { id } = await project(app);
    const song = await plannedSong(app, id);
    const score = await call<{ rows: { bar: number; section?: string; chord: { planned?: string; heard?: string }; tracks: Record<string, unknown> }[] }>(app, 'read_score', { assetId: song.assetId, bars: { from: 5, to: 6 } });
    expect(score.rows.map(row => row.bar)).toEqual([5, 6]);
    expect(score.rows[0]).toMatchObject({ section: 'A', chord: { planned: 'i' } });
    expect(score.rows[1].tracks.bass).toBe('F2:4 F2:4 C3:4 F3:4');
    expect(score.rows[0].tracks.drums).toMatchObject({ kick: 'x---x---x---x---' });
    // A range past the end is cut to the song; one that starts after it is an error.
    expect((await call<{ bars: { to: number } }>(app, 'read_score', { assetId: song.assetId, bars: { from: 17, to: 40 } })).bars.to).toBe(20);
    expect((await callError(app, 'read_score', { assetId: song.assetId, bars: { from: 25, to: 30 } })).code).toBe('INVALID_BARS');
    // A strummed chord has notes between the grid steps; the row lists them instead of dropping them silently.
    const strummed = await call<{ revisionId: string }>(app, 'apply_operations', {
      assetId: song.assetId, expectedRevision: song.revisionId, requestId: 'strum', editScope: { allowStructureChanges: true },
      operations: [{ op: 'add_pattern', trackId: 'lead', id: 'S' }, { op: 'write_notes', trackId: 'lead', patternId: 'S', lines: ['[A3 C4 E4]:16'] }, { op: 'transform_notes', trackId: 'lead', patternId: 'S', strum: 6 }, { op: 'arrange', trackId: 'lead', sequence: 'S', from: 19 }],
    });
    const rows = (await call<{ rows: { bar: number; offGrid?: Record<string, string> }[] }>(app, 'read_score', { assetId: song.assetId, bars: { from: 19, to: 19 }, revisionId: strummed.revisionId })).rows;
    expect(rows[0].offGrid?.lead).toMatch(/^(C4|E4)@1\.\d+/);
  });
});

// What the level actions do is tested at Studio's interface (levels.test.ts); here only the replies of the tools and routes.
describe('level tools and routes', () => {
  const compact = ['assetId', 'revisionId', 'parentId', 'label', 'info', 'diff', 'validation'];
  it('answer agents over MCP and the editor over REST; balance_mix names the head when nothing changes and reports a stale revision', async () => {
    const app = await open();
    const { id } = await project(app);
    const song = await plannedSong(app, id);
    const tool = <T = Record<string, unknown>>(name: string, args: Record<string, unknown>) => call<T & { revisionId: string }>(app, name, { assetId: song.assetId, ...args });
    const normalized = await tool('normalize_loudness', { expectedRevision: song.revisionId, requestId: 'norm' });
    expect(Object.keys(normalized)).toEqual([...compact, 'level']);
    expect(Object.keys(await tool('normalize_loudness', { expectedRevision: normalized.revisionId, requestId: 'norm-again' }))).toEqual(['changed', 'revisionId', 'level']);
    const balanced = await tool('balance_mix', { expectedRevision: normalized.revisionId, requestId: 'balance' });
    expect(Object.keys(balanced)).toEqual([...compact, 'tracks', 'reference', 'level']);
    const again = await tool('balance_mix', { expectedRevision: balanced.revisionId, requestId: 'balance-again' });
    expect(Object.keys(again)).toEqual(['changed', 'revisionId', 'tracks', 'reference', 'level']);
    expect(again).toMatchObject({ changed: false, revisionId: balanced.revisionId, reference: 'lead' });
    expect(await callError(app, 'balance_mix', { assetId: song.assetId, expectedRevision: song.revisionId, requestId: 'balance-stale' })).toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    // The editor's level buttons: a human edits, and the balance reply carries no reference.
    const press = async (action: 'normalize' | 'balance', payload: Record<string, unknown>) => {
      const response = await app.inject({ method: 'POST', url: `/api/assets/${song.assetId}/${action}`, payload });
      return { status: response.statusCode, body: response.json() as Record<string, unknown> & { revisionId: string } };
    };
    const quieter = (await press('normalize', { expectedRevision: balanced.revisionId, requestId: 'rest-1', target: -18 })).body;
    expect(Object.keys(quieter)).toEqual([...compact, 'level']);
    expect(quieter.label).toBe('Normalized to -18 LUFS');
    expect(Object.keys((await press('normalize', { expectedRevision: quieter.revisionId, requestId: 'rest-2', target: -18 })).body)).toEqual(['changed', 'revisionId', 'level']);
    const louder = (await press('balance', { expectedRevision: quieter.revisionId, requestId: 'rest-3' })).body;
    expect(Object.keys(louder)).toEqual([...compact, 'tracks', 'level']);
    expect(Object.keys((await press('balance', { expectedRevision: louder.revisionId, requestId: 'rest-4' })).body)).toEqual(['changed', 'revisionId', 'tracks', 'level']);
    expect((await press('balance', { expectedRevision: song.revisionId, requestId: 'rest-5' })).status).toBe(409);
    expect((await call<{ revision: { actor: string; label: string } }>(app, 'get_asset', { assetId: song.assetId })).revision).toMatchObject({ actor: 'human', label: 'Mix balanced' });
  });

  it('apply a mix preset over MCP and refuse a preset that does not exist', async () => {
    const app = await open();
    const { id } = await project(app);
    const song = await plannedSong(app, id);
    const result = await call<{ revisionId: string; label: string }>(app, 'apply_mix_preset', { assetId: song.assetId, expectedRevision: song.revisionId, requestId: 'mix', preset: 'synthwave' });
    expect(Object.keys(result)).toEqual([...compact, 'level']);
    expect(result.label).toBe('Mix preset synthwave');
    const unknown = await rpc<ToolResult>(app, 'tools/call', { name: 'apply_mix_preset', arguments: { assetId: song.assetId, expectedRevision: result.revisionId, requestId: 'mix-2', preset: 'nope' } });
    expect(unknown.isError).toBe(true);
  });
});

describe('listening notes', () => {
  it('shows open notes to the agent and blocks completion until they are resolved', async () => {
    const app = await open();
    const { id } = await project(app);
    const created = await call<{ asset: { id: string }; revision: { id: string } }>(app, 'create_asset', { projectId: id, name: 'Coin', kind: 'sfx', category: 'coin', seed: 4 });
    const note = (await app.inject({ method: 'POST', url: `/api/assets/${created.asset.id}/feedback`, payload: { text: 'Shorter tail please', timeSec: 0.2 } })).json();
    expect(note).toMatchObject({ status: 'open', text: 'Shorter tail please' });
    const thumbs = (await app.inject({ method: 'POST', url: `/api/assets/${created.asset.id}/feedback`, payload: { rating: 'up' } })).json();
    expect(thumbs.status).toBe('resolved');
    const run = await call<{ id: string; openFeedback: unknown[] }>(app, 'start_run', { projectId: id, assetId: created.asset.id, prompt: 'Shorten the tail' });
    expect(run.openFeedback).toHaveLength(1);
    const inspection = await rpc<ToolResult>(app, 'tools/call', { name: 'inspect_asset', arguments: { assetId: created.asset.id, runId: run.id } });
    expect(JSON.parse(inspection.content.at(-1)!.text!).openFeedback).toHaveLength(1);
    await call(app, 'record_review', { runId: run.id, revisionId: created.revision.id, observations: 'Tail checked.', issues: [] });
    expect((await callError(app, 'finish_run', { runId: run.id, status: 'completed' })).code).toBe('FEEDBACK_OPEN');
    const resolved = await call<{ status: string; resolution: string }>(app, 'resolve_feedback', { noteId: note.id, resolution: 'Decay shortened to 0.2 s.' });
    expect(resolved).toMatchObject({ status: 'resolved', resolution: 'Decay shortened to 0.2 s.' });
    expect((await call<{ status: string }>(app, 'finish_run', { runId: run.id, status: 'completed' })).status).toBe('completed');
    expect((await call<{ notes: unknown[] }>(app, 'get_feedback', { assetId: created.asset.id })).notes).toHaveLength(2);
  });
});

describe('exports for games', () => {
  it('writes loop points into Ogg files, metadata, adaptive bundles and sprites', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sonator-features-'));
    try {
      const app = await open({ dataDir: dir });
      const { id } = await project(app);
      const song = await plannedSong(app, id);
      await call(app, 'apply_operations', { assetId: song.assetId, expectedRevision: song.revisionId, requestId: 'layers', editScope: { allowMixChanges: true }, operations: [{ op: 'update_track', trackId: 'arp', intensity: 2 }, { op: 'update_track', trackId: 'lead', intensity: 3 }] });
      const ogg = await call<{ files: { path: string }[] }>(app, 'export_asset', { assetId: song.assetId, format: 'ogg', loop: 'wrap', metadata: true, outputDir: join(dir, 'game') });
      const comments = readOggComments(new Uint8Array(readFileSync(ogg.files[0].path))).comments;
      expect(Number(comments.LOOPSTART)).toBe(0);
      expect(Number(comments.LOOPLENGTH)).toBe(Math.round(16 * 2 * 44100));
      const meta = JSON.parse(readFileSync(ogg.files[1].path, 'utf8'));
      expect(meta).toMatchObject({ bpm: 120, beatsPerBar: 4, loop: { startSample: 0 }, engines: { godot: { bpm: 120, loop: true } } });
      const adaptive = await call<{ files: { path: string }[] }>(app, 'export_asset', { assetId: song.assetId, format: 'adaptive', outputDir: join(dir, 'adaptive') });
      const names = adaptive.files.map(file => file.path.split(/[\\/]/).at(-1));
      expect(names).toEqual(expect.arrayContaining(['Planned.loop.ogg', 'Planned.section-a.ogg', 'Planned.section-b.ogg', 'Planned.stinger-hit.ogg', 'Planned.layer-1.ogg', 'Planned.layer-2.ogg', 'Planned.layer-3.ogg', 'Planned.adaptive.json', 'Planned.godot.gd']));
      const manifest = JSON.parse(readFileSync(join(dir, 'adaptive', 'Planned.adaptive.json'), 'utf8'));
      expect(manifest.files.find((file: { role: string }) => file.role === 'stinger')).toMatchObject({ loop: false, bars: 2 });
      expect(readFileSync(join(dir, 'adaptive', 'Planned.godot.gd'), 'utf8')).toContain('AudioStreamInteractive.new()');
      const a = await call<{ asset: { id: string } }>(app, 'create_asset', { projectId: id, name: 'Step', kind: 'sfx', category: 'hit', seed: 1 });
      const b = await call<{ asset: { id: string } }>(app, 'create_asset', { projectId: id, name: 'Step', kind: 'sfx', category: 'hit', seed: 2 });
      const sprite = await call<{ files: { path: string }[] }>(app, 'export_sprite', { assetIds: [a.asset.id, b.asset.id], name: 'steps', format: 'wav', pitchCents: 50, outputDir: join(dir, 'sprite') });
      const map = JSON.parse(readFileSync(sprite.files[1].path, 'utf8'));
      expect(Object.keys(map.sprite)).toEqual(['step', 'step_2']);
      expect(map.sprite.step_2[0]).toBeGreaterThan(map.sprite.step[1]);
      expect(map.sonator.randomize.pitchCents).toBe(50);
      expect(existsSync(sprite.files[0].path)).toBe(true);
    } finally { await closeAll(); rmSync(dir, { recursive: true, force: true }); }
  });
  it('counts the bars and section times of a cut loop from its start and reports each audio file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sonator-features-'));
    try {
      const app = await open({ dataDir: dir });
      const { id } = await project(app);
      const song = await plannedSong(app, id);
      await call(app, 'apply_operations', { assetId: song.assetId, expectedRevision: song.revisionId, requestId: 'loop', editScope: { allowSongSettings: true }, operations: [{ op: 'song_settings', loop: { from: 5, to: 16 } }] });
      type Written = { files: { path: string; audio?: unknown }[] };
      const cut = await call<Written>(app, 'export_asset', { assetId: song.assetId, format: 'wav', loop: 'cut', metadata: true, outputDir: join(dir, 'cut') });
      // Twelve bars of two seconds, the loop over all of them.
      expect(cut.files[0].audio).toEqual({ seconds: 24, frames: 24 * 44100, sampleRate: 44100, loop: { startSample: 0, lengthSamples: 24 * 44100, startSeconds: 0, endSeconds: 24 } });
      const meta = JSON.parse(readFileSync(cut.files[1].path, 'utf8'));
      expect(meta).toMatchObject({ bars: 12, songBars: { from: 5, to: 16, total: 20 }, beatCount: 48 });
      // Sections keep their song bars, cut to the loop; seconds count from the file's start. The stinger lies outside.
      expect(meta.sections).toEqual([
        expect.objectContaining({ name: 'A', from: 5, to: 8, startSeconds: 0, endSeconds: 8 }),
        expect.objectContaining({ name: 'B', from: 9, to: 16, startSeconds: 8, endSeconds: 24 }),
      ]);
    } finally { await closeAll(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('importing material', () => {
  it('turns a MIDI file into a song with patterns', async () => {
    const app = await open();
    const { id } = await project(app);
    const source = applyOperations(createDocument({ kind: 'music', bpm: 100, key: { tonic: 'D', scale: 'minor' }, bars: 8, tracks: [{ id: 'keys', preset: 'e-piano' }, { id: 'drums', kind: 'drums', kit: 'electro' }] }), [
      { op: 'add_pattern', trackId: 'keys', id: 'A' },
      { op: 'write_notes', trackId: 'keys', patternId: 'A', lines: ['[D4 F4 A4]:8 [C4 E4 G4]:8'] },
      { op: 'arrange', trackId: 'keys', sequence: 'A A A A A A A A' },
      { op: 'add_pattern', trackId: 'drums', id: 'D' },
      { op: 'write_drums', trackId: 'drums', patternId: 'D', lanes: { kick: 'x---x---x---x---' } },
      { op: 'arrange', trackId: 'drums', sequence: 'D D D D D D D D' },
    ], fullScope()).document as MusicDocument;
    type Imported = { asset: { id: string; kind: string }; revision: { document: { bpm: number; key: { tonic: string; scale: string }; tracks: { kind: string; patterns: unknown[]; sequence: string }[] } }; import: { tracks: { kind: string }[] } };
    const imported = await call<Imported>(app, 'import_midi', { projectId: id, name: 'Sketch', data: Buffer.from(encodeMidi(source)).toString('base64') });
    expect(imported.asset.kind).toBe('music');
    expect(imported.revision.document.bpm).toBe(100);
    expect(imported.revision.document.key).toEqual({ tonic: 'D', scale: 'minor' });
    expect(imported.revision.document.tracks.map(track => track.kind)).toEqual(['synth', 'drums']);
    // Eight identical bars become one four-bar pattern placed twice.
    expect(imported.revision.document.tracks[0].patterns).toHaveLength(1);
    expect(imported.revision.document.tracks[0].sequence).toBe('P1 _ _ _ | P1 _ _ _');
    expect((await callError(app, 'import_midi', { projectId: id, name: 'X', data: Buffer.from('nope').toString('base64') })).code).toBe('MIDI_FORMAT');
  });
  it('imports a WAV sample that an oscillator plays', async () => {
    const app = await open();
    const { id } = await project(app);
    const tone = new Float32Array(22050);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.5 * Math.sin(2 * Math.PI * 440 * i / 44100);
    const sample = await call<{ id: string; root: number; frames: number }>(app, 'import_sample', { projectId: id, name: 'Beep', data: Buffer.from(encodeWav(tone, tone, 44100)).toString('base64'), root: 69, source: 'Test tone', license: 'CC0' });
    expect(sample).toMatchObject({ root: 69, frames: 22050 });
    expect((await call<{ samples: unknown[] }>(app, 'list_samples', { projectId: id })).samples).toHaveLength(1);
    const asset = await call<{ asset: { id: string }; revision: { id: string } }>(app, 'create_asset', { projectId: id, name: 'Sampled', kind: 'sfx' });
    const edit = await call<{ revisionId: string }>(app, 'apply_operations', { assetId: asset.asset.id, expectedRevision: asset.revision.id, requestId: 's', editScope: { allowInstrumentChanges: true }, operations: [{ op: 'patch_params', layerId: 'main', params: { 'osc1.wave': 'sample', 'osc1.sample': sample.id } }] });
    const report = (await app.inject(`/api/assets/${asset.asset.id}/analysis?revisionId=${edit.revisionId}`)).json<AnalysisReport>();
    expect(report.level.peakDb).toBeGreaterThan(-20);
    expect(report.sfx!.pitch.startHz).toBeGreaterThan(400);
    const updated = await call<{ gain: number }>(app, 'update_sample', { sampleId: sample.id, gain: -6 });
    expect(updated.gain).toBe(-6);
    expect((await callError(app, 'update_sample', { sampleId: sample.id, trim: { start: 100, end: 50 } })).code).toBe('INVALID_SAMPLE');
    // Deleting a sample names its users, and their analysis warns that the oscillator is now silent.
    const deleted = (await app.inject({ method: 'DELETE', url: `/api/samples/${sample.id}` })).json();
    expect(deleted.usedBy).toEqual([{ assetId: asset.asset.id, name: 'Sampled' }]);
    const after = (await app.inject(`/api/assets/${asset.asset.id}/analysis`)).json<AnalysisReport>();
    expect(after.issues.map(issue => issue.code)).toContain('MISSING_SAMPLE');
    expect((await app.inject({ method: 'POST', url: `/api/assets/${asset.asset.id}/export-files`, payload: { format: 'wav', metadata: true } })).json().error.code).toBe('WRONG_KIND');
  });
});

describe('sound-effect families', () => {
  it('morphs two sounds and makes variant sets', async () => {
    const app = await open();
    const { id } = await project(app);
    const small = await call<{ asset: { id: string } }>(app, 'create_asset', { projectId: id, name: 'Small', kind: 'sfx', category: 'explosion', seed: 1 });
    const large = await call<{ asset: { id: string } }>(app, 'create_asset', { projectId: id, name: 'Large', kind: 'sfx', category: 'explosion', seed: 9 });
    const morph = await call<{ asset: { id: string; name: string }; revision: { label: string } }>(app, 'morph_assets', { assetA: small.asset.id, assetB: large.asset.id, amount: 0.5, name: 'Medium' });
    expect(morph.revision.label).toMatch(/Morph 50 %/);
    const set = await call<{ tag: string; variants: { assetId: string }[] }>(app, 'create_variant_set', { assetId: small.asset.id, count: 3, amount: 0.08, name: 'Boom', lock: ['amp'] });
    expect(set.tag).toBe('set:boom');
    expect(set.variants).toHaveLength(3);
    expect((await call<{ assets: unknown[] }>(app, 'find_assets', { projectId: id, q: 'set:boom' })).assets).toHaveLength(3);
  });
  it('explains that the listener needs configuration', async () => {
    const app = await open();
    const { id } = await project(app);
    const asset = await call<{ asset: { id: string } }>(app, 'create_asset', { projectId: id, name: 'Blip', kind: 'sfx', category: 'blip', seed: 1 });
    const previous = process.env.SONATOR_LISTENER;
    delete process.env.SONATOR_LISTENER;
    try { expect((await callError(app, 'listen', { assetId: asset.asset.id, question: 'Is it harsh?' })).code).toBe('LISTENER_DISABLED'); }
    finally { if (previous !== undefined) process.env.SONATOR_LISTENER = previous; }
  });
});

describe('hard techno through MCP', () => {
  it('builds a track from the techno profile, kit, idioms and mix preset and reaches its loud target', async () => {
    const app = await open();
    const club = await project(app, 'techno');
    expect(club.profile).toMatchObject({ preset: 'techno', defaults: { bpm: 150 }, loudness: { musicLufs: -9 } });
    const presets = await call<{ kits: { name: string; lanes: string[] }[]; instruments: { name: string }[]; sfxCategories: { id: string }[]; profiles: { preset: string }[] }>(app, 'list_presets', {});
    expect(presets.kits.map(kit => kit.name)).toEqual(expect.arrayContaining(['909', 'techno']));
    expect(presets.instruments.map(entry => entry.name)).toEqual(expect.arrayContaining(['supersaw', 'hoover', 'rave-stab', 'acid-screech', 'rumble-bass', 'reese-bass', 'plucked-string']));
    expect(presets.sfxCategories.map(category => category.id)).toContain('impact');
    expect(presets.profiles.map(entry => entry.preset)).toContain('techno');
    const found = await call<{ results: { id: string; drums?: Record<string, string>; lines?: string[]; progression?: string }[] }>(app, 'find_idioms', { tags: ['hard-techno'], limit: 20 });
    const idiom = (id: string) => found.results.find(entry => entry.id === id)!;
    expect(found.results.map(entry => entry.id)).toEqual(expect.arrayContaining(['hard-techno', 'schranz', 'bass-rumble', 'comp-rave-stabs', 'phrygian-techno']));

    const created = await call<{ asset: { id: string; info: { bpm: number; bars: number } }; revision: { id: string } }>(app, 'create_asset', {
      projectId: club.id, name: 'Warehouse', kind: 'music', key: { tonic: 'F', scale: 'phrygian' }, bars: 4,
      tracks: [{ id: 'kick', kind: 'drums', kit: 'techno' }, { id: 'perc', kind: 'drums', kit: 'techno' }, { id: 'rumble', preset: 'rumble-bass' }, { id: 'stabs', preset: 'rave-stab' }],
    });
    expect(created.asset.info).toMatchObject({ bpm: 150, bars: 4 });
    const { kick, ...rest } = idiom('hard-techno').drums!;
    const written = await call<{ revisionId: string }>(app, 'apply_operations', {
      assetId: created.asset.id, expectedRevision: created.revision.id, requestId: 'write',
      editScope: { allowStructureChanges: true, allowSongSettings: true, allowMixChanges: true, allowInstrumentChanges: true },
      operations: [
        { op: 'set_chords', progression: idiom('phrygian-techno').progression },
        { op: 'set_plan', roles: [{ trackId: 'kick', role: 'drums' }, { trackId: 'perc', role: 'percussion' }, { trackId: 'rumble', role: 'bass' }, { trackId: 'stabs', role: 'harmony' }] },
        { op: 'add_pattern', trackId: 'kick', id: 'A' }, { op: 'write_drums', trackId: 'kick', patternId: 'A', lanes: { kick } }, { op: 'arrange', trackId: 'kick', sequence: 'A A A A' },
        { op: 'add_pattern', trackId: 'perc', id: 'A' }, { op: 'write_drums', trackId: 'perc', patternId: 'A', lanes: rest }, { op: 'arrange', trackId: 'perc', sequence: 'A A A A' },
        { op: 'add_pattern', trackId: 'rumble', id: 'A', follow: 'chord' }, { op: 'write_notes', trackId: 'rumble', patternId: 'A', lines: idiom('bass-rumble').lines, relativeTo: 'chord', octave: 1 }, { op: 'arrange', trackId: 'rumble', sequence: 'A A A A' },
        { op: 'add_pattern', trackId: 'stabs', id: 'A', follow: 'chord' }, { op: 'write_notes', trackId: 'stabs', patternId: 'A', lines: idiom('comp-rave-stabs').lines, relativeTo: 'chord', octave: 4 }, { op: 'arrange', trackId: 'stabs', sequence: '. . A A' },
        // What the Sound Guide says about the kick: more drive, tuned up a tone, on its lane.
        { op: 'patch_params', trackId: 'kick', laneId: 'kick', params: { 'fx.drive': 0.95, 'osc1.semi': 2, 'fx.tone': 4500 } },
      ],
    });
    const mixed = await call<{ revisionId: string; level: { unit: string; after: number; limiterReductionDb: number } }>(app, 'apply_mix_preset', { assetId: created.asset.id, expectedRevision: written.revisionId, requestId: 'mix', preset: 'techno' });
    expect(mixed.level.unit).toBe('LUFS');
    expect(Math.abs(mixed.level.after - -9)).toBeLessThan(1);
    expect(mixed.level.limiterReductionDb).toBeLessThan(3);
    const detail = await call<{ revision: { document: MusicDocument } }>(app, 'get_asset', { assetId: created.asset.id, includePatches: true });
    const doc = detail.revision.document;
    expect(doc.master).toMatchObject({ clip: 6, limiter: true, reverb: { type: 'hall' } });
    const track = (id: string) => doc.tracks.find(entry => entry.id === id)!;
    expect(track('rumble').inserts?.duck).toMatchObject({ source: 'kick' });
    const lane = track('kick');
    expect(lane.kind === 'drums' && lane.kit.lanes.find(entry => entry.id === 'kick')!.patch.fx).toMatchObject({ drive: 0.95, driveType: 'hard', tone: 4500 });
    // The kick keeps the level it had (a new track starts at -6 dB) and stays uncompressed; the rest is placed against it.
    expect(track('kick').volume).toBe(-6);
    expect(track('kick').inserts?.comp).toBeUndefined();
    // So the ducking under it works at full depth: right after each kick the rumble is at least 10 dB down, and it
    // comes back up before the next one. Measured on the stored song with a master that only passes the signal on.
    const stored = (await app.inject(`/api/assets/${created.asset.id}`)).json<{ revision: { document: MusicDocument } }>().revision.document;
    const flat: MusicDocument = { ...stored, master: { ...stored.master, clip: 0, limiter: false, gain: 0 } };
    const unducked: MusicDocument = { ...flat, tracks: flat.tracks.map(entry => entry.id === 'rumble' ? { ...entry, inserts: { ...entry.inserts, duck: undefined } } : entry) };
    const rumbleInMix = (song: MusicDocument) => {
      const both = renderAll(createSongRenderer(song, 44100, { only: ['kick', 'rumble'] })).left, kick = renderAll(createSongRenderer(song, 44100, { only: ['kick'] })).left;
      return both.map((value, index) => value - kick[index]);
    };
    const beat = 60 / 150;
    const level = (signal: Float32Array, sixteenth: number) => {
      let sum = 0, count = 0;
      for (let hit = 4; hit < 12; hit++) {
        const from = Math.round((hit * beat + sixteenth * beat / 4) * 44100), to = Math.round((hit * beat + (sixteenth + 1) * beat / 4) * 44100);
        for (let i = from; i < to; i++) { sum += signal[i] * signal[i]; count++; }
      }
      return 10 * Math.log10(sum / count + 1e-12);
    };
    const ducked = rumbleInMix(flat), free = rumbleInMix(unducked);
    expect(level(free, 1) - level(ducked, 1)).toBeGreaterThan(10);
    expect(level(free, 3) - level(ducked, 3)).toBeLessThan(level(free, 1) - level(ducked, 1) - 4);

    const result = await rpc<ToolResult>(app, 'tools/call', { name: 'inspect_asset', arguments: { assetId: created.asset.id } });
    const { analysis } = JSON.parse(result.content.at(-1)!.text!) as { analysis: AnalysisReport };
    expect(analysis.issues.filter(issue => issue.severity === 'error')).toEqual([]);
    expect(Math.abs(analysis.level.lufs! - -9)).toBeLessThan(1);
    expect(analysis.level.clippedSamples).toBe(0);
    expect(analysis.level.limiterReductionDb).toBeLessThan(3);
    // The low end carries the track.
    expect(Math.max(analysis.spectrum.bandsDb[0], analysis.spectrum.bandsDb[1])).toBeGreaterThan(analysis.spectrum.bandsDb[3] + 6);

    // A struck object from the new generator, through the same service.
    const impact = await call<{ asset: { id: string; info: { durationSec: number; layers: number } } }>(app, 'create_asset', { projectId: club.id, name: 'Pipe hit', kind: 'sfx', category: 'impact', seed: 1 });
    expect(impact.asset.info.durationSec).toBeGreaterThan(0.05);
    expect(impact.asset.info.layers).toBeGreaterThanOrEqual(1);
  });
});
