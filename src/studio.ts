// Node-only. Renders revisions to audio, analyses them, draws inspection images, builds export files and commits the
// level actions. REST routes and MCP tools both go through here, so a download and an agent export are the same bytes,
// and the editor's level buttons and the agent's level tools make the same revision.
import { createHash } from 'node:crypto';
import { analyzeAudio, stemStats } from './dsp/analyze.js';
import { round } from './dsp/math.js';
import { audibility, bandMatrix, sharpness, type BandMatrix } from './dsp/perceptual.js';
import { createRenderer, createSongRenderer, SFX_MAX_SECONDS, songBarSeconds } from './dsp/render.js';
import { applyOperations, createDocument, fullScope, mutatePatchDocument } from './engine.js';
import { encodePng } from './images.js';
import { encodeMidi } from './midi.js';
import { mixPresetBalance, mixPresetOperations } from './mix-presets.js';
import { diffMusic, flattenTrack, ticksPerBar } from './music.js';
import { hasPitch } from './patch.js';
import { plotOverview, plotScore, plotSound, plotThumbnail } from './plots.js';
import { SFX_CATEGORIES } from './presets.js';
import { readScore } from './score-text.js';
import { analyzeSong, type StemLevel } from './song-analysis.js';
import { AppError, type Store } from './store.js';
import { noteName, scalePitchClasses, keySpelling } from './theory.js';
import { trackRoles } from './critic.js';
import { encodeWav } from './wav.js';
import { encodeOgg } from './encode.js';
import { beatTempo, godotScript, type AdaptiveEntry, type AdaptiveManifest } from './adaptive.js';
import { listen as askListener, listenerConfig } from './listener.js';
import type {
  AnalysisReport, ApplyRequest, ApplyResult, Asset, AudioDocument, Feedback, Issue, MusicDocument, Operation, Project, Renderer, Revision, SampleData,
  SfxCategory, SfxDocument, TrackRole,
} from './types.js';

export interface Rendered { left: Float32Array; right: Float32Array; sampleRate: number; report: AnalysisReport; flagged: number[] }
/** What every committed edit carries besides its operations; without an actor the store records a human. */
export type EditEnvelope = Pick<ApplyRequest, 'expectedRevision' | 'requestId' | 'runId' | 'actor'>;
/** The master gain a level action found, with the loudness before and after it: LUFS for songs, peak dBFS for sound effects. */
export interface GainLevel { gain: number; before: number | null; after: number | null; target: number; unit: 'LUFS' | 'dBFS'; limiterReductionDb: number }
/** A track's own level, the level its role asks for and the volume change that gets it there. */
export interface TrackLevel { id: string; role: string; rmsDb: number; targetDb: number; change: number }
/**
 * What a level action did. applied is the revision it committed, or null when the levels already sat right on the
 * expected head; revisionId is then that head. level comes with normalizing, tracks and reference with balancing.
 */
export interface LevelOutcome { applied: ApplyResult | null; revisionId: string; level?: GainLevel; tracks?: TrackLevel[]; reference?: string }
/** Length and loop points of an exported audio file, so a caller need not parse headers to check them. */
export interface ExportAudioInfo { seconds: number; frames: number; sampleRate: number; loop?: { startSample: number; lengthSamples: number; startSeconds: number; endSeconds: number } }
export interface ExportFile { name: string; mime: string; bytes: Buffer; format: string; audio?: ExportAudioInfo }
export const EXPORT_FORMATS = ['wav', 'ogg', 'json', 'midi', 'stems', 'adaptive'] as const;
export interface ExportOptions {
  format: (typeof EXPORT_FORMATS)[number];
  bitDepth?: 16 | 24;
  channels?: 1 | 2;
  /** Ogg Vorbis quality 0-10. */
  quality?: number;
  sampleRate?: 44100 | 48000;
  /**
   * Music only. off (default): the whole song with its ring-out. cut: exactly the loop region. wrap: the loop region
   * with the tail that rings past its end folded into its start, so the file repeats without a gap or a cut tail.
   */
  loop?: 'off' | 'cut' | 'wrap';
  /** stems: only this track. */
  track?: string;
  /** Also write name.meta.json with tempo, beats, loop points and engine import hints. */
  metadata?: boolean;
  /** adaptive: the audio format of the parts (default ogg). */
  audio?: 'wav' | 'ogg';
}
export interface InspectOptions { revisionId?: string; compareTo?: string; includeAudio?: boolean; bars?: { from: number; to: number } }
export interface Inspection {
  asset: Asset; revision: Revision; report: AnalysisReport;
  images: { view: string; width: number; height: number; png: Buffer }[];
  audio?: { wav: Buffer; sampleRate: number; seconds: number };
  compareTo?: string;
  /** Music with compareTo: the bars of every track that sound different. */
  changedBars?: { trackId: string; bars: string }[];
  /** Music: the bar range the image shows. */
  bars?: { from: number; to: number };
  /** Listening notes from a person that are still open. */
  feedback: Feedback[];
}

const CACHE_BYTES = 200 * 1024 * 1024;
const SLICE_FRAMES = 8192;
const AUDIO_PREVIEW_SECONDS = 15;
const AUDIO_PREVIEW_RATE = 22050;
const LISTEN_SECONDS = 60;
export const SCORE_BARS = 16;
export const safeName = (text: string, length = 80) => text.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, length);
/** Loudness of each role relative to the melody, in dB RMS: the balance the Sound Guide recommends. */
export const ROLE_BALANCE: Record<TrackRole, number> = { melody: 0, bass: -1, drums: -1, percussion: -6, counter: -4, arp: -6, harmony: -7, pad: -9, texture: -12, fx: -8 };

/** Every patch of a document, with where it sits. */
function patchesOf(document: AudioDocument) {
  if (document.kind === 'sfx') return document.layers.map(layer => ({ where: { layerId: layer.id }, label: `Layer ${layer.id}`, patch: layer.patch }));
  return document.tracks.flatMap(track => track.kind === 'synth'
    ? [{ where: { trackId: track.id }, label: `Track ${track.id}`, patch: track.patch }]
    : track.kit.lanes.map(lane => ({ where: { trackId: track.id }, label: `Track ${track.id}, lane ${lane.id}`, patch: lane.patch })));
}
/** Oscillators that should play a sample the project does not have (deleted, or never set): they stay silent. */
function missingSamples(document: AudioDocument, samples: Map<string, SampleData>): Issue[] {
  const issues: Issue[] = [];
  for (const { where, label, patch } of patchesOf(document)) {
    for (const [name, osc] of [['osc1', patch.osc1], ['osc2', patch.osc2]] as const) {
      if (osc.wave !== 'sample' || osc.level === 0 || samples.has(osc.sample)) continue;
      issues.push({ code: 'MISSING_SAMPLE', severity: 'warning', ...where, message: `${label}: ${name} plays ${osc.sample ? `sample ${osc.sample}, which the project does not have` : 'no sample'}, so it is silent. Pick one with list_samples or import_sample.` });
    }
  }
  return issues;
}

/**
 * RMS in dB of a track's own render over the bars it plays in: the level a listener hears while the part sounds. A part
 * that plays in a few bars only would read far too quiet over the whole song.
 */
function activeRmsDb(document: MusicDocument, trackId: string, left: Float32Array, right: Float32Array, rate: number): number {
  const track = document.tracks.find(entry => entry.id === trackId);
  if (!track) return -200;
  const barTicks = ticksPerBar(document), barFrames = songBarSeconds(document) * rate;
  const bars = new Set<number>();
  for (const note of flattenTrack(document, track)) {
    const first = Math.floor(note.start / barTicks), last = Math.floor((note.start + Math.max(1, note.length) - 1) / barTicks);
    for (let bar = first; bar <= last && bar < document.bars; bar++) bars.add(bar);
  }
  let sum = 0, count = 0;
  for (const bar of bars) {
    const from = Math.round(bar * barFrames), to = Math.min(left.length, Math.round((bar + 1) * barFrames));
    for (let i = from; i < to; i++) { sum += (left[i] * left[i] + right[i] * right[i]) * 0.5; count++; }
  }
  return count ? round(Math.max(-200, 20 * Math.log10(Math.max(1e-10, Math.sqrt(sum / count)))), 1) : -200;
}

/** The numbers an agent compares between two revisions. */
function headline(report: AnalysisReport): Record<string, number | null> {
  return {
    durationSec: report.durationSec, peakDb: report.level.peakDb, rmsDb: report.level.rmsDb, lufs: report.level.lufs,
    limiterReductionDb: report.level.limiterReductionDb, centroidHz: report.spectrum.centroidHz, sharpness: report.sharpness ?? null,
    ...Object.fromEntries(report.spectrum.bandsDb.map((value, index) => [`band.${['sub', 'bass', 'lowMid', 'mid', 'highMid', 'high'][index]}Db`, value])),
    ...(report.sfx ? { attackMs: report.sfx.attackMs, decayMs: report.sfx.decayMs, noisiness: report.sfx.noisiness, pitchStartHz: report.sfx.pitch.startHz, pitchEndHz: report.sfx.pitch.endHz } : {}),
    ...(report.music ? {
      inKeyPct: report.music.inKeyPct, clashes: report.music.clashes.length, criticFindings: report.music.critic?.findings.length ?? null,
      planChordMismatches: report.music.plan?.chords.length ?? null,
      ...Object.fromEntries(report.music.tracks.flatMap(track => [[`track.${track.id}.rmsDb`, track.rmsDb], [`track.${track.id}.notes`, track.notes]])),
      ...Object.fromEntries((report.music.audibility ?? []).map(entry => [`track.${entry.id}.audibilityPct`, entry.audibilityPct])),
    } : {}),
  };
}

export class Studio {
  private readonly cache = new Map<string, Rendered>();
  private cacheBytes = 0;
  private readonly samples = new Map<string, { signature: string; data: Map<string, SampleData> }>();

  constructor(private readonly store: Store, private readonly dataDir?: string) {}

  /**
   * What a rendered view of a revision depends on besides the revision itself: the project's samples and loudness
   * targets. Rendered views use it as their ETag, so they stay cacheable but refresh when a sample or target changes.
   */
  renderTag(assetId: string, revisionId?: string): string {
    const { asset } = this.store.getAsset(assetId);
    const revision = revisionId ?? asset.headRevisionId;
    const { loudness } = this.store.getProject(asset.projectId).profile;
    return `"${createHash('sha1').update(`${revision}:${this.samplesFor(asset.projectId).signature}:${loudness.sfxPeakDb}:${loudness.musicLufs}`).digest('hex').slice(0, 20)}"`;
  }

  /** The project's samples ready to play, rebuilt when a sample or its settings change. */
  samplesFor(projectId: string): { signature: string; data: Map<string, SampleData> } {
    const infos = this.store.listSamples(projectId);
    const signature = infos.length ? createHash('sha1').update(JSON.stringify(infos)).digest('hex').slice(0, 12) : '';
    const cached = this.samples.get(projectId);
    if (cached && cached.signature === signature) return cached;
    const entry = { signature, data: infos.length ? this.store.sampleData(projectId) : new Map<string, SampleData>() };
    this.samples.set(projectId, entry);
    return entry;
  }

  /** Runs a finite renderer to its end in slices, yielding to the event loop so other requests keep being served. */
  private async drain(renderer: Renderer, frames = renderer.totalFrames): Promise<{ left: Float32Array; right: Float32Array }> {
    if (frames === null) throw new AppError('RENDER_ENDLESS', 'A looping song has no end.');
    const left = new Float32Array(frames), right = new Float32Array(frames);
    const sliceL = new Float32Array(SLICE_FRAMES), sliceR = new Float32Array(SLICE_FRAMES);
    let done = 0, yielded = performance.now();
    while (done < frames) {
      const count = renderer.process(sliceL, sliceR, Math.min(SLICE_FRAMES, frames - done));
      if (count === 0) break;
      left.set(sliceL.subarray(0, count), done); right.set(sliceR.subarray(0, count), done);
      done += count;
      if (performance.now() - yielded > 30) { await new Promise<void>(resolve => setImmediate(resolve)); yielded = performance.now(); }
    }
    return { left, right };
  }

  /** Adds what only the project knows: how the level compares with the profile's targets. */
  private profileIssues(report: AnalysisReport, project: Project, kind: Asset['kind']): Issue[] {
    const issues: Issue[] = [];
    if (report.level.peakDb < -60) return issues;
    if (kind === 'sfx') {
      const target = project.profile.loudness.sfxPeakDb, gap = round(target - report.level.peakDb, 1);
      if (gap > 6) issues.push({ code: 'LEVEL_LOW', severity: 'warning', message: `The peak is ${report.level.peakDb} dBFS; the project aims for ${target} dBFS. Raise the master gain by about ${gap} dB, or run normalize_loudness.` });
    } else if (report.level.lufs !== null) {
      const target = project.profile.loudness.musicLufs, gap = round(target - report.level.lufs, 1);
      if (Math.abs(gap) > 3) issues.push({ code: gap > 0 ? 'LEVEL_LOW' : 'LEVEL_HIGH', severity: 'warning', message: `The loudness is ${report.level.lufs} LUFS; the project aims for ${target} LUFS. Change the master gain by about ${gap > 0 ? '+' : ''}${gap} dB, or run normalize_loudness.` });
    }
    return issues;
  }

  /** Renders a revision at the project's sample rate (or the given one) and analyses it. Results are cached per revision. */
  async render(assetId: string, revisionId?: string, sampleRate?: number): Promise<Rendered & { asset: Asset; revision: Revision }> {
    const { asset } = this.store.getAsset(assetId);
    const revision = this.store.getRevision(assetId, revisionId);
    const project = this.store.getProject(asset.projectId);
    const rate = sampleRate ?? project.profile.sampleRate;
    const samples = this.samplesFor(project.id);
    const key = `${revision.id}:${rate}:${project.profile.loudness.sfxPeakDb}:${project.profile.loudness.musicLufs}:${samples.signature}`;
    let rendered = this.cache.get(key);
    if (rendered) {
      // Re-insert so the entry counts as recently used.
      this.cache.delete(key); this.cache.set(key, rendered);
      return { ...rendered, asset, revision };
    }
    if (!revision.validation.valid) throw new AppError('INVALID_DOCUMENT', 'This revision is structurally invalid and cannot be rendered.');
    const { document } = revision;
    const renderer = createRenderer(document, rate, { samples: samples.data });
    const { left, right } = await this.drain(renderer);
    const capped = document.kind === 'sfx' && left.length >= Math.round(SFX_MAX_SECONDS * rate);
    const report = analyzeAudio(left, right, rate, { kind: document.kind, limiterReductionDb: renderer.limiterReductionDb, capped });
    report.sharpness = sharpness(bandMatrix(left, right, rate));
    let flagged: number[] = [];
    if (document.kind === 'music') {
      // One solo pass per audible track gives its own level, spectrum, sharpness and band energies; the audio is not kept.
      const stems: StemLevel[] = [];
      const matrices: { id: string; matrix: BandMatrix }[] = [];
      for (const track of document.tracks) {
        if (track.muted || !track.clips.length) continue;
        const stem = await this.drain(createSongRenderer(document, rate, { only: [track.id], samples: samples.data }));
        const matrix = bandMatrix(stem.left, stem.right, rate);
        matrices.push({ id: track.id, matrix });
        stems.push({ id: track.id, ...stemStats(stem.left, stem.right, rate), activeRmsDb: activeRmsDb(document, track.id, stem.left, stem.right, rate), sharpness: sharpness(matrix) });
      }
      const song = analyzeSong(document, { left, right, sampleRate: rate }, stems, {
        seam: document.loop ? await this.seamAudio(document, rate, samples.data) : undefined,
        audibility: matrices.length > 1 ? audibility(matrices).map(({ id, audibilityPct, maskedBy }) => ({ id, audibilityPct, maskedBy })) : undefined,
      });
      report.music = song.music;
      report.issues.push(...song.issues);
      flagged = song.flagged;
    }
    report.issues.push(...this.profileIssues(report, project, document.kind));
    report.issues.push(...missingSamples(document, samples.data));
    rendered = { left, right, sampleRate: rate, report, flagged };
    const bytes = left.length * 8;
    if (bytes <= CACHE_BYTES / 2) {
      this.cache.set(key, rendered); this.cacheBytes += bytes;
      for (const [oldKey, old] of this.cache) {
        if (this.cacheBytes <= CACHE_BYTES) break;
        this.cache.delete(oldKey); this.cacheBytes -= old.left.length * 8;
      }
    }
    return { ...rendered, asset, revision };
  }

  /** The render across the loop seam as looping playback plays it, with the frame where it jumps back. */
  private async seamAudio(document: MusicDocument, rate: number, samples: Map<string, SampleData>) {
    const loop = document.loop!;
    const barFrames = songBarSeconds(document) * rate;
    const framesPerTick = barFrames / ticksPerBar(document);
    const regionFrames = (loop.to - loop.from + 1) * barFrames;
    // Start a little before the seam so ringing notes and effects have settled.
    const before = Math.round(Math.min(regionFrames - 1, 2 * barFrames, 4 * rate));
    const after = Math.round(Math.min(regionFrames, 0.5 * rate));
    const renderer = createSongRenderer(document, rate, { loop: true, samples });
    renderer.seek(loop.to * ticksPerBar(document) - before / framesPerTick);
    const audio = await this.drain(renderer, before + after);
    return { ...audio, at: before };
  }

  /** A document that is not stored, rendered and measured without the song analysis: for level finding. */
  private async measure(document: AudioDocument, rate: number, samples: Map<string, SampleData>) {
    const renderer = createRenderer(document, rate, { samples });
    const { left, right } = await this.drain(renderer);
    return analyzeAudio(left, right, rate, { kind: document.kind, limiterReductionDb: renderer.limiterReductionDb });
  }

  private scoreImage(document: MusicDocument, report: AnalysisReport, title: string, bars: { from: number; to: number }, flagged: number[]) {
    const spelling = keySpelling(document.key.tonic, document.key.scale);
    const audible = document.tracks.filter(track => !track.muted);
    return plotScore({
      title, from: bars.from, to: bars.to, ticksPerBar: ticksPerBar(document), beatsPerBar: document.timeSignature[0],
      tracks: audible.filter(track => track.kind === 'synth' && hasPitch(track.patch)).map(track => ({ id: track.id, notes: flattenTrack(document, track) })),
      lanes: audible.flatMap(track => {
        // A noise texture has no pitch to place in the roll: it gets a lane like a drum, drawn with its note lengths.
        if (track.kind === 'synth') return hasPitch(track.patch) ? [] : [{ label: track.id, hits: flattenTrack(document, track), sustained: true }];
        const notes = flattenTrack(document, track);
        return track.kit.lanes.map(lane => ({ label: lane.id, hits: notes.filter(note => note.pitch === lane.midi) }));
      }),
      chords: report.music?.chords ?? [], energyDb: report.music?.energyDb ?? [],
      scale: scalePitchClasses(document.key.tonic, document.key.scale) ?? undefined, loop: document.loop,
      flagged: new Set(flagged),
      noteLabel: pitch => noteName(pitch, spelling),
    });
  }

  private overviewImage(document: MusicDocument, report: AnalysisReport, title: string, flagged: number[]) {
    const tracks = document.tracks.filter(track => !track.muted).map(track => {
      const notes = new Array<number>(document.bars).fill(0), sounding = new Array<boolean>(document.bars).fill(false);
      const barTicks = ticksPerBar(document);
      for (const note of flattenTrack(document, track)) {
        if (note.bar <= document.bars) notes[note.bar - 1]++;
        const last = Math.min(document.bars, Math.floor((note.start + Math.max(1, note.length) - 1) / barTicks) + 1);
        for (let bar = note.bar; bar <= last; bar++) sounding[bar - 1] = true;
      }
      return { id: track.id, notes, sounding, pitched: track.kind === 'synth' && hasPitch(track.patch) };
    });
    return plotOverview({
      title, bars: document.bars, tracks, sections: document.plan?.sections ?? [], chords: report.music?.chords ?? [],
      flagged: new Set(flagged), energyDb: report.music?.energyDb ?? [], loop: document.loop,
    });
  }

  /** Analysis, images and optional audio of one revision: everything an agent needs to judge a sound it cannot hear. */
  async inspect(assetId: string, options: InspectOptions = {}): Promise<Inspection> {
    const current = await this.render(assetId, options.revisionId);
    const { asset, revision, left, right, sampleRate, flagged } = current;
    const { document } = revision;
    const report: AnalysisReport = structuredClone(current.report);
    let ghost: { left: Float32Array; right: Float32Array } | undefined;
    let changedBars: Inspection['changedBars'];
    if (options.compareTo) {
      if (options.compareTo === revision.id) throw new AppError('INVALID_COMPARE', 'compareTo must name a different revision than the one inspected.');
      const previous = await this.render(assetId, options.compareTo);
      ghost = { left: previous.left, right: previous.right };
      const before = headline(previous.report), after = headline(report);
      report.delta = {};
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const a = before[key] ?? null, b = after[key] ?? null;
        if (a !== b && a !== null && b !== null) report.delta[key] = [a, b];
      }
      if (document.kind === 'music' && previous.revision.document.kind === 'music') {
        changedBars = diffMusic(previous.revision.document, document, fullScope()).content.map(entry => ({ trackId: entry.id, bars: entry.bars ?? '' }));
      }
    }
    const { level } = report;
    const levels = `PEAK ${level.peakDb} DB  RMS ${level.rmsDb} DB${level.lufs !== null ? `  ${level.lufs} LUFS` : ''}`;
    const feedback = this.store.listFeedback(assetId, 'open').filter(note => note.text);
    const inspection: Inspection = { asset, revision, report, images: [], feedback, ...(options.compareTo ? { compareTo: options.compareTo } : {}), ...(changedBars ? { changedBars } : {}) };
    if (document.kind === 'music') {
      if (options.bars && (options.bars.from > options.bars.to || options.bars.to > document.bars)) throw new AppError('INVALID_BARS', `bars must lie within 1-${document.bars} with from <= to.`);
      if (options.bars && options.bars.to - options.bars.from + 1 > SCORE_BARS) throw new AppError('INVALID_BARS', `One image shows at most ${SCORE_BARS} bars; inspect a longer song in sections.`);
      const from = options.bars?.from ?? 1;
      const bars = { from, to: options.bars?.to ?? Math.min(document.bars, from + SCORE_BARS - 1) };
      const title = `${asset.name}  BARS ${bars.from}-${bars.to} OF ${document.bars}  ${document.bpm} BPM  ${document.timeSignature.join('/')}  ${document.key.tonic} ${document.key.scale}  ${levels}`;
      const canvas = this.scoreImage(document, report, title, bars, flagged);
      inspection.images.push({ view: 'score', width: canvas.width, height: canvas.height, png: encodePng(canvas) });
      inspection.bars = bars;
      // A song longer than one score image also gets the whole song at a glance.
      if (document.bars > SCORE_BARS) {
        const overview = this.overviewImage(document, report, `${asset.name}  OVERVIEW  ${document.bars} BARS  ${levels}`, flagged);
        inspection.images.push({ view: 'overview', width: overview.width, height: overview.height, png: encodePng(overview) });
      }
    } else {
      const canvas = plotSound({ left, right, sampleRate, title: `${asset.name}  ${report.durationSec} S  ${levels}  ${sampleRate} HZ`, contourHz: report.sfx?.pitch.contourHz, ghost });
      inspection.images.push({ view: 'sound', width: canvas.width, height: canvas.height, png: encodePng(canvas) });
    }
    if (options.includeAudio) {
      const excerpt = this.excerpt(left, right, sampleRate, inspection.bars && document.kind === 'music' ? (inspection.bars.from - 1) * songBarSeconds(document) : 0, AUDIO_PREVIEW_SECONDS, AUDIO_PREVIEW_RATE);
      inspection.audio = { wav: Buffer.from(encodeWav(excerpt.mono, excerpt.mono, excerpt.sampleRate, { channels: 1 })), sampleRate: excerpt.sampleRate, seconds: excerpt.seconds };
    }
    return inspection;
  }

  /** A mono excerpt at a lower rate: small enough to hand to a model that listens. */
  private excerpt(left: Float32Array, right: Float32Array, sampleRate: number, fromSeconds: number, seconds: number, targetRate: number) {
    const step = Math.max(1, Math.round(sampleRate / targetRate));
    const offset = Math.round(fromSeconds * sampleRate);
    const frames = Math.max(0, Math.min(Math.floor((left.length - offset) / step), Math.floor(seconds * sampleRate / step)));
    const mono = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let j = 0; j < step; j++) sum += left[offset + i * step + j] + right[offset + i * step + j];
      mono[i] = sum / (2 * step);
    }
    return { mono, sampleRate: sampleRate / step, seconds: round(frames * step / sampleRate, 2) };
  }

  async thumbnail(assetId: string, revisionId?: string): Promise<Buffer> {
    const { left, right } = await this.render(assetId, revisionId);
    return encodePng(plotThumbnail(left, right));
  }

  // --- level actions ---------------------------------------------------------------------------------------------------
  // Each measures the render, works out the operations and commits them as one revision with the mix permission. The MCP
  // tools and the editor's buttons share them.

  /**
   * Brings an asset to its loudness target: songs to LUFS, sound effects to a peak in dBFS (default: the project's
   * target). No revision when the master gain is already right on the expected head.
   */
  async normalize(assetId: string, edit: EditEnvelope, options: { target?: number } = {}): Promise<LevelOutcome & { level: GainLevel }> {
    const { asset, revision } = this.store.getAsset(assetId);
    const level = await this.gainFor(asset.projectId, revision.document, options.target, (await this.render(assetId)).report);
    const operations: Operation[] = [{ op: 'set_master', gain: level.gain }];
    return { ...this.settle(assetId, edit, operations, `Normalized to ${level.target} ${level.unit}`, head => head.document.master.gain === level.gain), level };
  }

  /**
   * Sets the track volumes of a song by role (see ROLE_BALANCE; targets overrides single tracks against the reference),
   * then, unless normalize is false, brings the song to its loudness target. No revision when nothing changes on the
   * expected head.
   */
  async balance(assetId: string, edit: EditEnvelope, options: { targets?: Record<string, number>; reference?: string; normalize?: boolean; target?: number } = {}): Promise<LevelOutcome & { tracks: TrackLevel[]; reference: string }> {
    const balance = await this.balanceTracks(assetId, options.targets, options.reference);
    const operations = [...balance.operations];
    let level: GainLevel | undefined;
    if (options.normalize !== false) {
      const { asset, revision } = this.store.getAsset(assetId);
      const candidate = operations.length ? applyOperations(revision.document, operations, { allowMixChanges: true }).document : revision.document;
      level = await this.gainFor(asset.projectId, candidate, options.target);
      if (level.gain !== candidate.master.gain) operations.push({ op: 'set_master', gain: level.gain });
    }
    return { ...this.settle(assetId, edit, operations, 'Mix balanced', () => !operations.length), ...(level ? { level } : {}), tracks: balance.tracks, reference: balance.reference };
  }

  /**
   * Gives a song the mix of a style: sends, inserts and master effects by role, then, unless switched off, the balance
   * the preset asks for and the loudness target. A preset always makes a revision.
   */
  async applyMixPreset(assetId: string, edit: EditEnvelope, options: { preset: string; balance?: boolean; normalize?: boolean }): Promise<LevelOutcome & { applied: ApplyResult }> {
    const { asset, revision } = this.store.getAsset(assetId);
    if (revision.document.kind !== 'music') throw new AppError('WRONG_KIND', 'Mix presets are for songs.');
    const roles = this.roles(revision.document);
    let operations = mixPresetOperations(revision.document, options.preset, roles);
    let candidate = applyOperations(revision.document, operations, { allowMixChanges: true }).document as MusicDocument;
    if (options.balance !== false) {
      const { reference, targets } = mixPresetBalance(candidate, options.preset, roles);
      const balance = await this.balanceTracks(assetId, targets, reference, candidate);
      operations = [...operations, ...balance.operations];
      if (balance.operations.length) candidate = applyOperations(candidate, balance.operations, { allowMixChanges: true }).document as MusicDocument;
    }
    let level: GainLevel | undefined;
    if (options.normalize !== false) {
      level = await this.gainFor(asset.projectId, candidate);
      if (level.gain !== candidate.master.gain) operations.push({ op: 'set_master', gain: level.gain });
    }
    // The preset sets the master and the sends and inserts of every track it knows a role for, so the batch is never empty.
    const applied = this.commit(assetId, edit, operations, `Mix preset ${options.preset}`);
    return { applied, revisionId: applied.revision.id, ...(level ? { level } : {}) };
  }

  /**
   * Commits a level action's operations as one revision. When they change nothing on the expected head, no revision is
   * made. On a stale head an empty batch is a conflict; a non-empty one goes to the store, which replays an identical
   * retry or reports the conflict.
   */
  private settle(assetId: string, edit: EditEnvelope, operations: Operation[], label: string, unchanged: (head: Revision) => boolean): { applied: ApplyResult | null; revisionId: string } {
    const head = this.store.getAsset(assetId).revision;
    if (unchanged(head) && head.id === edit.expectedRevision) return { applied: null, revisionId: head.id };
    if (!operations.length) throw new AppError('REVISION_CONFLICT', 'The asset has changed in the meantime. Reload the current revision.', 409);
    const applied = this.commit(assetId, edit, operations, label);
    return { applied, revisionId: applied.revision.id };
  }

  private commit(assetId: string, edit: EditEnvelope, operations: Operation[], label: string): ApplyResult {
    return this.store.apply(assetId, {
      expectedRevision: edit.expectedRevision, requestId: edit.requestId, runId: edit.runId, actor: edit.actor, label, editScope: { allowMixChanges: true }, operations,
    });
  }

  /**
   * The master gain that brings a document, stored or not, to a loudness target (default: the project's). Measures,
   * corrects and measures again, since the limiter does not respond linearly; measured is its analysis when at hand.
   */
  private async gainFor(projectId: string, document: AudioDocument, target?: number, measured?: AnalysisReport): Promise<GainLevel> {
    const project = this.store.getProject(projectId);
    const music = document.kind === 'music';
    const goal = target ?? (music ? project.profile.loudness.musicLufs : project.profile.loudness.sfxPeakDb);
    const read = (report: AnalysisReport) => music ? report.level.lufs : report.level.peakDb;
    const samples = this.samplesFor(project.id).data;
    const rate = project.profile.sampleRate;
    const first = measured ?? await this.measure(document, rate, samples);
    const before = read(first);
    if (before === null || before < -70) throw new AppError('TOO_QUIET', 'The asset is silent or too short to measure; nothing to normalize.');
    let gain = document.master.gain, level = before, last = first;
    for (let attempt = 0; attempt < 4 && Math.abs(goal - level) > 0.15; attempt++) {
      gain = Math.min(12, Math.max(-24, gain + (goal - level)));
      const candidate = structuredClone(document);
      candidate.master.gain = Math.round(gain * 10) / 10;
      last = await this.measure(candidate, rate, samples);
      const value = read(last);
      if (value === null) break;
      level = value;
    }
    return { gain: Math.round(gain * 10) / 10, before: round(before, 1), after: round(level, 1), target: goal, unit: (music ? 'LUFS' : 'dBFS') as 'LUFS' | 'dBFS', limiterReductionDb: round(last.level.limiterReductionDb, 1) };
  }

  /** The roles of a song's audible tracks: from its plan, else guessed. */
  private roles(document: MusicDocument) {
    const timelines = new Map(document.tracks.filter(track => !track.muted).map(track => [track.id, flattenTrack(document, track)]));
    return trackRoles(document, timelines, track => track.kind === 'synth' && hasPitch(track.patch));
  }

  /** RMS of every audible track of a document on its own, stored or not. */
  private async stemLevels(projectId: string, source: MusicDocument): Promise<Map<string, number>> {
    const rate = this.store.getProject(projectId).profile.sampleRate;
    const samples = this.samplesFor(projectId).data;
    const levels = new Map<string, number>();
    // A clipped master squashes a loud stem and leaves a quiet one alone, so the levels would depend on the master gain:
    // measure such a song through a master that only passes the signal on.
    const document = source.master.clip > 0 ? { ...source, master: { ...source.master, clip: 0, limiter: false } } : source;
    for (const track of document.tracks) {
      if (track.muted || !track.clips.length) continue;
      const stem = await this.drain(createSongRenderer(document, rate, { only: [track.id], samples }));
      const level = activeRmsDb(document, track.id, stem.left, stem.right, rate);
      if (level > -90) levels.set(track.id, level);
    }
    return levels;
  }

  /**
   * Track volumes that balance a song by role: lead, bass and drums close together, accompaniment below (see
   * ROLE_BALANCE), measured on each track's own render of the head, or of candidate when given. targets overrides the
   * offset of a track against the reference.
   */
  private async balanceTracks(assetId: string, targets: Record<string, number> = {}, reference?: string, candidate?: MusicDocument): Promise<{ operations: Operation[]; tracks: TrackLevel[]; reference: string }> {
    const { asset, revision, report } = await this.render(assetId);
    const document = candidate ?? revision.document;
    if (document.kind !== 'music' || !report.music) throw new AppError('WRONG_KIND', 'balance_mix balances songs; for a sound effect use set_master or normalize_loudness.');
    const roles = this.roles(document);
    const levels = candidate || document.master.clip > 0
      ? await this.stemLevels(asset.projectId, document)
      : new Map(report.music.tracks.filter(track => track.notes > 0 && (track.activeRmsDb ?? track.rmsDb) > -90).map(track => [track.id, track.activeRmsDb ?? track.rmsDb]));
    const ref = reference ?? [...roles].find(([id, role]) => role === 'melody' && levels.has(id))?.[0] ?? [...levels].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (!ref || !levels.has(ref)) throw new AppError('NOTHING_TO_BALANCE', 'No audible track to balance against.');
    const base = levels.get(ref)! - (targets[ref] ?? ROLE_BALANCE[roles.get(ref) ?? 'melody']);
    const operations: Operation[] = [];
    const rows: TrackLevel[] = [];
    for (const track of document.tracks) {
      const level = levels.get(track.id);
      if (level === undefined) continue;
      const role = roles.get(track.id) ?? 'counter';
      const wanted = base + (targets[track.id] ?? ROLE_BALANCE[role]);
      const change = Math.round((wanted - level) * 10) / 10;
      const volume = Math.min(12, Math.max(-60, Math.round((track.volume + change) * 10) / 10));
      rows.push({ id: track.id, role, rmsDb: level, targetDb: round(wanted, 1), change: round(volume - track.volume, 1) });
      if (Math.abs(volume - track.volume) >= 0.3) operations.push({ op: 'update_track', trackId: track.id, volume });
    }
    return { operations, tracks: rows, reference: ref };
  }

  /** The song bar by bar as text, with the heard chords of the current analysis. */
  async score(assetId: string, range: { from?: number; to?: number } = {}, revisionId?: string) {
    const { revision, report } = await this.render(assetId, revisionId);
    if (revision.document.kind !== 'music') throw new AppError('WRONG_KIND', 'read_score reads songs; this asset is a sound effect.');
    try { return { revisionId: revision.id, ...readScore(revision.document, range, report.music?.chords ?? []) }; }
    catch (error) { if (error instanceof Error && error.message.startsWith('INVALID_BARS')) throw new AppError('INVALID_BARS', error.message.slice(14)); throw error; }
  }

  // --- export ----------------------------------------------------------------------------------------------------------

  /** Audio of a song for one export: the whole song, the loop region cut out, or the loop region with its tail wrapped. */
  private async songAudio(projectId: string, document: MusicDocument, sampleRate: number, loop: ExportOptions['loop'], only?: string[], region = document.loop ?? { from: 1, to: document.bars }) {
    const samples = this.samplesFor(projectId).data;
    const barFrames = songBarSeconds(document) * sampleRate;
    const start = Math.round((region.from - 1) * barFrames), end = Math.round(region.to * barFrames);
    if (loop === 'wrap') {
      // Play the region twice in looping mode and keep the second pass: it starts with the ring-out of the first.
      const looped = { ...document, loop: region };
      const renderer = createSongRenderer(looped, sampleRate, { loop: true, only, samples });
      renderer.seek((region.from - 1) * ticksPerBar(document));
      const twice = await this.drain(renderer, (end - start) * 2);
      return { left: twice.left.slice(end - start), right: twice.right.slice(end - start), loop: { start: 0, end: end - start } };
    }
    const whole = await this.drain(createSongRenderer(document, sampleRate, { only, samples }));
    if (loop === 'cut') return { left: whole.left.slice(start, end), right: whole.right.slice(start, end), loop: { start: 0, end: end - start } };
    return { left: whole.left, right: whole.right, loop: document.loop ? { start, end } : undefined };
  }
  /** The files of one export. File names carry no directory; callers decide where they go. */
  async buildExport(assetId: string, options: ExportOptions, base?: string): Promise<{ asset: Asset; revision: Revision; files: ExportFile[] }> {
    const { asset, revision } = this.store.getAsset(assetId);
    const { document } = revision;
    if (options.metadata && (document.kind !== 'music' || !['wav', 'ogg', 'stems'].includes(options.format))) {
      throw new AppError('WRONG_KIND', 'metadata describes the tempo, beats and loop points of a song export as wav, ogg or stems; adaptive exports carry their own manifest.');
    }
    const stem = base ?? (safeName(asset.name) || 'asset');
    type Audio = { left: Float32Array; right: Float32Array; loop?: { start: number; end: number } };
    const info = (audio: Audio, rate: number): ExportAudioInfo => ({
      seconds: round(audio.left.length / rate, 3), frames: audio.left.length, sampleRate: rate,
      ...(audio.loop ? { loop: { startSample: audio.loop.start, lengthSamples: audio.loop.end - audio.loop.start, startSeconds: round(audio.loop.start / rate, 3), endSeconds: round(audio.loop.end / rate, 3) } } : {}),
    });
    const wav = (name: string, audio: Audio, rate: number): ExportFile =>
      ({ name, mime: 'audio/wav', format: options.format, bytes: Buffer.from(encodeWav(audio.left, audio.right, rate, { bitDepth: options.bitDepth, channels: options.channels, loop: audio.loop })), audio: info(audio, rate) });
    // A WAV, or the same audio as Ogg Vorbis with its loop points as LOOPSTART and LOOPLENGTH comments.
    const audioFile = async (name: string, audio: Audio, rate: number, kind: 'wav' | 'ogg' = options.format === 'ogg' ? 'ogg' : 'wav'): Promise<ExportFile> => {
      if (kind === 'wav') return wav(`${name}.wav`, audio, rate);
      const comments: Record<string, string> = { TITLE: asset.name };
      if (audio.loop) { comments.LOOPSTART = String(audio.loop.start); comments.LOOPLENGTH = String(audio.loop.end - audio.loop.start); }
      return { name: `${name}.ogg`, mime: 'audio/ogg', format: options.format, bytes: Buffer.from(await encodeOgg(audio.left, audio.right, rate, { quality: options.quality, channels: options.channels, comments })), audio: info(audio, rate) };
    };
    if (options.format === 'json') {
      return { asset, revision, files: [{ name: `${stem}.sonator.json`, mime: 'application/json', format: 'json', bytes: Buffer.from(JSON.stringify(this.store.exportAsset(assetId), null, 2)) }] };
    }
    if (!revision.validation.valid) throw new AppError('INVALID_DOCUMENT', 'This revision is structurally invalid and cannot be exported.');
    const rate = options.sampleRate ?? this.store.getProject(asset.projectId).profile.sampleRate;
    if (document.kind === 'sfx') {
      if (options.format !== 'wav' && options.format !== 'ogg') throw new AppError('WRONG_KIND', `${options.format} exports exist for music only; a sound effect exports as wav, ogg or json.`);
      if (options.loop && options.loop !== 'off') throw new AppError('WRONG_KIND', 'loop applies to music only.');
      const audio = options.sampleRate ? await this.drain(createRenderer(document, rate, { samples: this.samplesFor(asset.projectId).data })) : await this.render(assetId);
      return { asset, revision, files: [await audioFile(stem, { left: audio.left, right: audio.right }, rate)] };
    }
    if (options.format === 'midi') return { asset, revision, files: [{ name: `${stem}.mid`, mime: 'audio/midi', format: 'midi', bytes: Buffer.from(encodeMidi(document)) }] };
    if (options.format === 'adaptive') return { asset, revision, files: await this.adaptiveFiles(asset, document, rate, stem, options) };
    const files: ExportFile[] = [];
    let main: Audio;
    if (options.format === 'stems') {
      const tracks = document.tracks.filter(track => !track.muted && track.clips.length && (!options.track || track.id === options.track));
      if (options.track && !tracks.length) throw new AppError('UNKNOWN_TRACK', `There is no audible track ${options.track} to export.`);
      if (!tracks.length) throw new AppError('EMPTY_ASSET', 'The song has no audible track with clips.');
      main = { left: new Float32Array(0), right: new Float32Array(0) };
      for (const track of tracks) {
        const audio = await this.songAudio(asset.projectId, document, rate, options.loop, [track.id]);
        main = audio;
        files.push(wav(`${stem}.${safeName(track.id, 40)}.wav`, audio, rate));
      }
    } else {
      main = await this.songAudio(asset.projectId, document, rate, options.loop);
      files.push(await audioFile(stem, main, rate));
    }
    // A cut or wrapped loop holds only the loop region, so its bars and section times count from the region's start.
    const covered = options.loop === 'cut' || options.loop === 'wrap' ? (document.loop ?? { from: 1, to: document.bars }) : { from: 1, to: document.bars };
    if (options.metadata) files.push(this.metadataFile(asset, revision, document, stem, rate, main, covered));
    return { asset, revision, files };
  }

  /**
   * name.meta.json: tempo, beats, loop points in samples and seconds, sections, and what engines want at import. covered:
   * the song bars the file holds; seconds count from the file's start, section bars stay song bars.
   */
  private metadataFile(asset: Asset, revision: Revision, document: MusicDocument, stem: string, rate: number, audio: { left: Float32Array; loop?: { start: number; end: number } }, covered: { from: number; to: number }): ExportFile {
    const beatsPerBar = document.timeSignature[0];
    const beatBpm = beatTempo(document);
    const barSeconds = songBarSeconds(document);
    const frames = audio.left.length;
    const beatCount = Math.round(frames / rate / (barSeconds / beatsPerBar));
    const loop = audio.loop ? { startSample: audio.loop.start, lengthSamples: audio.loop.end - audio.loop.start, startSeconds: round(audio.loop.start / rate, 6), endSeconds: round(audio.loop.end / rate, 6) } : null;
    const meta = {
      kind: 'sonator-audio-meta', version: 1, asset: { id: asset.id, name: asset.name, revisionId: revision.id },
      sampleRate: rate, frames, seconds: round(frames / rate, 6), bpm: document.bpm, beatBpm, timeSignature: document.timeSignature, beatsPerBar,
      bars: covered.to - covered.from + 1, songBars: { from: covered.from, to: covered.to, total: document.bars }, beatCount,
      key: `${document.key.tonic} ${document.key.scale}`, loop,
      sections: (document.plan?.sections ?? []).filter(section => section.to >= covered.from && section.from <= covered.to).map(section => {
        const from = Math.max(section.from, covered.from), to = Math.min(section.to, covered.to);
        return { ...section, from, to, startSeconds: round((from - covered.from) * barSeconds, 6), endSeconds: round((to - covered.from + 1) * barSeconds, 6) };
      }),
      engines: {
        godot: { loop: !!loop, loop_offset: loop ? loop.startSeconds : 0, bpm: beatBpm, beat_count: beatCount, bar_beats: beatsPerBar },
        gamemaker: loop ? { audio_sound_loop_start: loop.startSeconds, audio_sound_loop_end: loop.endSeconds } : null,
        rpgmaker: loop ? { LOOPSTART: loop.startSample, LOOPLENGTH: loop.lengthSamples } : null,
      },
    };
    return { name: `${stem}.meta.json`, mime: 'application/json', format: 'metadata', bytes: Buffer.from(JSON.stringify(meta, null, 2)) };
  }

  /**
   * Parts for adaptive music: the loop, every planned section as a seamless loop of its own, stingers and transitions as
   * one-shots, one layer per intensity level (tracks tagged with intensity), a manifest and a Godot set-up script.
   */
  private async adaptiveFiles(asset: Asset, document: MusicDocument, rate: number, stem: string, options: ExportOptions): Promise<ExportFile[]> {
    const kind = options.audio ?? 'ogg';
    const files: ExportFile[] = [];
    const entries: AdaptiveEntry[] = [];
    const beatsPerBar = document.timeSignature[0];
    const region = document.loop ?? { from: 1, to: document.bars };
    const encode = async (name: string, audio: { left: Float32Array; right: Float32Array; loop?: { start: number; end: number } }) => {
      const comments: Record<string, string> = { TITLE: `${asset.name} ${name}` };
      if (audio.loop) { comments.LOOPSTART = String(audio.loop.start); comments.LOOPLENGTH = String(audio.loop.end - audio.loop.start); }
      return kind === 'ogg'
        ? { name: `${stem}.${name}.ogg`, mime: 'audio/ogg', format: 'adaptive', bytes: Buffer.from(await encodeOgg(audio.left, audio.right, rate, { quality: options.quality, channels: options.channels, comments })) }
        : { name: `${stem}.${name}.wav`, mime: 'audio/wav', format: 'adaptive', bytes: Buffer.from(encodeWav(audio.left, audio.right, rate, { bitDepth: options.bitDepth, channels: options.channels, loop: audio.loop })) };
    };
    const add = async (name: string, role: AdaptiveEntry['role'], range: { from: number; to: number }, audio: { left: Float32Array; right: Float32Array; loop?: { start: number; end: number } }, extra: Partial<AdaptiveEntry> = {}) => {
      const file = await encode(name, audio);
      files.push(file);
      const bars = range.to - range.from + 1;
      entries.push({ file: file.name, role, name, fromBar: range.from, toBar: range.to, bars, beats: bars * beatsPerBar, lengthSamples: audio.left.length, loop: role === 'loop' || role === 'section' || role === 'layer', ...extra });
    };
    await add('loop', 'loop', region, await this.songAudio(asset.projectId, document, rate, 'wrap', undefined, region));
    for (const section of document.plan?.sections ?? []) {
      const range = { from: section.from, to: section.to };
      const name = safeName(section.name.toLowerCase(), 40) || 'section';
      if (section.kind === 'stinger' || section.kind === 'transition') {
        // A one-shot keeps its ring-out: cut from a render of just the clips that play in those bars.
        const shot: MusicDocument = {
          ...document, bars: section.to, loop: null,
          tracks: document.tracks.map(track => ({ ...track, clips: track.clips.filter(clip => clip.bar <= section.to && clip.bar + (track.patterns.find(pattern => pattern.id === clip.patternId)?.bars ?? 1) > section.from) })) as MusicDocument['tracks'],
        };
        const whole = await this.drain(createSongRenderer(shot, rate, { samples: this.samplesFor(asset.projectId).data }));
        const start = Math.round((section.from - 1) * songBarSeconds(document) * rate);
        await add(`${section.kind}-${name}`, section.kind, range, { left: whole.left.slice(start), right: whole.right.slice(start) });
      } else await add(`section-${name}`, 'section', range, await this.songAudio(asset.projectId, document, rate, 'wrap', undefined, range));
    }
    const levels = [...new Set(document.tracks.filter(track => !track.muted && track.clips.length).map(track => track.intensity ?? 1))].sort((a, b) => a - b);
    if (levels.length > 1) {
      for (const level of levels) {
        const tracks = document.tracks.filter(track => !track.muted && track.clips.length && (track.intensity ?? 1) === level).map(track => track.id);
        await add(`layer-${level}`, 'layer', region, await this.songAudio(asset.projectId, document, rate, 'wrap', tracks, region), { intensity: level, tracks });
      }
    }
    const manifest: AdaptiveManifest = {
      kind: 'sonator-adaptive', version: 1, name: stem, sampleRate: rate, bpm: document.bpm, beatBpm: beatTempo(document), timeSignature: document.timeSignature, beatsPerBar,
      loop: { fromBar: region.from, toBar: region.to }, files: entries,
      notes: [
        'Sections and layers are seamless loops of whole bars; stingers and transitions are one-shots with their ring-out.',
        'Layers play together in sync: start with layer 1 and fade the higher layers in as the intensity rises.',
        levels.length > 1 ? `Intensity layers: ${levels.join(', ')} (tag tracks with update_track intensity).` : 'No intensity layers: tag tracks with update_track intensity 1-4 to get them.',
      ],
    };
    const manifestName = `${stem}.adaptive.json`;
    files.push({ name: manifestName, mime: 'application/json', format: 'adaptive', bytes: Buffer.from(JSON.stringify(manifest, null, 2)) });
    files.push({ name: `${stem}.godot.gd`, mime: 'text/plain', format: 'adaptive', bytes: Buffer.from(godotScript(manifestName, stem)) });
    return files;
  }

  /**
   * Several sound effects in one file with silence between them, plus a Howler.js sprite map (offset and length in
   * milliseconds) and the variation an engine should add per play.
   */
  async buildSprite(assetIds: string[], options: { name: string; gapSeconds?: number; format?: 'wav' | 'ogg'; quality?: number; pitchCents?: number; volumeDb?: number }): Promise<ExportFile[]> {
    if (!assetIds.length) throw new AppError('INVALID_INPUT', 'Give at least one sound effect.');
    const renders = [];
    let rate = 0;
    for (const id of assetIds) {
      const rendered = await this.render(id);
      if (rendered.revision.document.kind !== 'sfx') throw new AppError('WRONG_KIND', `${rendered.asset.name} is a song; sprites hold sound effects.`);
      if (rate && rendered.sampleRate !== rate) throw new AppError('SAMPLE_RATE', 'All sounds of a sprite need the same project sample rate.');
      rate = rendered.sampleRate;
      renders.push(rendered);
    }
    const gap = Math.round((options.gapSeconds ?? 0.1) * rate);
    const total = renders.reduce((sum, item) => sum + item.left.length + gap, 0);
    const left = new Float32Array(total), right = new Float32Array(total);
    const sprite: Record<string, [number, number]> = {};
    let offset = 0;
    const used = new Set<string>();
    for (const item of renders) {
      left.set(item.left, offset); right.set(item.right, offset);
      let key = safeName(item.asset.name.toLowerCase(), 40) || 'sound', n = 2;
      while (used.has(key)) key = `${safeName(item.asset.name.toLowerCase(), 40)}_${n++}`;
      used.add(key);
      sprite[key] = [round(offset / rate * 1000, 3), round(item.left.length / rate * 1000, 3)];
      offset += item.left.length + gap;
    }
    const stem = safeName(options.name) || 'sprite';
    const format = options.format ?? 'ogg';
    const audio: ExportFile = format === 'ogg'
      ? { name: `${stem}.ogg`, mime: 'audio/ogg', format: 'sprite', bytes: Buffer.from(await encodeOgg(left, right, rate, { quality: options.quality, comments: { TITLE: options.name } })) }
      : { name: `${stem}.wav`, mime: 'audio/wav', format: 'sprite', bytes: Buffer.from(encodeWav(left, right, rate)) };
    const map = {
      src: [audio.name], sprite,
      sonator: { assets: renders.map(item => ({ id: item.asset.id, name: item.asset.name, revisionId: item.revision.id })), randomize: { pitchCents: options.pitchCents ?? 0, volumeDb: options.volumeDb ?? 0 } },
    };
    return [audio, { name: `${stem}.sprite.json`, mime: 'application/json', format: 'sprite', bytes: Buffer.from(JSON.stringify(map, null, 2)) }];
  }

  // --- listening help ----------------------------------------------------------------------------------------------------

  /** Sends an excerpt of the render to the configured listener model and returns its answer, labelled as an opinion. */
  async listen(assetId: string, question: string, options: { bars?: { from: number; to: number }; fetch?: typeof fetch } = {}) {
    const config = listenerConfig();
    if (!config) throw new AppError('LISTENER_DISABLED', 'No listener is configured. Start Sonator with SONATOR_LISTENER=gemini (and GEMINI_API_KEY) or SONATOR_LISTENER=openai with SONATOR_LISTENER_URL and SONATOR_LISTENER_MODEL. This sends audio to that service.');
    const { asset, revision, left, right, sampleRate } = await this.render(assetId);
    const document = revision.document;
    const barSeconds = document.kind === 'music' ? songBarSeconds(document) : 0;
    const from = options.bars && document.kind === 'music' ? (options.bars.from - 1) * barSeconds : 0;
    const seconds = options.bars && document.kind === 'music' ? Math.min(LISTEN_SECONDS, (options.bars.to - options.bars.from + 1) * barSeconds) : LISTEN_SECONDS;
    const excerpt = this.excerpt(left, right, sampleRate, from, seconds, 22050);
    const wavBytes = encodeWav(excerpt.mono, excerpt.mono, excerpt.sampleRate, { channels: 1 });
    const context = document.kind === 'music'
      ? `A game music loop "${asset.name}": ${document.bpm} bpm, ${document.key.tonic} ${document.key.scale}, ${document.bars} bars; this excerpt starts at bar ${options.bars?.from ?? 1}. Tracks: ${document.tracks.map(track => track.name).join(', ')}.${document.plan?.notes ? ` Intent: ${document.plan.notes}` : ''}`
      : `A game sound effect "${asset.name}" (${asset.tags.join(', ') || 'no tags'}), ${excerpt.seconds} s.`;
    try {
      const answer = await askListener(config, wavBytes, question, { context, fetch: options.fetch });
      return { assetId, revisionId: revision.id, ...answer, excerpt: { fromSeconds: round(from, 2), seconds: excerpt.seconds }, note: 'This is an audio model\'s opinion, not a person listening. Weigh it against the measurements and ask the user to listen.' };
    } catch (error) {
      if (error instanceof Error && /^LISTENER_[A-Z]+:/.test(error.message)) { const colon = error.message.indexOf(':'); throw new AppError(error.message.slice(0, colon), error.message.slice(colon + 1).trim(), 502); }
      throw error;
    }
  }

  /**
   * Renders candidate sound effects (generator seeds of one or all categories, or mutations of an asset) and ranks them
   * by how well CLAP thinks they match a text. Loads the model on first use.
   */
  async sfxSearch(projectId: string, input: { prompt: string; category?: SfxCategory; baseAssetId?: string; count?: number; keep?: number; amount?: number }) {
    const { loadClap, rankByText } = await import('./clap.js');
    const project = this.store.getProject(projectId);
    const rate = project.profile.sampleRate;
    const count = Math.min(48, Math.max(2, input.count ?? 16));
    const keep = Math.min(8, Math.max(1, input.keep ?? 3));
    const embedder = await loadClap(this.dataDir ? { cacheDir: `${this.dataDir}/models` } : {}).catch(error => { throw new AppError('CLAP_UNAVAILABLE', error instanceof Error ? error.message.replace(/^CLAP_UNAVAILABLE:\s*/, '') : String(error), 503); });
    const samples = this.samplesFor(projectId).data;
    type Candidate = { id: string; document: SfxDocument; recipe: Record<string, unknown> };
    const candidates: Candidate[] = [];
    if (input.baseAssetId) {
      const { asset, revision } = this.store.getAsset(input.baseAssetId);
      if (asset.projectId !== projectId || revision.document.kind !== 'sfx') throw new AppError('WRONG_KIND', 'baseAssetId must be a sound effect of this project.');
      for (let seed = 1; seed <= count; seed++) {
        const amount = input.amount ?? 0.2;
        candidates.push({ id: `mutate-${seed}`, document: mutatePatchDocument(revision.document, amount, seed), recipe: { baseAssetId: asset.id, op: { op: 'sfx_mutate', amount, seed } } });
      }
    } else {
      const categories = input.category ? [input.category] : SFX_CATEGORIES.map(entry => entry.id).filter(id => id !== 'random');
      const perCategory = Math.max(1, Math.round(count / categories.length));
      const prompt = createHash('sha1').update(input.prompt).digest().readUInt32LE(0);
      for (const category of categories) for (let i = 0; i < perCategory; i++) {
        const seed = (prompt + i * 7919) % 100000 + 1;
        candidates.push({ id: `${category}-${seed}`, document: createDocument({ kind: 'sfx', category, seed }) as SfxDocument, recipe: { create_asset: { kind: 'sfx', category, seed } } });
      }
    }
    const rendered: { candidate: Candidate; left: Float32Array; right: Float32Array; mono: Float32Array }[] = [];
    for (const candidate of candidates) {
      const renderer = createRenderer(candidate.document, rate, { samples });
      const { left, right } = await this.drain(renderer);
      const mono = new Float32Array(left.length);
      for (let i = 0; i < left.length; i++) mono[i] = (left[i] + right[i]) * 0.5;
      rendered.push({ candidate, left, right, mono });
    }
    const ranking = await rankByText(embedder, input.prompt, rendered.map(item => ({ id: item.candidate.id, mono: item.mono, sampleRate: rate })));
    const best = ranking.slice(0, keep).map((entry, index) => {
      const item = rendered.find(candidate => candidate.candidate.id === entry.id)!;
      const report = analyzeAudio(item.left, item.right, rate, { kind: 'sfx' });
      const image = plotSound({ left: item.left, right: item.right, sampleRate: rate, title: `#${index + 1} ${entry.id}  CLAP ${entry.score}  ${report.durationSec} S` });
      return { rank: index + 1, id: entry.id, score: entry.score, recipe: item.candidate.recipe, durationSec: report.durationSec, peakDb: report.level.peakDb, centroidHz: report.spectrum.centroidHz, png: encodePng(image) };
    });
    return { prompt: input.prompt, candidates: candidates.length, best, spread: { best: ranking[0]?.score ?? null, worst: ranking.at(-1)?.score ?? null } };
  }
}
