import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/store.js';
import { Studio } from '../src/studio.js';
import type { MusicDocument, Project } from '../src/types.js';

// The level actions render whole songs several times (stems, loudness passes); under a full parallel run they need time.
vi.setConfig({ testTimeout: 60_000 });

const stores: Store[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });

function setup() {
  const store = new Store(':memory:');
  stores.push(store);
  const project: Project = store.createProject({ name: 'Levels', preset: 'synthwave' });
  return { store, studio: new Studio(store), project };
}

/** An 8-bar song with a plan (lead as melody, bass as bass), a chord track, a following bass and arpeggio, and drums. */
function song(store: Store, project: Project) {
  const created = store.createAsset({
    projectId: project.id, name: 'Song', kind: 'music', bpm: 120, key: { tonic: 'A', scale: 'minor' }, bars: 8,
    tracks: [{ id: 'lead', preset: 'soft-lead' }, { id: 'arp', preset: 'pluck' }, { id: 'bass', preset: 'sub-bass' }, { id: 'drums', kind: 'drums', kit: 'electro' }],
  });
  const written = store.apply(created.asset.id, {
    expectedRevision: created.revision.id, requestId: 'write', editScope: { allowStructureChanges: true, allowSongSettings: true, allowMixChanges: true },
    operations: [
      { op: 'set_plan', sections: [{ name: 'A', from: 1, to: 4, energy: 2 }, { name: 'B', from: 5, to: 8, energy: 4 }], roles: [{ trackId: 'lead', role: 'melody', low: 'C4', high: 'C6' }, { trackId: 'bass', role: 'bass' }], chords: 'i | VI | III | VII | i | VI | III | V7' },
      { op: 'add_pattern', trackId: 'bass', id: 'R', follow: 'chord' },
      { op: 'write_notes', trackId: 'bass', patternId: 'R', relativeTo: 'chord', octave: 2, lines: ['1:4 1:4 5:4 8:4'] },
      { op: 'arrange', trackId: 'bass', sequence: 'R R R R R R R R' },
      { op: 'add_pattern', trackId: 'arp', id: 'P', follow: 'chord' },
      { op: 'write_notes', trackId: 'arp', patternId: 'P', lines: ['(A3:2 C4:2 E4:2 C4:2)!2'] },
      { op: 'arrange', trackId: 'arp', sequence: '. . P P P P P P' },
      { op: 'add_pattern', trackId: 'lead', id: 'M', bars: 2 },
      { op: 'write_notes', trackId: 'lead', patternId: 'M', lines: ['A4:4 C5:4 E5:6 r:2 | D5:4 C5:4 B4:4 r:4'] },
      { op: 'arrange', trackId: 'lead', sequence: '. . M _ M _ M _' },
      { op: 'add_pattern', trackId: 'drums', id: 'D' },
      { op: 'write_drums', trackId: 'drums', patternId: 'D', lanes: { kick: 'x---x---x---x---', snare: '----x-------x---', hat: '[x-x-]!4' } },
      { op: 'arrange', trackId: 'drums', sequence: '. . D D D D D D' },
    ],
  });
  return { assetId: created.asset.id, revisionId: written.revision.id };
}
const sound = (store: Store, project: Project) => store.createAsset({ projectId: project.id, name: 'Pickup', kind: 'sfx', category: 'coin', seed: 7 });

describe('normalize', () => {
  it('sets the master gain to the loudness target in one revision and makes none once it is there', async () => {
    const { store, studio, project } = setup();
    const { assetId, revisionId } = song(store, project);
    const target = project.profile.loudness.musicLufs;
    const first = await studio.normalize(assetId, { expectedRevision: revisionId, requestId: 'n1', actor: 'agent' });
    expect(first.applied?.revision).toMatchObject({ label: `Normalized to ${target} LUFS`, actor: 'agent', parentId: revisionId });
    expect(first.revisionId).toBe(first.applied!.revision.id);
    expect(first.level).toMatchObject({ target, unit: 'LUFS', gain: first.applied!.revision.document.master.gain });
    expect(Math.abs(first.level.after! - target)).toBeLessThan(0.6);
    // On target: no revision, and the head is named.
    expect(await studio.normalize(assetId, { expectedRevision: first.revisionId, requestId: 'n2' })).toMatchObject({ applied: null, revisionId: first.revisionId, level: { gain: first.level.gain } });
    // A stale revision is a conflict, while an identical retry still gets its first answer.
    await expect(studio.normalize(assetId, { expectedRevision: revisionId, requestId: 'n3' })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    expect((await studio.normalize(assetId, { expectedRevision: revisionId, requestId: 'n1', actor: 'agent' })).revisionId).toBe(first.revisionId);
    expect(store.listRevisions(assetId)).toHaveLength(3);
  });

  it('brings a sound effect to a peak in dBFS and counts the edit in its run', async () => {
    const { store, studio, project } = setup();
    const { asset, revision } = sound(store, project);
    const run = store.startRun({ projectId: project.id, assetId: asset.id, prompt: 'A quieter pickup' });
    const result = await studio.normalize(asset.id, { expectedRevision: revision.id, requestId: 's1', runId: run.id, actor: 'agent' }, { target: -6 });
    expect(result.level).toMatchObject({ target: -6, unit: 'dBFS' });
    expect(result.applied?.revision).toMatchObject({ label: 'Normalized to -6 dBFS', actor: 'agent', runId: run.id });
    expect(store.getRun(run.id).batchCount).toBe(1);
  });
});

describe('balance', () => {
  it('sets the track volumes by role and the loudness in one revision, then changes nothing', async () => {
    const { store, studio, project } = setup();
    const { assetId, revisionId } = song(store, project);
    const first = await studio.balance(assetId, { expectedRevision: revisionId, requestId: 'b1' });
    expect(first.applied?.revision).toMatchObject({ label: 'Mix balanced', actor: 'human' });
    expect(first.reference).toBe('lead');
    expect(first.tracks.find(track => track.id === 'bass')?.role).toBe('bass');
    expect(first.level?.unit).toBe('LUFS');
    const again = await studio.balance(assetId, { expectedRevision: first.revisionId, requestId: 'b2' });
    expect(again).toMatchObject({ applied: null, revisionId: first.revisionId, reference: 'lead', level: { gain: first.level!.gain } });
    expect(again.tracks.every(track => track.change === 0)).toBe(true);
    // Nothing to change on a stale revision is a conflict, not a quiet success.
    await expect(studio.balance(assetId, { expectedRevision: revisionId, requestId: 'b3' })).rejects.toMatchObject({ code: 'REVISION_CONFLICT', status: 409 });
    expect(store.getAsset(assetId).revision.id).toBe(first.revisionId);
  });

  it('keeps the master without normalize and places tracks against a chosen reference', async () => {
    const { store, studio, project } = setup();
    const { assetId, revisionId } = song(store, project);
    const gain = store.getAsset(assetId).revision.document.master.gain;
    const result = await studio.balance(assetId, { expectedRevision: revisionId, requestId: 'p1' }, { normalize: false, reference: 'arp', targets: { bass: -3 } });
    expect(result.level).toBeUndefined();
    expect(result.reference).toBe('arp');
    expect(result.applied?.revision.document.master.gain).toBe(gain);
    const row = (id: string) => result.tracks.find(track => track.id === id)!;
    // The reference keeps its level. Targets count against its role's slot (arp -6 dB), so bass -3 sits 3 dB above it.
    expect(row('arp').targetDb).toBe(row('arp').rmsDb);
    expect(row('bass').targetDb - row('arp').targetDb).toBeCloseTo(3, 0);
  });
});

describe('mix presets', () => {
  it('sets sends, inserts and master effects by role, then balances and normalizes, as one revision', async () => {
    const { store, studio, project } = setup();
    const { assetId, revisionId } = song(store, project);
    const result = await studio.applyMixPreset(assetId, { expectedRevision: revisionId, requestId: 'm1', actor: 'agent' }, { preset: 'synthwave' });
    expect(result.applied.revision).toMatchObject({ label: 'Mix preset synthwave', actor: 'agent' });
    expect(result.level?.unit).toBe('LUFS');
    const document = result.applied.revision.document as MusicDocument;
    const tracks = new Map(document.tracks.map(track => [track.id, track]));
    expect(tracks.get('bass')!.inserts?.duck).toMatchObject({ source: 'drums', amount: 6 });
    expect(tracks.get('lead')!.sends.reverb).toBe(0.3);
    expect(tracks.get('lead')!.inserts?.eq).toMatchObject({ lowGain: -12, lowFreq: 180 });
    expect(tracks.get('drums')!.inserts?.eq).toBeUndefined();
    expect(document.master.reverb.size).toBe(0.75);
    expect(document.master.delay.time).toBe(0.375);
    // A preset sets every send and insert again, so it makes a revision even where nothing changes.
    const again = await studio.applyMixPreset(assetId, { expectedRevision: result.revisionId, requestId: 'm2' }, { preset: 'synthwave', balance: false, normalize: false });
    expect(again.applied.revision).toMatchObject({ parentId: result.revisionId, label: 'Mix preset synthwave', actor: 'human' });
    expect(again.level).toBeUndefined();
    await expect(studio.applyMixPreset(assetId, { expectedRevision: again.revisionId, requestId: 'm3' }, { preset: 'nope' })).rejects.toThrow(/^UNKNOWN_PRESET: There is no mix preset nope/);
  });
});

describe('sound effects', () => {
  it('cannot be balanced or given a mix preset, and keep their head', async () => {
    const { store, studio, project } = setup();
    const { asset, revision } = sound(store, project);
    const edit = { expectedRevision: revision.id, requestId: 'x' };
    await expect(studio.balance(asset.id, edit)).rejects.toMatchObject({ code: 'WRONG_KIND', message: expect.stringMatching(/^balance_mix balances songs/) });
    await expect(studio.applyMixPreset(asset.id, edit, { preset: 'synthwave' })).rejects.toMatchObject({ code: 'WRONG_KIND', message: 'Mix presets are for songs.' });
    expect(store.listRevisions(asset.id)).toHaveLength(1);
  });
});
