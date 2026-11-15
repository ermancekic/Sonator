import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
import * as schema from './contracts.js';
import { applyOperations, LIMITS, morphDocuments } from './engine.js';
import { findIdioms, IDIOMS, type Idiom } from './idioms.js';
import { parseMidi } from './midi.js';
import { songFromMidi } from './midi-import.js';
import { MIX_PRESET_NAMES, MIX_PRESETS, mixPresetBalance, mixPresetOperations } from './mix-presets.js';
import { progressionOf, sequenceOf, ticksPerBar } from './music.js';
import { formatDrums, formatLines } from './notation.js';
import { keySpelling } from './theory.js';
import { PATCH_PARAMS, paramLegend, patchDelta } from './patch.js';
import { DRUM_KITS, INSTRUMENTS, PROFILE_PRESETS, SFX_CATEGORIES } from './presets.js';
import { toMono } from './samples.js';
import { AppError, Store } from './store.js';
import { EXPORT_FORMATS, ROLE_BALANCE, SCORE_BARS, safeName, type Studio } from './studio.js';
import { decodeWav } from './wav.js';
import type { ApplyResult, AssetDetail, AudioDocument, Feedback, MusicDocument, Operation, Revision, SoundRun } from './types.js';

export const WORKFLOW = readFileSync(new URL('../skills/sound-artist/SKILL.md', import.meta.url), 'utf8');
const guideText = readFileSync(new URL('../skills/sound-artist/references/sound-guide.md', import.meta.url), 'utf8');
// The guide carries its own version line, so the text and the reported version cannot drift apart.
export const SOUND_GUIDE = { version: /^Version (\S+)/m.exec(guideText)?.[1] ?? 'unknown', uri: 'sonator://sound-guide', text: guideText };

export function publicError(error: unknown) {
  if (error instanceof AppError) return { code: error.code, message: error.message, status: error.status };
  if (error instanceof z.ZodError) return { code: 'INVALID_INPUT', message: error.issues.map(issue => issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message).join('; '), status: 400 };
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
  const { chords, ...rest } = document;
  return {
    ...rest,
    // The chord track reads as progression text, the form set_chords takes.
    ...(chords?.length ? { progression: progressionOf(document) } : {}),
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
const noteSummary = (note: Feedback) => ({
  id: note.id, text: note.text, ...(note.rating ? { rating: note.rating } : {}), status: note.status, revisionId: note.revisionId,
  ...(note.bar !== undefined ? { bar: note.bar } : {}), ...(note.timeSec !== undefined ? { timeSec: note.timeSec } : {}),
  ...(note.trackId ? { trackId: note.trackId } : {}), ...(note.layerId ? { layerId: note.layerId } : {}),
  ...(note.resolution ? { resolution: note.resolution, resolvedRevisionId: note.resolvedRevisionId } : {}), createdAt: note.createdAt,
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
const editInput = { expectedRevision: identifier, requestId: identifier, runId: identifier.optional() };

export const NOTATION = {
  notes: 'write_notes lines: one voice per line, events in order. event = pitch:steps, [chord]:steps, r:steps (rest) or _:steps (hold the previous note or chord, also across a bar line), with an optional @velocity (1-127). Pitches are a letter, optional # or b, and an octave: C4 is middle C. | ends a bar and every bar must add up exactly. grid = steps per quarter note (default 4, so 16 steps fill a 4/4 bar; 3, 6 or 12 for triplets). Example: "C4:4 E4:4 G4:8 | [C3 E3 G3]:16 | _:16". Macros are expanded before the bar check: C4:2!4 repeats an event 4 times; (A4:2 C5:2)!4 repeats a group; <C5 D5>:4 inside a repeated group takes the next option on each repeat; (C5 D5 E5):4 is a triplet sharing 4 steps (weights such as (C5:2 D5):3 are allowed). After the steps: ~ before the pitch glides in from the previous note (patch glide time; polyphony 1 gives the classic slide), \' staccato (half length), v or v0.5 vibrato depth in semitones, ^+2 or ^-12 bends over the note, *3 retriggers it 3 times (ratchets), ?0.3 drops it with that chance (seeded, the same every time). Chord symbols in braces voice themselves with smooth voice leading: {Am7}:16 or {V7}:8; voicing {low, high, voices} sets the register (default C3-C5, 4 voices). relativeTo "chord": numbers are chord tones of the pattern\'s reference chord (1 root, 3 third, 5 fifth, 7 seventh, 9 ninth, 8 the root an octave up, -5 the fifth below) and the pattern follows the chord track; relativeTo "scale": numbers are scale degrees of the key (pentatonic and blues keys count the degrees of their major or minor scale, so 5 is the fifth); octave puts degree 1 (default 4). b and # on a degree read like on Roman numerals, against the major scale unless the key or chord already alters that step: b3 is the minor third and b7 the minor seventh in every key, #7 the leading tone in minor, #4 the raised fourth.',
  drums: 'write_drums lanes: one character per step: x hit, X accent, o ghost, f flam, r roll (two hits in the step), - rest, | bar line. Macros: x(3,8) is a Euclidean rhythm of 3 hits over 8 steps (x(3,8,2) rotated by 2), [x-o-]!4 repeats a group, x? drops the hit half the time and x?0.3 drops it with that chance (seeded, the same every time). Example: { "kick": "x(3,8)x(3,8)", "snare": "[----x---]!2", "hat": "[x-x-]!3x-xr" }.',
  sequence: 'arrange sequence: one token per bar: a pattern id, A+5 or A-2 for that pattern transposed by semitones in this bar (A(+5) when a pattern is named like A-2), _ to continue a pattern longer than one bar, . for an empty bar; | is optional. Example: "A A+5 B _ | . . C C".',
  chords: 'set_chords progression: bars split by |; chord symbols (Am7, F#m7b5, C/E, Bbmaj9) or Roman numerals counted on the key\'s own scale (in A minor "i | VI | III | VII" is Am F C G, one chord per bar; V7, ii°, V/V; vii° and vi° in a minor key are the raised leading tone and sixth, G#dim and F#dim in A minor; b and # count against the major scale unless the key already alters that step, so bVII is C in D major and in D mixolydian); chords in one bar split it evenly when their number divides its beats or reaches one per beat ("C G" falls on beats 1 and 3 in 4/4), fewer that do not divide the beats fall on whole beats, longer ones first ("C G" in 3/4 on beats 1 and 3, "C G Am" in 4/4 on 1, 3 and 4; read back as "C _ G" and "C _ G Am"); _ holds, . is no chord, % repeats the previous bar. Patterns with follow chord, scale or root play along: write a figure once against the tonic chord (or the pattern\'s chordRef) and place it under every chord. The first chord, and the first after a ., moves it the nearer way, every later one to the octave closest to the chord before, within a fifth of the reference root (a bass written on C2 plays I-IV-V-I as C2 F2 G2 C2); a note that starts up to an eighth before a change and is held at least as long into the new chord plays the new chord; the track the plan names as bass plays the slash note of a slash chord (C/E) where its pattern plays the root.',
  automation: 'set_automation points: "bar:value" pairs counted from bar 1 (2.5 is the middle of bar 2), e.g. "1:-18 5:0 13:0 17:-60" fades in over four bars and out at the end. volume: dB added to the track volume; pan -1..1; cutoff and pitch: semitones; reverb and delay: send 0..1. curve linear (default) or step.',
};

export function createMcpServer(store: Store, studio: Studio, exportDir: string, baseUrl: string): McpServer {
  const server = new McpServer({ name: 'sonator', version: '0.2.0' }, {
    instructions: 'Sonator is a local, deterministic synthesizer for game sound effects and music, not an audio model. Before every sound or music task call get_workflow and apply its Sound Guide throughout creation, variants, edits and reviews. Read the project sound profile and honor explicit user direction. You cannot hear: inspect_asset returns measurements, a critic of the composition and images of the real render, which are your evidence; read them, compare them with your plan and the guide, record concrete observations for the current revision, and tell the user that the result still needs listening. Plan songs with set_plan and set_chords, write patterns that follow the chords, and use find_idioms for worked examples. Write music as compact notation with checked bar lines. Preserve everything outside the requested change with editScope. Edits require the latest expectedRevision and a unique requestId. Read open listening notes with get_feedback and resolve them. The external agent performs all artistic reasoning. Sonator generates no audio with a model; only the optional listen tool sends audio to a model the user configured.',
  });
  function tool<S extends z.ZodObject>(name: string, description: string, inputSchema: S, handler: (input: z.infer<S>) => unknown, options: { readOnly?: boolean; openWorld?: boolean } | boolean = {}) {
    const { readOnly = false, openWorld = false } = typeof options === 'boolean' ? { readOnly: options } : options;
    const definition: z.ZodObject = inputSchema;
    server.registerTool(name, {
      description, inputSchema: definition,
      annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: openWorld },
    }, async input => {
      try { return jsonResult(await handler(input as z.infer<S>)); }
      catch (error) { return errorResult(error); }
    });
  }
  /** Applies operations as one revision for a tool that computed them. */
  const commit = (assetId: string, input: { expectedRevision: string; requestId: string; runId?: string }, operations: Operation[], label: string, editScope = { allowMixChanges: true }) =>
    compactApplyResult(store.apply(assetId, { expectedRevision: input.expectedRevision, requestId: input.requestId, runId: input.runId, label, actor: 'agent', editScope, operations }));
  /** Bytes from an absolute path or base64 data, checked against size and file type. */
  const fileBytes = (input: { path?: string; data?: string }, extensions: string[], maxBytes: number) => {
    if ((input.path === undefined) === (input.data === undefined)) throw new AppError('INVALID_INPUT', 'Give either path (an absolute file path) or data (base64).');
    if (input.path !== undefined) {
      if (!isAbsolute(input.path)) throw new AppError('INVALID_PATH', 'path must be absolute.');
      if (!extensions.includes(extname(input.path).toLowerCase())) throw new AppError('INVALID_PATH', `path must end with ${extensions.join(' or ')}.`);
      const bytes = readFileSync(resolve(input.path));
      if (bytes.length > maxBytes) throw new AppError('FILE_TOO_LARGE', `The file is larger than ${Math.round(maxBytes / 1e6)} MB.`);
      return new Uint8Array(bytes);
    }
    const bytes = Buffer.from(input.data!, 'base64');
    if (bytes.length > maxBytes) throw new AppError('FILE_TOO_LARGE', `The data is larger than ${Math.round(maxBytes / 1e6)} MB.`);
    return new Uint8Array(bytes);
  };

  tool('get_workflow', 'Read and apply the current Sound Guide, review checklist, workflow and precision rules before every sound task. Also returns the notation grammar, every patch parameter and the presets.', z.object({}).strict(), () => ({
    workflow: WORKFLOW, soundGuide: SOUND_GUIDE,
    presets: {
      profiles: Object.keys(PROFILE_PRESETS), sfxCategories: SFX_CATEGORIES.map(category => category.id),
      instruments: INSTRUMENTS.map(instrument => instrument.name), kits: DRUM_KITS.map(kit => kit.name),
    },
    patchParameters: paramLegend(),
    notation: NOTATION,
    mixBalance: ROLE_BALANCE,
    limits: { ...LIMITS, targetMinutes: 10, audioPreviewSeconds: 15, scoreBars: SCORE_BARS },
  }), true);
  tool('list_presets', 'List built-in sound profiles, instruments, drum kits (with the lane names their drum notation uses) and sound-effect generator categories with one-line descriptions. Pass name (an instrument) to get its complete patch and the full parameter table with ranges, defaults and what each parameter does.', z.object({ name: identifier.optional() }).strict(), input => {
    if (input.name === undefined) {
      return {
        profiles: Object.values(PROFILE_PRESETS).map(({ preset, direction, defaults, constraints }) => ({ preset, direction, defaults, constraints })),
        sfxCategories: SFX_CATEGORIES,
        instruments: INSTRUMENTS.map(({ name, group, description }) => ({ name, group, description })),
        kits: DRUM_KITS.map(({ name, group, description, kit }) => ({ name, group, description, lanes: kit.lanes.map(lane => lane.id) })),
      };
    }
    const instrument = INSTRUMENTS.find(entry => entry.name === input.name);
    if (!instrument) throw new AppError('UNKNOWN_PRESET', `There is no instrument named ${input.name}.`, 404);
    return { ...instrument, params: patchDelta(instrument.patch), parameters: PATCH_PARAMS };
  }, true);
  tool('find_idioms', 'Worked examples in Sonator notation, to start from instead of inventing everything: drum grooves and fills by genre, bass lines, arpeggios and comping written as chord tones that follow the chord track, melodic motifs in scale degrees, chord progressions as Roman numerals, and layer recipes for sound effects. Filter by kind (groove, bass, arp, comping, melody, fill, transition, progression, sfx), tags (all must match: genre or mood such as lofi, chiptune, battle, cozy) and text. Each result carries use: the operation to paste (write_drums, write_notes, set_chords, or create_asset plus operations), and how to set follow. With projectId, idioms saved with save_idiom come first. Vary what you take: change notes, rhythm or register so songs do not sound alike.', z.object({
    kind: z.enum(['groove', 'bass', 'arp', 'comping', 'melody', 'fill', 'transition', 'progression', 'sfx']).optional(),
    tags: z.array(z.string().max(40)).max(8).optional(), text: z.string().max(200).optional(), limit: z.number().int().min(1).max(40).optional(), projectId: identifier.optional(),
  }).strict(), input => {
    const saved = input.projectId ? store.listIdioms(input.projectId) as unknown as Idiom[] : [];
    const words = (input.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const own = saved.filter(idiom => (!input.kind || idiom.kind === input.kind) && (input.tags ?? []).every(tag => idiom.tags.map(entry => entry.toLowerCase()).includes(tag.toLowerCase())) && words.every(word => `${idiom.name} ${idiom.description} ${idiom.tags.join(' ')}`.toLowerCase().includes(word)));
    const builtIn = findIdioms({ kind: input.kind, tags: input.tags, text: input.text, limit: input.limit ?? 12 });
    const results = [...own, ...builtIn].slice(0, input.limit ?? 12);
    return { total: IDIOMS.length + saved.length, results: results.map(idiom => ({ ...idiom, use: idiomUse(idiom) })) };
  }, true);
  tool('save_idiom', 'Keep a pattern that worked (approved by the user, or a motif you will reuse) in the project as an idiom: find_idioms with projectId then offers it first. Give the song asset, track and pattern, a name, kind and tags; drums are stored as lanes, synth patterns as lines with their follow mode.', schema.idiomSave.extend({ projectId: identifier }), input => {
    const { revision, asset } = store.getAsset(input.assetId);
    if (asset.projectId !== input.projectId) throw new AppError('RUN_ASSET', 'The asset belongs to another project.');
    const document = revision.document;
    if (document.kind !== 'music') throw new AppError('WRONG_KIND', 'save_idiom keeps song patterns; for a sound effect, keep the asset itself or save its patch to the bank.');
    const track = document.tracks.find(entry => entry.id === input.trackId);
    const pattern = track?.patterns.find(entry => entry.id === input.patternId);
    if (!track || !pattern) throw new AppError('UNKNOWN_PATTERN', 'Give trackId and patternId of an existing pattern.');
    const options = { bars: pattern.bars, timeSignature: document.timeSignature };
    const content = track.kind === 'drums'
      ? (() => { const written = formatDrums(pattern.notes, new Map(track.kit.lanes.map(lane => [lane.midi, lane.id])), options); return { drums: Object.fromEntries(Object.entries(written.lanes).filter(([, cells]) => /[xXofr]/.test(cells))), grid: written.grid }; })()
      : (() => { const written = formatLines(pattern.notes, { ...options, spelling: keySpelling(document.key.tonic, document.key.scale) }); return { lines: written.lines, grid: written.grid, ...(pattern.follow ? { follow: pattern.follow } : {}), ...(pattern.chordRef ? { chordRef: pattern.chordRef } : {}) }; })();
    return store.saveIdiom(input.projectId, {
      kind: input.kind, name: input.name, description: input.description, tags: input.tags, bars: pattern.bars, timeSignature: document.timeSignature,
      bpm: [document.bpm, document.bpm], key: `${document.key.tonic} ${document.key.scale}`, source: { assetId: asset.id, revisionId: revision.id, trackId: track.id, patternId: pattern.id }, ...content,
    });
  });
  tool('list_projects', 'List local projects and their sound profiles (sample rate, level targets, defaults, allowed waveforms, instrument bank, direction).', z.object({}).strict(), () => ({ projects: store.listProjects() }), true);
  tool('create_project', 'Create a local project with a sound profile from a preset: chiptune-8bit, chiptune-16bit (default), synthwave, lofi, techno (hard techno and rave at 150 bpm, -9 LUFS) or custom.', schema.projectInput, input => store.createProject(input));
  tool('update_project', 'Rename a project or replace its sound profile. A complete profile object is required when changing it; read the current one with list_projects first. Existing assets are not changed.', schema.projectUpdate.extend({ projectId: identifier }), ({ projectId, ...input }) => store.updateProject(projectId, input));
  tool('find_assets', 'Find reusable assets by project, words, tags and kind (sfx or music). Each asset carries info with its length.', z.object({ projectId: identifier, q: z.string().max(300).optional(), kind: schema.assetKind.optional() }).strict(), input => ({ assets: store.listAssets(input.projectId, input.q, input.kind) }), true);
  tool('update_asset', 'Rename or retag an asset; find_assets searches names and tags. Metadata only: no new revision, sound untouched.', assetIdInput.extend({ name: z.string().trim().min(1).max(160).optional(), tags: z.array(z.string().max(80)).max(30).optional() }), ({ assetId, ...changes }) => ({ asset: store.updateAsset(assetId, changes) }));
  tool('create_asset', `Create an editable sound effect (kind sfx) or song (kind music). Sound effect: start from a generator with category (${SFX_CATEGORIES.map(category => category.id).join(', ')}) and a seed (the same category and seed always give the same sound), or pass layers (id, name, optional instrument preset); without either you get one plain layer. sfx_search ranks generator seeds against a description. Song: bpm, key {tonic, scale}, timeSignature and bars default to the project profile; tracks lists id, name, kind synth (with an instrument preset) or drums (with a kit). Then plan with set_plan and set_chords and write patterns with apply_operations. Judge the result with inspect_asset. Pass runId to work inside a run.`, schema.createAssetInput.omit({ sourceAssetId: true }), input => detailSummary(store.createAsset(input)));
  tool('get_asset', 'Read the current revision (or revisionId). Sound effects: layers with timing, gain and their patch as params, the parameters that differ from the defaults in the dotted-path form patch_params accepts. Songs: settings, the chord track as progression text, the plan, tracks with their sequence (the arrangement as text), automation, inserts and intensity, patterns with note counts, follow mode and the instrument as params; read the notes themselves with read_notes or read_score. Set includePatches for complete patch objects and note lists.', assetIdInput.extend({ revisionId: identifier.optional(), includePatches: z.boolean().optional() }), input => {
    const detail = store.getAsset(input.assetId);
    return detailSummary(input.revisionId ? { asset: detail.asset, revision: store.getRevision(input.assetId, input.revisionId) } : detail, input.includePatches);
  }, true);
  tool('apply_operations', 'Atomically edit an asset: all operations of a batch succeed or none. SOUND EFFECTS are layers that each play one patch once: pitch is a MIDI note (69 = A4, fractions allowed), start and length (how long the note is held) are seconds, velocity 1-127, gain in dB, pan -1..1, sends {reverb, delay} 0..1. Ops: update_layer {layerId, name?, muted?, locked?, pitch?, start?, length?, velocity?, gain?, pan?, sends?}; add_layer {id, name?, preset? | patch? | copyFrom?, ...}; remove_layer {layerId}; sfx_generate {category, seed?} replaces every layer; sfx_mutate {amount 0..1 (default 0.15), seed?, layerIds?, lock? [parameter paths or groups that stay, e.g. "amp", "osc1.wave"]}. MUSIC is tracks (synth or drums) that own patterns, placed on a bar grid. Ops: song_settings {bpm?, timeSignature?, key?, swing?, swingUnit? 8 | 16, bars?, loop? {from, to} | null}; set_chords {progression, from?} writes the chord track (see get_workflow.notation.chords); set_plan {sections? [{name, from, to, energy 1-5, kind section|stinger|transition}], roles? [{trackId, role melody|counter|harmony|pad|arp|bass|drums|percussion|texture|fx, low?, high?}], notes?, chords?} records the plan that inspect_asset checks; add_track {id, name?, kind?, preset? | patch? | kit?, copyFrom?, index?}; update_track {trackId, name?, volume? (dB), pan?, muted?, locked?, sends?, polyphony?, intensity? 1-4 | null}; remove_track; reorder_tracks {trackIds}; add_pattern {trackId, id, name?, bars? (default 1), copyFrom?, follow? chord|scale|root|off, chordRef?}; update_pattern {trackId, patternId, name?, bars?, follow?, chordRef? | null}; remove_pattern; write_notes {trackId, patternId, lines, grid?, mode? replace|merge, fromBar?, velocity?, relativeTo? chord|scale, octave?, voicing?} for synth tracks; write_drums {trackId, patternId, lanes, grid?, mode?, fromBar?} for drum tracks (lanes not named stay as they are); arrange {trackId, sequence, from?} places patterns (A+5 transposes one placement); transform_notes {trackId, patternId, bars?, transpose?, scaleSteps?, invert? (pivot note), rotate?, reverse?, shift? (ticks, 96 per quarter), strum? (ticks), arpeggiate? {rate (ticks), style up|down|updown|random}, legato? (0.05-1), echo? {count, delay (ticks), decay?}, humanize? {timing (ticks), velocity, seed?}, velocityScale?, velocityAdd?}; edit_notes {trackId, patternId, remove? [{start, pitch}], add? [{start, length, pitch, velocity, glide?, vib?, bend?, ret?, flam?}]} in ticks; set_automation {trackId, param volume|pan|cutoff|pitch|reverb|delay, points, curve?, clear?}; set_inserts {trackId, eq? {lowGain, lowFreq, midGain, midFreq, midQ, highGain, highFreq} | null, comp? {threshold, ratio, attack, release, makeup} | null, duck? {source (track), amount (dB), release} | null}. Notation is described in get_workflow.notation; a wrong bar length is rejected with the line, bar and count. BOTH: patch_params {layerId | trackId (+ laneId for one drum sound), params} sets patch parameters by dotted path, e.g. {"amp.decay":0.3,"filter.type":"lp","filter.cutoff":1800,"glide":0.08}; set_instrument {layerId | trackId (+ laneId), preset | patch | kit} replaces the whole instrument; set_master {gain?, reverb? {size, damp, level, type classic|hall, predelay (s)}, delay? {time, feedback, level}, limiter?, clip? (dB into a soft clipper before the limiter, 0 = off)}. editScope limits what may change: layerIds / trackIds list what is writable (omit for all) and bars {from, to} restricts music edits to those song bars; patches and kits need allowInstrumentChanges; gain, volume, pan, sends, mute, automation, inserts, intensity and master need allowMixChanges; adding, removing, renaming, reordering, locking, patterns and arrange need allowStructureChanges; song_settings, chords and the plan need allowSongSettings. A pattern placed several times sounds on every bar it is placed, so editing it changes all of them; to change one place only, copy it with add_pattern copyFrom and arrange the copy there. Locked layers and tracks cannot change. Never rebuild the whole asset for a local request. Reuse requestId only for an identical retry. The response is compact (new revisionId, info, diff with the changed bars per track, validation); pass response=full for the whole document.', schema.applyRequest.extend({ assetId: identifier, response: z.enum(['compact', 'full']).optional() }), ({ assetId, response, ...request }) => {
    const result = store.apply(assetId, { ...request, actor: 'agent' });
    return response === 'full' ? { ...detailSummary(result), diff: result.diff } : compactApplyResult(result);
  });

  tool('read_notes', 'Read the notes of a song pattern as the same compact notation the write operations take, so you can change a few events and write them back. Synth tracks return lines (one voice per line, chords in brackets, articulation marks) for write_notes, drum tracks return lanes for write_drums, both with the grid they are written in. A following pattern shows its notes as written, against chordRef (or the tonic chord); read_score shows how they sound under each chord. Give patternId for one pattern; without it you get every pattern of the track. bars limits a pattern to some of its bars. Notes that fit no grid come back as offGrid in ticks.', assetIdInput.extend({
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
    const spelling = keySpelling(document.key.tonic, document.key.scale);
    return {
      assetId: input.assetId, revisionId: revision.id, trackId: track.id, kind: track.kind, sequence: sequenceOf(document, track),
      ...(track.kind === 'drums' ? { lanes: track.kit.lanes.map(lane => lane.id) } : {}),
      patterns: patterns.map(pattern => {
        const from = input.bars?.from ?? 1, to = Math.min(input.bars?.to ?? pattern.bars, pattern.bars);
        if (from > to) throw new AppError('INVALID_BARS', `Pattern ${pattern.id} has ${pattern.bars} bar(s); bars must lie within them with from <= to.`);
        // Notation always starts at a bar line, so shift the excerpt to tick 0; fromBar tells where to write it back.
        const notes = pattern.notes.filter(note => note.start >= (from - 1) * barTicks && note.start < to * barTicks).map(note => ({ ...note, start: note.start - (from - 1) * barTicks }));
        const options = { bars: to - from + 1, timeSignature: document.timeSignature };
        const base = { id: pattern.id, name: pattern.name, bars: pattern.bars, fromBar: from, notes: notes.length, ...(pattern.follow ? { follow: pattern.follow, chordRef: pattern.chordRef ?? 'tonic' } : {}) };
        if (track.kind === 'drums') {
          const { grid, lanes, offGrid } = formatDrums(notes, new Map(track.kit.lanes.map(lane => [lane.midi, lane.id])), options);
          // Silent lanes are left out; write_drums leaves lanes it is not given untouched anyway.
          return { ...base, grid, lanes: Object.fromEntries(Object.entries(lanes).filter(([, cells]) => /[xXofr]/.test(cells))), ...(offGrid.length ? { offGrid } : {}) };
        }
        const { grid, lines, offGrid } = formatLines(notes, { ...options, spelling });
        return { ...base, grid, lines, ...(offGrid.length ? { offGrid } : {}) };
      }),
    };
  }, true);
  tool('read_score', 'Read the song bar by bar as it sounds, all tracks at once (up to 32 bars per call): for every bar the section, the planned chord and the heard chord, each synth track\'s notes in notation (voices joined by " / ", chords followed and clips transposed) and the drum lanes that play. offGrid lists notes between the grid steps (strums, played timing) as name@beat, since the notation cannot show them. held, on the first row only, names per track the notes that started before the excerpt and still sound: the notation shows them from the first bar line, but they are not struck again. Use it to check voice leading, register and rhythm across tracks; edit patterns with read_notes and write_notes.', assetIdInput.extend({
    revisionId: identifier.optional(), bars: z.object({ from: z.number().int().min(1).max(256), to: z.number().int().min(1).max(256) }).strict().optional(),
  }), input => studio.score(input.assetId, input.bars ?? {}, input.revisionId), true);

  const inspectInput = assetIdInput.extend({
    revisionId: identifier.optional(), runId: identifier.optional(), compareTo: identifier.optional(), includeAudio: z.boolean().optional(),
    bars: z.object({ from: z.number().int().min(1).max(256), to: z.number().int().min(1).max(256) }).strict().optional(),
  });
  server.registerTool('inspect_asset', {
    description: `Judge what you cannot hear: renders the revision and returns measurements plus images. Always: level (peakDb, rmsDb, lufs for music, clippedSamples, limiterReductionDb), silence (leadMs, tailMs), spectrum (centroidHz = brightness; bandsDb for sub <60 Hz, bass, low-mid, mid, high-mid, high >6 kHz), sharpness in acum (about 1-1.6 mellow, 1.6-2.4 bright, above 3 harsh; white noise is about 3) and issues, the technical findings; severity error must be fixed before a run can complete. Sound effects add sfx: attackMs, decayMs, noisiness (0 tone .. 1 noise) and pitch (startHz, endHz, contourHz with eight readings in Hz with two decimals, from 30 Hz up; null = no clear pitch); their image shows the waveform over a log-frequency spectrogram, cyan marking the detected pitch. Songs add music: chords (the harmony of every bar from the notes that sound) and romans (the same as Roman numerals of the key), energyDb per bar, inKeyPct and outOfKey (the issue KEY_MISMATCH names a key the notes clearly point to instead, often the relative minor or major), clashes (sustained semitone clashes between tracks), tracks (notes, range, density, maxPolyphony, peakDb, rmsDb, centroidHz, bandsDb, sharpness, activeBars per track), audibility (per track the share that stays audible above the rest of the mix, and maskedBy, the track that covers it), loopSeam (jumpDb at the seam, typicalJumpDb between bars inside the loop, clickDb: 6 or more is a click), plan (planned chords the notes do not play, including a wrong third, seventh or fifth and a slash chord without its bass note lowest; the level of every planned section; registers left) and critic (metrics such as stepPct, strongBeatChordTonePct, motifReusePct, bassRootPct, and findings: concrete composition problems phrased as the fix, e.g. melody without rests, no variation for 12 bars, two parts in one register, a loop that ends on the tonic). Harmony comes from the notes of pitched synth tracks: drums and noise-only tracks do not count. The score image is a piano roll of up to ${SCORE_BARS} bars (bars {from, to}) with one colour per track, bar numbers, chord names (red where they depart from the planned chord), drum lanes and the level per bar; songs longer than ${SCORE_BARS} bars also get an overview image of the whole song (sections, where every track plays, chords, levels). Pass compareTo (an earlier revision) to get analysis.delta, the before and after of every headline number that changed, plus the previous waveform as a grey outline (sound effects) or, for songs, changedBars at the top level: per track the bars whose notes sound different (notes only; volume, automation, inserts and instruments show in delta, not there). Pass runId to record that you received the analysis of the current revision before record_review. openFeedback lists listening notes a person left that are still open. includeAudio adds a short mono WAV for clients whose model can listen (Claude Code and Codex do not pass audio to the model; it is never required).`,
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
        ...(inspection.feedback.length ? { openFeedback: inspection.feedback.map(noteSummary) } : {}),
        images: inspection.images.map(({ view, width, height }) => ({ view, width, height })),
        ...(inspection.audio ? { audio: { sampleRate: inspection.audio.sampleRate, seconds: inspection.audio.seconds, channels: 1 } } : {}),
        soundGuide: guideRef,
        note: asset.kind === 'music'
          ? 'Measured on the rendered audio: level, spectrum, sharpness, energyDb, loopSeam, audibility and the track levels. Read from the notes: chords, romans, inKeyPct, outOfKey, clashes, plan and critic; tracks that only play noise, and drums, do not count for the harmony. The critic and audibility are estimates, not hearing. Nobody has listened to it yet.'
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
  tool('normalize_loudness', 'Bring an asset to its loudness target in one step instead of guessing master gains: songs to LUFS (default: the project\'s musicLufs), sound effects to a peak in dBFS (default: the project\'s sfxPeakDb). Measures the render, sets set_master gain, measures again until it lands within 0.2 dB, and commits one revision (none, with changed false, when the gain is already right). Inspect afterwards.', assetIdInput.extend({ ...editInput, target: z.number().min(-40).max(0).optional() }), async input => {
    const result = await studio.normalizeGain(input.assetId, input.target);
    // Already on target: no revision that changes nothing.
    const head = store.getAsset(input.assetId).revision;
    if (head.id === input.expectedRevision && head.document.master.gain === result.gain) return { changed: false, revisionId: head.id, level: result };
    return { ...commit(input.assetId, input, [{ op: 'set_master', gain: result.gain }], `Normalized to ${result.target} ${result.unit}`), level: result };
  });
  tool('balance_mix', `Balance the tracks of a song by role in one step: each track's own RMS is measured and its volume set so the roles sit where the Sound Guide wants them, relative to the melody (or reference): ${Object.entries(ROLE_BALANCE).map(([role, offset]) => `${role} ${offset}`).join(', ')} dB. Roles come from set_plan, else they are guessed from register and polyphony. targets overrides the offset of single tracks (dB against the reference). With normalize (default true) the master gain then brings the song to its LUFS target. One revision; inspect afterwards and fine-tune by ear-free reasoning.`, assetIdInput.extend({
    ...editInput, targets: z.record(identifier, z.number().min(-40).max(12)).optional(), reference: identifier.optional(), normalize: z.boolean().optional(), target: z.number().min(-40).max(0).optional(),
  }), async input => {
    const balance = await studio.balanceTracks(input.assetId, input.targets, input.reference);
    const operations = [...balance.operations];
    let level: Awaited<ReturnType<Studio['gainFor']>> | undefined;
    if (input.normalize !== false) {
      const { asset, revision } = store.getAsset(input.assetId);
      const candidate = operations.length ? applyOperations(revision.document, operations, { allowMixChanges: true }).document : revision.document;
      level = await studio.gainFor(asset.projectId, candidate, input.target);
      if (level.gain !== candidate.master.gain) operations.push({ op: 'set_master', gain: level.gain });
    }
    if (!operations.length) return { changed: false, tracks: balance.tracks, reference: balance.reference, ...(level ? { level } : {}) };
    return { ...commit(input.assetId, input, operations, 'Mix balanced'), tracks: balance.tracks, reference: balance.reference, ...(level ? { level } : {}) };
  });
  tool('apply_mix_preset', `Give a song the mix of a style in one step: ${MIX_PRESET_NAMES.map(name => `${name} (${MIX_PRESETS[name].description})`).join('; ')}. Sets reverb and delay sends per role, insert effects (a low cut on everything but bass and drums, EQ, compression, ducking under the drum track) and the master effects; then, unless switched off, balances the volumes by role (balance) and brings the master to the LUFS target (normalize). Roles come from set_plan, else they are guessed. One revision; every value stays editable.`, assetIdInput.extend({
    ...editInput, preset: z.enum(MIX_PRESET_NAMES as [string, ...string[]]), balance: z.boolean().optional(), normalize: z.boolean().optional(),
  }), async input => {
    const { asset, revision } = store.getAsset(input.assetId);
    if (revision.document.kind !== 'music') throw new AppError('WRONG_KIND', 'Mix presets are for songs.');
    const scope = { allowMixChanges: true };
    const roles = studio.roles(revision.document);
    let operations = mixPresetOperations(revision.document, input.preset, roles);
    let candidate = applyOperations(revision.document, operations, scope).document as MusicDocument;
    if (input.balance !== false) {
      const { reference, targets } = mixPresetBalance(candidate, input.preset, roles);
      const balance = await studio.balanceTracks(input.assetId, targets, reference, candidate);
      operations = [...operations, ...balance.operations];
      if (balance.operations.length) candidate = applyOperations(candidate, balance.operations, scope).document as MusicDocument;
    }
    let level: Awaited<ReturnType<Studio['gainFor']>> | undefined;
    if (input.normalize !== false) {
      level = await studio.gainFor(asset.projectId, candidate);
      if (level.gain !== candidate.master.gain) operations.push({ op: 'set_master', gain: level.gain });
    }
    return { ...commit(input.assetId, input, operations, `Mix preset ${input.preset}`), ...(level ? { level } : {}) };
  });
  tool('list_revisions', 'List immutable revisions, newest first. inspect_asset can analyse a selected revision. Restoring creates a new revision and preserves history.', assetIdInput, input => ({ revisions: store.listRevisions(input.assetId).map(rev => ({ id: rev.id, parentId: rev.parentId, label: rev.label, actor: rev.actor, createdAt: rev.createdAt, info: rev.validation.info, valid: rev.validation.valid })) }), true);
  tool('restore_revision', 'Restore an earlier whole-asset state as a new revision. This is a global history operation, not a scoped edit.', schema.restoreInput.extend({ assetId: identifier }), ({ assetId, ...input }) => detailSummary(store.restore(assetId, input)));
  tool('create_variant', 'Duplicate the current asset with all layers and settings. The new asset records its sourceAssetId. Vary it afterwards, for example with sfx_mutate.', assetIdInput.extend({ name: z.string().trim().min(1).max(160) }), input => detailSummary(store.createVariant(input.assetId, input.name)));
  tool('create_variant_set', 'Make a set of variations of a sound effect for repeated sounds (footsteps, hits, shots), so repeats do not sound mechanical: each variant is a copy mutated by amount (default 0.1) with its own seed, tagged with the set name. lock keeps parameters (for example "pitch" is not a parameter, but "amp" or "pitchEnv.amount" are). Export them together with export_sprite, which can record pitch and volume randomization for the engine.', assetIdInput.extend({
    count: z.number().int().min(2).max(12), amount: z.number().min(0.01).max(0.5).optional(), name: z.string().trim().min(1).max(120).optional(),
    lock: z.array(z.string().max(40)).max(40).optional(), seed: z.number().int().min(0).max(0xffffff).optional(),
  }), input => {
    const base = store.getAsset(input.assetId);
    if (base.asset.kind !== 'sfx') throw new AppError('WRONG_KIND', 'Variant sets are for sound effects.');
    const name = input.name ?? base.asset.name;
    const tag = `set:${safeName(name.toLowerCase(), 60)}`;
    const variants = [];
    for (let index = 1; index <= input.count; index++) {
      const copy = store.createVariant(input.assetId, `${name} ${index}`);
      const mutated = store.apply(copy.asset.id, {
        expectedRevision: copy.revision.id, requestId: `variant-set-${copy.asset.id}`, label: 'Variant of the set', actor: 'agent', editScope: { allowInstrumentChanges: true },
        operations: [{ op: 'sfx_mutate', amount: input.amount ?? 0.1, seed: (input.seed ?? 1) * 1000 + index, ...(input.lock ? { lock: input.lock } : {}) }],
      });
      const tagged = store.updateAsset(copy.asset.id, { tags: [...new Set([...base.asset.tags, tag])] });
      variants.push({ assetId: tagged.id, name: tagged.name, revisionId: mutated.revision.id, durationSec: mutated.asset.info.durationSec });
    }
    return { tag, variants };
  });
  tool('morph_assets', 'Create a new sound effect between two others: amount 0 is the first, 1 the second. Layers pair up by position; every number moves between the two values (times and frequencies on a log scale), choices switch at the half, and a layer only one sound has fades with the morph. Good for families (a small and a large explosion give a medium one) and transitions between states.', z.object({
    assetA: identifier, assetB: identifier, amount: z.number().min(0).max(1), name: z.string().trim().min(1).max(160), tags: z.array(z.string().max(80)).max(30).optional(), runId: identifier.optional(),
  }).strict(), input => {
    const a = store.getAsset(input.assetA), b = store.getAsset(input.assetB);
    if (a.revision.document.kind !== 'sfx' || b.revision.document.kind !== 'sfx') throw new AppError('WRONG_KIND', 'morph_assets works on two sound effects.');
    if (a.asset.projectId !== b.asset.projectId) throw new AppError('RUN_ASSET', 'Both sounds must belong to the same project.');
    const document = morphDocuments(a.revision.document, b.revision.document, input.amount);
    return detailSummary(store.createAssetFromDocument({ projectId: a.asset.projectId, name: input.name, tags: input.tags, runId: input.runId, label: `Morph ${Math.round(input.amount * 100)} % from ${a.asset.name} to ${b.asset.name}` }, document, 'agent'));
  });
  tool('listen', 'Ask an audio-capable model about an asset: renders it (or bars of a song), sends a mono excerpt of up to 60 s to the listener the user configured (Gemini, or an OpenAI-compatible endpoint such as a local Qwen-Omni) and returns its answer. Ask perceptual questions (balance, harshness, mood, what stands out, whether a part is audible), not music theory. The answer is a model\'s opinion, not a person listening; weigh it against the measurements. Fails with LISTENER_DISABLED unless the user set SONATOR_LISTENER; this sends audio to that service.', assetIdInput.extend({
    question: z.string().trim().min(3).max(1000), bars: z.object({ from: z.number().int().min(1).max(256), to: z.number().int().min(1).max(256) }).strict().optional(),
  }), input => studio.listen(input.assetId, input.question, { bars: input.bars }), { openWorld: true });
  tool('get_feedback', 'Read the listening notes a person left on an asset in the editor: what to change, where (song bar or sound-effect time, track or layer) and thumbs up or down. Open notes block finish_run completed until you deal with each and mark it with resolve_feedback.', assetIdInput.extend({ status: z.enum(['open', 'resolved']).optional() }), input => ({ assetId: input.assetId, notes: store.listFeedback(input.assetId, input.status).map(noteSummary) }), true);
  tool('resolve_feedback', 'Mark a listening note as dealt with: say what you changed (resolution) and in which revision. Use status open to reopen one. The person sees the resolution in the editor.', z.object({
    noteId: identifier, resolution: z.string().trim().min(1).max(2000), revisionId: identifier.optional(), status: z.enum(['open', 'resolved']).optional(),
  }).strict(), input => noteSummary(store.updateFeedback(input.noteId, { status: input.status ?? 'resolved', resolution: input.resolution, ...(input.revisionId ? { resolvedRevisionId: input.revisionId } : {}) })));
  tool('import_midi', 'Create a song from a MIDI file (path to a local .mid file, or base64 data): tracks with instruments chosen from the General MIDI programs, channel 10 as drums on the kit lanes, notes cut into reusable patterns of patternBars bars (identical chunks become one pattern), one tempo (the one that lasts longest), one metre (the one covering most of the file; a pickup is shifted so downbeats land on bar lines) and the key from the file (else the key is estimated from the pitched notes: the bass and chords at the start and the end, and cadences, decide between relative major and minor); notes within 3 ticks of the grid are snapped, and the report lists every such adjustment in words. Use it for sketches the user played in, then plan, re-voice and arrange with the usual tools.', z.object({
    projectId: identifier, name: z.string().trim().min(1).max(160), path: z.string().min(1).max(1000).optional(), data: z.string().max(12_000_000).optional(),
    patternBars: z.number().int().min(1).max(16).optional(), tags: z.array(z.string().max(80)).max(30).optional(), runId: identifier.optional(),
  }).strict(), input => {
    const bytes = fileBytes(input, ['.mid', '.midi'], 4_000_000);
    const { document, report } = songFromMidi(parseMidi(bytes), { patternBars: input.patternBars });
    const detail = store.createAssetFromDocument({ projectId: input.projectId, name: input.name, tags: input.tags, runId: input.runId, label: 'Imported from MIDI' }, document, input.runId ? 'agent' : 'import');
    return { ...detailSummary(detail), import: report };
  });
  tool('import_sample', 'Import a WAV file (path or base64; 8-32 bit PCM or float, mono or stereo, up to 120 s) as a project sample that oscillators can play with wave "sample" and sample set to its ID (patch_params {"osc1.wave":"sample","osc1.sample":"<id>"}); root is the MIDI note the recording sounds at (default 60). source and license are required so the project records where the audio came from. Trim, loop, fades and gain are settings, never baked in; change them with update_sample.', z.object({
    projectId: identifier, name: z.string().trim().min(1).max(160), path: z.string().min(1).max(1000).optional(), data: z.string().max(12_000_000).optional(),
    root: z.number().min(0).max(127).optional(), source: z.string().min(1).max(500), license: z.string().min(1).max(200),
    loop: z.object({ start: z.number().int().min(0), end: z.number().int().min(1) }).strict().optional(), fadeIn: z.number().min(0).max(10).optional(), fadeOut: z.number().min(0).max(10).optional(), gain: z.number().min(-48).max(24).optional(),
  }).strict(), input => {
    const bytes = fileBytes(input, ['.wav'], 64_000_000);
    const decoded = decodeWav(bytes);
    const { path: _path, data: _data, projectId, ...settings } = input;
    return store.importSample(projectId, settings, toMono(decoded.left, decoded.right), decoded.sampleRate);
  });
  tool('list_samples', 'List the samples of a project with their settings (sample rate, length in frames, root, trim, loop, fades, gain, source and license).', z.object({ projectId: identifier }).strict(), input => ({ samples: store.listSamples(input.projectId) }), true);
  tool('update_sample', 'Change the settings of a project sample: name, root note, trim {start, end} in frames, loop {start, end} in frames within the trimmed region (null for none), fades in seconds, gain in dB, source, license. The audio itself never changes; assets that play the sample sound different from their next render.', schema.sampleUpdate.extend({ sampleId: identifier }), ({ sampleId, ...changes }) => store.updateSample(sampleId, changes));
  tool('export_asset', 'Export to the local exports folder, or with outputDir straight into a game folder. wav: 16-bit stereo PCM at the project sample rate; bitDepth 24, channels 1 and sampleRate 44100 or 48000 change that. ogg: Ogg Vorbis for smaller game builds, quality 0-10 (default 5), channels and sampleRate as for wav; it keeps the exact length, and a loop region is written as LOOPSTART and LOOPLENGTH comments (what RPG Maker reads). json: the editable Sonator document with its history. Songs also export as midi (notes, tempo and key without the sounds), stems (one WAV per audible track; track picks one) and adaptive: the loop, every section of the plan as a seamless loop of its own, stingers and transitions as one-shots, one layer per intensity level (update_track intensity), an adaptive.json manifest and a Godot editor script that sets BPM, beat counts and loops and builds AudioStreamInteractive and AudioStreamSynchronized resources (audio ogg or wav). loop shapes a song export: off (default) is the whole song with its ring-out, and a set loop region is stored as loop points in the WAV; cut is exactly the loop region; wrap is the loop region with the tail that rings past its end folded into its start, which repeats seamlessly in any engine. metadata adds name.meta.json with bpm, beats, loop points in samples and seconds, sections and import hints for Godot, GameMaker and RPG Maker (with cut or wrap its bars and times count from the loop start). Each written audio file reports audio: seconds, frames, sampleRate and loop points. Without outputDir, file names carry asset and revision IDs; with outputDir (an absolute path, created if missing) they stay stable (fileName or the asset name) and overwrite the previous export of the same name. No game project is modified beyond writing these files.', assetIdInput.extend({
    format: z.enum(EXPORT_FORMATS).default('wav'), bitDepth: z.union([z.literal(16), z.literal(24)]).optional(), channels: z.union([z.literal(1), z.literal(2)]).optional(),
    sampleRate: z.union([z.literal(44100), z.literal(48000)]).optional(), loop: z.enum(['off', 'cut', 'wrap']).optional(), track: identifier.optional(),
    quality: z.number().int().min(0).max(10).optional(), metadata: z.boolean().optional(), audio: z.enum(['wav', 'ogg']).optional(),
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
      // Each stem has its own download address; other side files are only written to disk.
      const track: Record<string, string> = input.format === 'stems' && file.name.endsWith('.wav') ? { track: file.name.slice(stemPrefix.length, -'.wav'.length) } : {};
      const downloadable = (input.format !== 'adaptive') && (file.format !== 'metadata');
      return { path, bytes: file.bytes.length, ...(file.audio ? { audio: file.audio } : {}), ...(downloadable ? { downloadUrl: `${baseUrl}/api/assets/${asset.id}/export?${new URLSearchParams({ ...query, ...track })}` } : {}) };
    });
    return { assetId: asset.id, revisionId: revision.id, path: written[0].path, ...(written[0].downloadUrl ? { downloadUrl: written[0].downloadUrl } : {}), files: written };
  });
  tool('export_sprite', 'Export several sound effects as one audio sprite: one file with short silences between the sounds and a sprite.json map in the Howler.js form {src, sprite: {name: [offsetMs, durationMs]}}, plus the per-play variation an engine should add (pitchCents, volumeDb), e.g. for a variant set. Give assetIds, or projectId with tag (such as the tag create_variant_set returns).', z.object({
    assetIds: z.array(identifier).min(1).max(64).optional(), projectId: identifier.optional(), tag: z.string().max(80).optional(), name: z.string().trim().min(1).max(80),
    format: z.enum(['wav', 'ogg']).optional(), quality: z.number().int().min(0).max(10).optional(), gapSeconds: z.number().min(0).max(2).optional(),
    pitchCents: z.number().min(0).max(1200).optional(), volumeDb: z.number().min(0).max(24).optional(), outputDir: z.string().min(1).max(1000).optional(),
  }).strict(), async input => {
    if (input.outputDir !== undefined && !isAbsolute(input.outputDir)) throw new AppError('INVALID_PATH', 'outputDir must be an absolute path.');
    const ids = input.assetIds ?? (input.projectId && input.tag ? store.listAssets(input.projectId, '', 'sfx').filter(asset => asset.tags.includes(input.tag!)).map(asset => asset.id) : []);
    if (!ids.length) throw new AppError('INVALID_INPUT', 'Give assetIds, or projectId and a tag that sound effects carry.');
    const files = await studio.buildSprite(ids, { name: input.name, format: input.format, quality: input.quality, gapSeconds: input.gapSeconds, pitchCents: input.pitchCents, volumeDb: input.volumeDb });
    const dir = input.outputDir ? resolve(input.outputDir) : exportDir;
    mkdirSync(dir, { recursive: true });
    return { sounds: ids.length, files: files.map(file => { const path = join(dir, file.name); writeFileSync(path, file.bytes); return { path, bytes: file.bytes.length }; }) };
  });
  tool('start_run', 'Record a sound task and return the current Sound Guide to apply throughout this run, and the open listening notes of the asset. This does not start an AI model. Attach assetId for edits; for a new sound pass this runId to create_asset.', schema.runInput, input => {
    const run = store.startRun(input);
    return { ...run, soundGuide: SOUND_GUIDE, ...(run.assetId ? { openFeedback: store.listFeedback(run.assetId, 'open').filter(note => note.text).map(noteSummary) } : {}) };
  });
  tool('get_run', 'Read progress, the inspected revision, reviews and budget usage of a run.', runIdInput, input => store.getRun(input.runId), true);
  tool('list_runs', 'List runs, most recently changed first, to find interrupted or unfinished work after a restart or in a new session. Filter by projectId, assetId or status (for example interrupted). Read reviews with get_run; continue an interrupted run with resume_run.', z.object({ projectId: identifier.optional(), assetId: identifier.optional(), status: z.enum(['active', 'completed', 'needs_review', 'cancelled', 'interrupted']).optional(), limit: z.number().int().min(1).max(100).optional() }).strict(), input => {
    const runs = store.listRuns().filter(run => (!input.projectId || run.projectId === input.projectId) && (!input.assetId || run.assetId === input.assetId) && (!input.status || run.status === input.status));
    return { total: runs.length, runs: runs.slice(0, input.limit ?? 20).map(runSummary) };
  }, true);
  tool('resume_run', 'Resume a run interrupted by a service restart and return the current Sound Guide and open listening notes. Reviews and batch budget are kept; reload and inspect the current asset before further edits.', runIdInput, input => {
    const run = store.resumeRun(input.runId);
    return { ...run, soundGuide: SOUND_GUIDE, ...(run.assetId ? { openFeedback: store.listFeedback(run.assetId, 'open').filter(note => note.text).map(noteSummary) } : {}) };
  });
  tool('record_review', 'Record concrete observations against the Sound Guide checklist (for sound effects: envelope, pitch, tone, level, fit, edit fidelity; for music also harmony, melody, rhythm, structure, mix and the critic\'s findings) with the numbers you saw, and the remaining issues, for the exact current revision delivered by inspect_asset(runId). Maximum one initial review plus three correction reviews. This records an analysis-based assessment; it is not proof of how the sound is heard.', schema.reviewInput.extend({ runId: identifier }), ({ runId, ...input }) => store.recordReview(runId, input));
  tool('finish_run', 'Finish the task. completed requires that the current revision was inspected with this run, that the inspection found no technical error, that its review lists no remaining issue, and that no listening note of a person is still open. Otherwise use needs_review to preserve a useful partial result honestly. Either way, tell the user the sound still needs listening.', runIdInput.extend({ status: z.enum(['completed', 'needs_review']) }), input => store.finishRun(input.runId, input.status));
  tool('cancel_run', 'Stop a run while preserving every saved revision.', runIdInput, input => store.finishRun(input.runId, 'cancelled'));

  // sfx_search returns images, so it is registered with its own content list.
  server.registerTool('sfx_search', {
    description: 'Search sound-effect candidates by description with CLAP, a local model that scores how well audio matches text: renders many generator seeds (one category, or all of them) or mutations of an existing asset (baseAssetId, amount), ranks them against prompt and returns the best few with score, recipe (create_asset with category and seed, or sfx_mutate with seed and amount on the base) and a spectrogram each. Scores rank candidates, they do not prove quality; create the one you pick and inspect it. The model (about 155 MB) downloads on first use, which takes a while; it then runs offline.',
    inputSchema: z.object({
      projectId: identifier, prompt: z.string().trim().min(2).max(200), category: schema.sfxCategory.optional(), baseAssetId: identifier.optional(),
      count: z.number().int().min(2).max(48).optional(), keep: z.number().int().min(1).max(8).optional(), amount: z.number().min(0.02).max(0.6).optional(),
    }).strict(),
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }, async input => {
    try {
      const result = await studio.sfxSearch(input.projectId, input);
      const summary = { ...result, best: result.best.map(({ png: _png, ...entry }) => entry) };
      return { content: [...result.best.map(entry => ({ type: 'image' as const, data: entry.png.toString('base64'), mimeType: 'image/png' })), { type: 'text' as const, text: JSON.stringify(summary) }], structuredContent: summary };
    } catch (error) { return errorResult(error); }
  });

  server.registerResource('sound-workflow', 'sonator://workflow', { mimeType: 'text/markdown', description: 'Portable Sound Artist workflow for Codex, Claude and Antigravity' }, async uri => ({ contents: [{ uri: uri.href, text: WORKFLOW }] }));
  server.registerResource('sound-guide', SOUND_GUIDE.uri, { mimeType: 'text/markdown', description: 'Sound design rules, reference ranges and the review checklist for every sound task' }, async uri => ({ contents: [{ uri: uri.href, text: SOUND_GUIDE.text }] }));
  return server;
}

/** The operation that puts an idiom to use. */
export function idiomUse(idiom: Idiom) {
  if (idiom.drums) return { operation: { op: 'write_drums', lanes: idiom.drums, ...(idiom.grid ? { grid: idiom.grid } : {}) }, pattern: { bars: idiom.bars } };
  if (idiom.lines) {
    return {
      operation: { op: 'write_notes', lines: idiom.lines, ...(idiom.grid ? { grid: idiom.grid } : {}), ...(idiom.relativeTo ? { relativeTo: idiom.relativeTo } : {}), ...(idiom.octave !== undefined ? { octave: idiom.octave } : {}) },
      pattern: { bars: idiom.bars, ...(idiom.follow ? { follow: idiom.follow } : {}) },
      ...(idiom.follow ? { note: `Create the pattern with add_pattern follow "${idiom.follow}" and set a chord track with set_chords so it plays along.` }
        : idiom.relativeTo === 'scale' && idiom.scale ? { note: `Scale degrees of the song key; meant for a ${idiom.scale} key.` } : {}),
    };
  }
  if (idiom.progression) return { operation: { op: 'set_chords', progression: idiom.progression }, ...(idiom.scale ? { note: `Meant for a ${idiom.scale} key.` } : {}) };
  if (idiom.layers) {
    return {
      create_asset: { kind: 'sfx', layers: idiom.layers.map(layer => ({ id: layer.id, name: layer.name })) },
      operations: idiom.layers.flatMap(layer => [
        { op: 'patch_params', layerId: layer.id, params: layer.params },
        { op: 'update_layer', layerId: layer.id, pitch: layer.pitch, start: layer.start ?? 0, length: layer.length, ...(layer.gain !== undefined ? { gain: layer.gain } : {}) },
      ]),
      note: 'Apply the operations with editScope allowInstrumentChanges and allowMixChanges.',
    };
  }
  return {};
}
