import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import * as schema from './contracts.js';
import { LIMITS } from './engine.js';
import { flattenTrack, sequenceOf, ticksPerBar } from './music.js';
import { formatDrums, formatLines } from './notation.js';
import { usesFlats } from './theory.js';
import { PATCH_PARAMS, paramLegend, patchDelta } from './patch.js';
import { DRUM_KITS, INSTRUMENTS, PROFILE_PRESETS, SFX_CATEGORIES } from './presets.js';
import { AppError, Store } from './store.js';
import { EXPORT_FORMATS, SCORE_BARS, safeName, type Studio } from './studio.js';
import type { ApplyResult, AssetDetail, AudioDocument, Revision, SoundRun } from './types.js';

export const WORKFLOW = readFileSync(new URL('../skills/sound-artist/SKILL.md', import.meta.url), 'utf8');
const guideText = readFileSync(new URL('../skills/sound-artist/references/sound-guide.md', import.meta.url), 'utf8');
// The guide carries its own version line, so the text and the reported version cannot drift apart.
export const SOUND_GUIDE = { version: /^Version (\S+)/m.exec(guideText)?.[1] ?? 'unknown', uri: 'sonator://sound-guide', text: guideText };

export function publicError(error: unknown) {
  if (error instanceof AppError) return { code: error.code, message: error.message, status: error.status };
  if (error instanceof z.ZodError) return { code: 'INVALID_INPUT', message: error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '), status: 400 };
  if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode >= 400 && error.statusCode < 500) return { code: 'INVALID_REQUEST', message: error.statusCode === 413 ? 'The request exceeds the size limit of this endpoint (project import: 128 MB; other requests: 16 MB).' : 'The request could not be read. Check the JSON and Content-Type.', status: error.statusCode };
  if (error instanceof Error && /^[A-Z_]+:/.test(error.message)) {
    const colon = error.message.indexOf(':');
    return { code: error.message.slice(0, colon), message: error.message.slice(colon + 1).trim(), status: 400 };
  }
  return { code: 'INTERNAL_ERROR', message: 'An internal error occurred. Details are in the server log.', status: 500 };
}

/** A document without bulk: patches shrink to the parameters that differ from the defaults, in patch_params form. */
export function documentSummary(document: AudioDocument, full = false) {
  if (full) return document;
  if (document.kind === 'sfx') {
    return { ...document, layers: document.layers.map(({ patch, ...layer }) => ({ ...layer, params: patchDelta(patch) })) };
  }
  return {
    ...document,
    tracks: document.tracks.map(track => {
      // The arrangement reads as sequence text; notes come from read_notes.
      const { patterns, clips: _clips, ...rest } = track;
      const shared = { ...rest, sequence: sequenceOf(document, track), patterns: patterns.map(({ notes, ...pattern }) => ({ ...pattern, notes: notes.length })) };
      if (shared.kind === 'synth') { const { patch, ...synth } = shared; return { ...synth, params: patchDelta(patch) }; }
      const { kit, ...drums } = shared;
      return { ...drums, lanes: kit.lanes.map(({ patch: _patch, ...lane }) => lane) };
    }),
  };
}
export function revisionSummary(revision: Revision, full = false) {
  return {
    id: revision.id, parentId: revision.parentId, label: revision.label, actor: revision.actor, runId: revision.runId, createdAt: revision.createdAt,
    validation: revision.validation, document: documentSummary(revision.document, full),
  };
}
const detailSummary = (detail: AssetDetail, full = false) => ({ asset: detail.asset, revision: revisionSummary(detail.revision, full) });
// Agents mostly need the new revision for the next expectedRevision; the full context stays available via response=full or get_asset.
export const compactApplyResult = ({ asset, revision, diff }: ApplyResult) => ({
  assetId: asset.id, revisionId: revision.id, parentId: revision.parentId, label: revision.label, info: asset.info, diff,
  validation: { valid: revision.validation.valid, issues: revision.validation.issues },
});
// Run lists stay small: details and reviews come from get_run.
const runSummary = (run: SoundRun) => ({
  id: run.id, projectId: run.projectId, assetId: run.assetId, status: run.status,
  prompt: run.prompt.length > 200 ? `${run.prompt.slice(0, 200)}…` : run.prompt,
  batchCount: run.batchCount, reviews: run.reviews.length, openIssues: run.reviews.at(-1)?.issues.length ?? 0,
  inspectedRevisionId: run.inspectedRevisionId, createdAt: run.createdAt, updatedAt: run.updatedAt,
});
const jsonResult = (value: unknown) => {
  const structuredContent = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : { result: value };
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent };
};
const errorResult = (error: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error: publicError(error) }) }] });
const identifier = z.string().min(1).max(100);
const assetIdInput = z.object({ assetId: identifier }).strict();
const runIdInput = z.object({ runId: identifier }).strict();
const guideRef = { version: SOUND_GUIDE.version, uri: SOUND_GUIDE.uri };

const NOTATION = {
  notes: 'write_notes lines: one voice per line, events in order. event = pitch:steps, [chord]:steps, r:steps (rest) or _:steps (hold the previous note or chord, also across a bar line), with an optional @velocity (1-127). Pitches are a letter, optional # or b, and an octave: C4 is middle C. | ends a bar and every bar must add up exactly. grid = steps per quarter note (default 4, so 16 steps fill a 4/4 bar; use 3, 6 or 12 for triplets). Example: "C4:4 E4:4 G4:8 | [C3 E3 G3]:16 | _:16".',
  drums: 'write_drums lanes: one string per lane, one character per step: x hit, X accent, o ghost, - rest, | bar line. Example: { "kick": "x---x---x---x---", "snare": "----x-------x---", "hat": "x-x-x-x-x-x-x-x-" }.',
  sequence: 'arrange sequence: one token per bar: a pattern id, _ to continue a pattern longer than one bar, . for an empty bar; | is optional. Example: "A A B _ | . . C C".',
};

export function createMcpServer(store: Store, studio: Studio, exportDir: string, baseUrl: string): McpServer {
  const server = new McpServer({ name: 'sonator', version: '0.1.0' }, {
    instructions: 'Sonator is a local, deterministic synthesizer for game sound effects and music, not an audio model. Before every sound or music task call get_workflow and apply its Sound Guide throughout creation, variants, edits and reviews. Read the project sound profile and honor explicit user direction. You cannot hear: inspect_asset returns measurements and an image of the real render (waveform and spectrogram for sound effects; piano roll, chords and bar levels for music), which are your only evidence; read them, compare them with your intent and the guide, record concrete observations for the current revision, and tell the user that the result still needs listening. Write music as compact notation with checked bar lines. Preserve everything outside the requested change with editScope. apply_operations requires the latest expectedRevision and a unique requestId. The external agent performs all artistic reasoning. No audio generation service and no audio files from elsewhere.',
  });
  function tool<S extends z.ZodObject>(name: string, description: string, inputSchema: S, handler: (input: z.infer<S>) => unknown, readOnly = false) {
    const definition: z.ZodObject = inputSchema;
    server.registerTool(name, {
      description, inputSchema: definition,
      annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false },
    }, async input => {
      try { return jsonResult(await handler(input as z.infer<S>)); }
      catch (error) { return errorResult(error); }
    });
  }

  tool('get_workflow', 'Read and apply the current Sound Guide, review checklist, workflow and precision rules before every sound task.', z.object({}).strict(), () => ({
    workflow: WORKFLOW, soundGuide: SOUND_GUIDE,
    presets: {
      profiles: Object.keys(PROFILE_PRESETS), sfxCategories: SFX_CATEGORIES.map(category => category.id),
      instruments: INSTRUMENTS.map(instrument => instrument.name), kits: DRUM_KITS.map(kit => kit.name),
    },
    patchParameters: paramLegend(),
    notation: NOTATION,
    limits: { ...LIMITS, targetMinutes: 10, audioPreviewSeconds: 15 },
  }), true);
  tool('list_presets', 'List built-in sound profiles, instruments, drum kits and sound-effect generator categories with one-line descriptions. Pass name (an instrument) to get its complete patch and the full parameter table with ranges, defaults and what each parameter does.', z.object({ name: identifier.optional() }).strict(), input => {
    if (input.name === undefined) {
      return {
        profiles: Object.values(PROFILE_PRESETS).map(({ preset, direction, defaults, constraints }) => ({ preset, direction, defaults, constraints })),
        sfxCategories: SFX_CATEGORIES,
        instruments: INSTRUMENTS.map(({ name, group, description }) => ({ name, group, description })),
        kits: DRUM_KITS.map(({ name, group, description }) => ({ name, group, description })),
      };
    }
    const instrument = INSTRUMENTS.find(entry => entry.name === input.name);
    if (!instrument) throw new AppError('UNKNOWN_PRESET', `There is no instrument named ${input.name}.`, 404);
    return { ...instrument, params: patchDelta(instrument.patch), parameters: PATCH_PARAMS };
  }, true);
  tool('list_projects', 'List local projects and their sound profiles (sample rate, level targets, defaults, allowed waveforms, instrument bank, direction).', z.object({}).strict(), () => ({ projects: store.listProjects() }), true);
  tool('create_project', 'Create a local project with a sound profile from a preset: chiptune-8bit, chiptune-16bit (default), synthwave, lofi or custom.', schema.projectInput, input => store.createProject(input));
  tool('update_project', 'Rename a project or replace its sound profile. A complete profile object is required when changing it; read the current one with list_projects first. Existing assets are not changed.', schema.projectUpdate.extend({ projectId: identifier }), ({ projectId, ...input }) => store.updateProject(projectId, input));
  tool('find_assets', 'Find reusable assets by project, words, tags and kind (sfx or music). Each asset carries info with its length.', z.object({ projectId: identifier, q: z.string().max(300).optional(), kind: schema.assetKind.optional() }).strict(), input => ({ assets: store.listAssets(input.projectId, input.q, input.kind) }), true);
  tool('update_asset', 'Rename or retag an asset; find_assets searches names and tags. Metadata only: no new revision, sound untouched.', assetIdInput.extend({ name: z.string().trim().min(1).max(160).optional(), tags: z.array(z.string().max(80)).max(30).optional() }), ({ assetId, ...changes }) => ({ asset: store.updateAsset(assetId, changes) }));
  tool('create_asset', 'Create an editable sound effect (kind sfx) or song (kind music). Sound effect: start from a generator with category (coin, laser, explosion, powerup, hit, jump, blip, click, alarm, random) and a seed (the same category and seed always give the same sound), or pass layers (id, name, optional instrument preset); without either you get one plain layer. Song: bpm, key {tonic, scale}, timeSignature and bars default to the project profile; tracks lists id, name, kind synth (with an instrument preset) or drums (with a kit). Patterns, notes and the arrangement follow with apply_operations. Judge the result with inspect_asset. Pass runId to work inside a run.', schema.createAssetInput.omit({ sourceAssetId: true }), input => detailSummary(store.createAsset(input)));
  tool('get_asset', 'Read the current revision (or revisionId). Sound effects: layers with timing, gain and their patch as params, the parameters that differ from the defaults in the dotted-path form patch_params accepts. Songs: settings, tracks with their sequence (the arrangement as text), patterns with note counts and the instrument as params; read the notes themselves with read_notes. Set includePatches for complete patch objects and note lists. Use inspect_asset to judge the result.', assetIdInput.extend({ revisionId: identifier.optional(), includePatches: z.boolean().optional() }), input => {
    const detail = store.getAsset(input.assetId);
    return detailSummary(input.revisionId ? { asset: detail.asset, revision: store.getRevision(input.assetId, input.revisionId) } : detail, input.includePatches);
  }, true);
  tool('apply_operations', 'Atomically edit an asset: all operations of a batch succeed or none. SOUND EFFECTS are layers that each play one patch once: pitch is a MIDI note (69 = A4, fractions allowed), start and length (how long the note is held) are seconds, velocity 1-127, gain in dB, pan -1..1, sends {reverb, delay} 0..1. Ops: update_layer {layerId, name?, muted?, locked?, pitch?, start?, length?, velocity?, gain?, pan?, sends?}; add_layer {id, name?, preset? | patch? | copyFrom?, ...}; remove_layer {layerId}; sfx_generate {category, seed?} replaces every layer; sfx_mutate {amount 0..1 (default 0.15), seed?, layerIds?}. MUSIC is tracks (synth or drums) that own patterns, placed on a bar grid. Ops: song_settings {bpm?, timeSignature?, key?, swing?, bars?, loop? {from, to} | null}; add_track {id, name?, kind?, preset? | patch? | kit?, copyFrom?, index?}; update_track {trackId, name?, volume? (dB), pan?, muted?, locked?, sends?, polyphony?}; remove_track; reorder_tracks {trackIds}; add_pattern {trackId, id, name?, bars? (default 1), copyFrom?}; update_pattern {trackId, patternId, name?, bars?}; remove_pattern; write_notes {trackId, patternId, lines, grid?, mode? replace|merge, fromBar?, velocity?} for synth tracks; write_drums {trackId, patternId, lanes, grid?, mode?, fromBar?} for drum tracks (lanes not named stay as they are); arrange {trackId, sequence, from?} places patterns (without from the sequence is the whole arrangement of the track, with from it replaces the bars it covers); transform_notes {trackId, patternId, bars?, transpose?, shift? (ticks, 96 per quarter), velocityScale?, velocityAdd?}; edit_notes {trackId, patternId, remove? [{start, pitch}], add? [{start, length, pitch, velocity}]} in ticks. Notation is described in get_workflow.notation; a wrong bar length is rejected with the line, bar and count. BOTH: patch_params {layerId | trackId (+ laneId for one drum sound), params} sets patch parameters by dotted path, e.g. {"amp.decay":0.3,"filter.type":"lp","filter.cutoff":1800}; set_instrument {layerId | trackId (+ laneId), preset | patch | kit} replaces the whole instrument; set_master {gain?, reverb? {size, damp, level}, delay? {time, feedback, level}, limiter?}. editScope limits what may change: layerIds / trackIds list what is writable (omit for all) and bars {from, to} restricts music edits to those song bars; patches and kits need allowInstrumentChanges; gain, volume, pan, sends, mute and master need allowMixChanges; adding, removing, renaming, reordering, locking, patterns and arrange need allowStructureChanges; song_settings needs allowSongSettings. A pattern placed several times sounds on every bar it is placed, so editing it changes all of them; to change one place only, copy it with add_pattern copyFrom and arrange the copy there. Locked layers and tracks cannot change. Never rebuild the whole asset for a local request. Reuse requestId only for an identical retry. The response is compact (new revisionId, info, diff with the changed bars per track, validation); pass response=full for the whole document.', schema.applyRequest.extend({ assetId: identifier, response: z.enum(['compact', 'full']).optional() }), ({ assetId, response, ...request }) => {
    const result = store.apply(assetId, { ...request, actor: 'agent' });
    return response === 'full' ? { ...detailSummary(result), diff: result.diff } : compactApplyResult(result);
  });

  tool('read_notes', 'Read the notes of a song as the same compact notation the write operations take, so you can change a few events and write them back. Synth tracks return lines (one voice per line, chords in brackets) for write_notes, drum tracks return lanes for write_drums, both with the grid they are written in. Give patternId for one pattern; without it you get every pattern of the track. bars limits a pattern to some of its bars. Notes that fit no grid come back as offGrid in ticks.', assetIdInput.extend({
    trackId: identifier, patternId: identifier.optional(), revisionId: identifier.optional(),
    bars: z.object({ from: z.number().int().min(1).max(16), to: z.number().int().min(1).max(16) }).strict().optional(),
  }), input => {
    const revision = store.getRevision(input.assetId, input.revisionId); const { document } = revision;
    if (document.kind !== 'music') throw new AppError('WRONG_KIND', 'read_notes reads songs; this asset is a sound effect. Use get_asset.');
    const track = document.tracks.find(entry => entry.id === input.trackId);
    if (!track) throw new AppError('UNKNOWN_TRACK', `Track ${input.trackId} does not exist. Tracks: ${document.tracks.map(entry => entry.id).join(', ') || 'none'}.`, 404);
    const patterns = input.patternId === undefined ? track.patterns : track.patterns.filter(pattern => pattern.id === input.patternId);
    if (input.patternId !== undefined && !patterns.length) throw new AppError('UNKNOWN_PATTERN', `Track ${track.id} has no pattern ${input.patternId}. Patterns: ${track.patterns.map(pattern => pattern.id).join(', ') || 'none'}.`, 404);
    const barTicks = ticksPerBar(document);
    const flats = usesFlats(document.key.tonic, document.key.scale);
    return {
      assetId: input.assetId, revisionId: revision.id, trackId: track.id, kind: track.kind, sequence: sequenceOf(document, track),
      ...(track.kind === 'drums' ? { lanes: track.kit.lanes.map(lane => lane.id) } : {}),
      patterns: patterns.map(pattern => {
        const from = input.bars?.from ?? 1, to = Math.min(input.bars?.to ?? pattern.bars, pattern.bars);
        if (from > to) throw new AppError('INVALID_BARS', `Pattern ${pattern.id} has ${pattern.bars} bar(s); bars must lie within them with from <= to.`);
        // Notation always starts at a bar line, so shift the excerpt to tick 0; fromBar tells where to write it back.
        const notes = pattern.notes.filter(note => note.start >= (from - 1) * barTicks && note.start < to * barTicks).map(note => ({ ...note, start: note.start - (from - 1) * barTicks }));
        const options = { bars: to - from + 1, timeSignature: document.timeSignature };
        const base = { id: pattern.id, name: pattern.name, bars: pattern.bars, fromBar: from, notes: notes.length };
        if (track.kind === 'drums') {
          const { grid, lanes, offGrid } = formatDrums(notes, new Map(track.kit.lanes.map(lane => [lane.midi, lane.id])), options);
          // Silent lanes are left out; write_drums leaves lanes it is not given untouched anyway.
          return { ...base, grid, lanes: Object.fromEntries(Object.entries(lanes).filter(([, cells]) => /[xXo]/.test(cells))), ...(offGrid.length ? { offGrid } : {}) };
        }
        const { grid, lines, offGrid } = formatLines(notes, { ...options, flats });
        return { ...base, grid, lines, ...(offGrid.length ? { offGrid } : {}) };
      }),
    };
  }, true);

  const inspectInput = assetIdInput.extend({
    revisionId: identifier.optional(), runId: identifier.optional(), compareTo: identifier.optional(), includeAudio: z.boolean().optional(),
    bars: z.object({ from: z.number().int().min(1).max(256), to: z.number().int().min(1).max(256) }).strict().optional(),
  });
  server.registerTool('inspect_asset', {
    description: `Judge what you cannot hear: renders the revision and returns measurements plus a PNG. Always: level (peakDb, rmsDb, lufs for music, clippedSamples, limiterReductionDb), silence (leadMs, tailMs), spectrum (centroidHz = brightness; bandsDb for sub <60 Hz, bass, low-mid, mid, high-mid, high >6 kHz) and issues, the technical findings; severity error must be fixed before a run can complete. Sound effects add sfx: attackMs, decayMs, noisiness (0 tone .. 1 noise) and pitch (startHz, endHz, contourHz with eight readings over the audible part; null = no clear pitch); their image shows the waveform over a log-frequency spectrogram, cyan marking the detected pitch. Songs add music: chords (the harmony of every bar from the notes that sound), energyDb per bar, inKeyPct and outOfKey, clashes (sustained semitone clashes between tracks), tracks (notes, range, density, maxPolyphony, peakDb, rmsDb, centroidHz, bandsDb, activeBars per track: compare rmsDb for the balance and bandsDb for tracks crowding one band; unpitched marks a synth track that only plays noise) and loopSeam. Chords, key fit and clashes come from the notes of pitched synth tracks: drums and noise-only tracks such as rain or crackle do not count. Their image is a piano roll of up to ${SCORE_BARS} bars (bars {from, to}, default from bar 1) with one colour per track, bar numbers, chord names, lanes for drums and noise-only tracks and the level of every bar; notes outside the key lie on darker rows. Pass compareTo (an earlier revision of this asset) to get delta, the before and after of every headline number that changed, plus the previous waveform as a grey outline (sound effects) or changedBars per track (songs): use it to prove an edit did what was asked and nothing else. Pass runId to record that you received the analysis of the current revision before record_review. includeAudio adds a short mono WAV for clients whose model can listen; it is off by default and never required.`,
    inputSchema: inspectInput, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  }, async input => {
    try {
      const inspection = await studio.inspect(input.assetId, { revisionId: input.revisionId, compareTo: input.compareTo, includeAudio: input.includeAudio, bars: input.bars });
      const { asset, revision, report } = inspection;
      if (input.runId) store.inspected(input.runId, input.assetId, revision.id, { errors: report.issues.filter(issue => issue.severity === 'error').length });
      const summary = {
        assetId: asset.id, revisionId: revision.id, asset: { name: asset.name, kind: asset.kind, tags: asset.tags, info: revision.validation.info },
        analysis: report, structure: { valid: revision.validation.valid, issues: revision.validation.issues },
        ...(inspection.compareTo ? { comparedTo: inspection.compareTo } : {}),
        ...(inspection.changedBars ? { changedBars: inspection.changedBars } : {}),
        ...(inspection.bars ? { shownBars: inspection.bars } : {}),
        images: inspection.images.map(({ view, width, height }) => ({ view, width, height })),
        ...(inspection.audio ? { audio: { sampleRate: inspection.audio.sampleRate, seconds: inspection.audio.seconds, channels: 1 } } : {}),
        soundGuide: guideRef,
        note: asset.kind === 'music'
          ? 'Measured on the rendered audio: level, spectrum, energyDb, loopSeam and the track levels. Read from the notes: chords, inKeyPct, outOfKey, clashes and the note counts; tracks that only play noise, and drums, do not count for the harmony. Nobody has listened to it yet.'
          : 'Analysis of the rendered audio. Nobody has listened to it yet.',
      };
      return {
        content: [
          ...inspection.images.map(image => ({ type: 'image' as const, data: image.png.toString('base64'), mimeType: 'image/png' })),
          ...(inspection.audio ? [{ type: 'audio' as const, data: inspection.audio.wav.toString('base64'), mimeType: 'audio/wav' }] : []),
          { type: 'text' as const, text: JSON.stringify(summary) },
        ],
        structuredContent: summary,
      };
    } catch (error) { return errorResult(error); }
  });
  tool('validate_asset', 'Check a revision without images: structure reports the document (ranges, IDs, profile rules), audio the rendered result (silence, clipping, level against the project target). Whether it sounds right still needs inspect_asset and a listener.', assetIdInput.extend({ revisionId: identifier.optional() }), async input => {
    const revision = store.getRevision(input.assetId, input.revisionId);
    if (!revision.validation.valid) return { revisionId: revision.id, structure: revision.validation, audio: null };
    const { report } = await studio.render(input.assetId, revision.id);
    return { revisionId: revision.id, structure: revision.validation, audio: { valid: report.valid, issues: report.issues, level: report.level, silence: report.silence, durationSec: report.durationSec } };
  }, true);
  tool('list_revisions', 'List immutable revisions, newest first. inspect_asset can analyse a selected revision. Restoring creates a new revision and preserves history.', assetIdInput, input => ({ revisions: store.listRevisions(input.assetId).map(rev => ({ id: rev.id, parentId: rev.parentId, label: rev.label, actor: rev.actor, createdAt: rev.createdAt, info: rev.validation.info, valid: rev.validation.valid })) }), true);
  tool('restore_revision', 'Restore an earlier whole-asset state as a new revision. This is a global history operation, not a scoped edit.', schema.restoreInput.extend({ assetId: identifier }), ({ assetId, ...input }) => detailSummary(store.restore(assetId, input)));
  tool('create_variant', 'Duplicate the current asset with all layers and settings. The new asset records its sourceAssetId. Vary it afterwards, for example with sfx_mutate.', assetIdInput.extend({ name: z.string().trim().min(1).max(160) }), input => detailSummary(store.createVariant(input.assetId, input.name)));
  tool('export_asset', 'Export to the local exports folder, or with outputDir straight into a game folder. wav: 16-bit stereo PCM at the project sample rate; bitDepth 24, channels 1 and sampleRate 44100 or 48000 change that. ogg: Ogg Vorbis for smaller game builds, quality 0-10 (default 5), channels and sampleRate as for wav; it keeps the exact length, so loops stay seamless. json: the editable Sonator document with its history. Songs also export as midi (notes, tempo and key without the sounds) and stems (one WAV per audible track; track picks one). loop shapes a song export: off (default) is the whole song with its ring-out, and a set loop region is stored as loop points in the WAV; cut is exactly the loop region; wrap is the loop region with the tail that rings past its end folded into its start, which repeats seamlessly in any engine. Without outputDir, file names carry asset and revision IDs; with outputDir (an absolute path, created if missing) they stay stable (fileName or the asset name) and overwrite the previous export of the same name. No game project is modified beyond writing these files.', assetIdInput.extend({
    format: z.enum(EXPORT_FORMATS).default('wav'), bitDepth: z.union([z.literal(16), z.literal(24)]).optional(), channels: z.union([z.literal(1), z.literal(2)]).optional(),
    sampleRate: z.union([z.literal(44100), z.literal(48000)]).optional(), loop: z.enum(['off', 'cut', 'wrap']).optional(), track: identifier.optional(),
    quality: z.number().int().min(0).max(10).optional(),
    outputDir: z.string().min(1).max(1000).optional(),
    fileName: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/, 'Use 1-80 letters, digits, _ or -, without extension.').optional(),
  }), async input => {
    if (input.outputDir !== undefined && !isAbsolute(input.outputDir)) throw new AppError('INVALID_PATH', 'outputDir must be an absolute path.');
    const { asset, revision } = store.getAsset(input.assetId);
    const stem = `${safeName(asset.name) || 'asset'}${input.outputDir ? '' : `-${asset.id.slice(-8)}-${revision.id.slice(-8)}`}`;
    const dir = input.outputDir ? resolve(input.outputDir) : exportDir;
    const { files } = await studio.buildExport(input.assetId, input, input.fileName ?? stem);
    const query: Record<string, string> = { format: input.format, ...(input.bitDepth ? { bitDepth: String(input.bitDepth) } : {}), ...(input.channels ? { channels: String(input.channels) } : {}), ...(input.sampleRate ? { sampleRate: String(input.sampleRate) } : {}), ...(input.loop ? { loop: input.loop } : {}), ...(input.quality !== undefined ? { quality: String(input.quality) } : {}) };
    mkdirSync(dir, { recursive: true });
    const stemPrefix = `${input.fileName ?? stem}.`;
    const written = files.map(file => {
      const path = join(dir, file.name);
      writeFileSync(path, file.bytes);
      // Each stem has its own download address.
      const track: Record<string, string> = input.format === 'stems' ? { track: file.name.slice(stemPrefix.length, -'.wav'.length) } : {};
      return { path, bytes: file.bytes.length, downloadUrl: `${baseUrl}/api/assets/${asset.id}/export?${new URLSearchParams({ ...query, ...track })}` };
    });
    return { assetId: asset.id, revisionId: revision.id, path: written[0].path, downloadUrl: written[0].downloadUrl, files: written };
  });
  tool('start_run', 'Record a sound task and return the current Sound Guide to apply throughout this run. This does not start an AI model. Attach assetId for edits; for a new sound pass this runId to create_asset.', schema.runInput, input => ({ ...store.startRun(input), soundGuide: SOUND_GUIDE }));
  tool('get_run', 'Read progress, the inspected revision, reviews and budget usage of a run.', runIdInput, input => store.getRun(input.runId), true);
  tool('list_runs', 'List runs, most recently changed first, to find interrupted or unfinished work after a restart or in a new session. Filter by projectId, assetId or status (for example interrupted). Read reviews with get_run; continue an interrupted run with resume_run.', z.object({ projectId: identifier.optional(), assetId: identifier.optional(), status: z.enum(['active', 'completed', 'needs_review', 'cancelled', 'interrupted']).optional(), limit: z.number().int().min(1).max(100).optional() }).strict(), input => {
    const runs = store.listRuns().filter(run => (!input.projectId || run.projectId === input.projectId) && (!input.assetId || run.assetId === input.assetId) && (!input.status || run.status === input.status));
    return { total: runs.length, runs: runs.slice(0, input.limit ?? 20).map(runSummary) };
  }, true);
  tool('resume_run', 'Resume a run interrupted by a service restart and return the current Sound Guide. Reviews and batch budget are kept; reload and inspect the current asset before further edits.', runIdInput, input => ({ ...store.resumeRun(input.runId), soundGuide: SOUND_GUIDE }));
  tool('record_review', 'Record concrete observations against the Sound Guide checklist (envelope, pitch, tone, level, fit, edit fidelity) with the numbers you saw, and the remaining issues, for the exact current revision delivered by inspect_asset(runId). Maximum one initial review plus three correction reviews. This records an analysis-based assessment; it is not proof of how the sound is heard.', schema.reviewInput.extend({ runId: identifier }), ({ runId, ...input }) => store.recordReview(runId, input));
  tool('finish_run', 'Finish the task. completed requires that the current revision was inspected with this run, that the inspection found no technical error, and that its review lists no remaining issue. Otherwise use needs_review to preserve a useful partial result honestly. Either way, tell the user the sound still needs listening.', runIdInput.extend({ status: z.enum(['completed', 'needs_review']) }), input => store.finishRun(input.runId, input.status));
  tool('cancel_run', 'Stop a run while preserving every saved revision.', runIdInput, input => store.finishRun(input.runId, 'cancelled'));
  server.registerResource('sound-workflow', 'sonator://workflow', { mimeType: 'text/markdown', description: 'Portable Sound Artist workflow for Codex, Claude and Antigravity' }, async uri => ({ contents: [{ uri: uri.href, text: WORKFLOW }] }));
  server.registerResource('sound-guide', SOUND_GUIDE.uri, { mimeType: 'text/markdown', description: 'Sound design rules, reference ranges and the review checklist for every sound task' }, async uri => ({ contents: [{ uri: uri.href, text: SOUND_GUIDE.text }] }));
  return server;
}
