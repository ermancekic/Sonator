// Node-only. Renders revisions to audio, analyses them, draws inspection images and builds export files.
// REST routes and MCP tools both go through here, so a download and an agent export are the same bytes.
import { analyzeAudio, stemStats } from './dsp/analyze.js';
import { round } from './dsp/math.js';
import { createRenderer, createSongRenderer, SFX_MAX_SECONDS, songBarSeconds } from './dsp/render.js';
import { fullScope } from './engine.js';
import { encodePng } from './images.js';
import { encodeMidi } from './midi.js';
import { diffMusic, flattenTrack, ticksPerBar } from './music.js';
import { hasPitch } from './patch.js';
import { plotScore, plotSound, plotThumbnail } from './plots.js';
import { analyzeSong, type StemLevel } from './song-analysis.js';
import { AppError, type Store } from './store.js';
import { noteName, scalePitchClasses, usesFlats } from './theory.js';
import { encodeWav } from './wav.js';
import { encodeOgg } from './encode.js';
import type { AnalysisReport, Asset, Issue, MusicDocument, Project, Renderer, Revision } from './types.js';

export interface Rendered { left: Float32Array; right: Float32Array; sampleRate: number; report: AnalysisReport }
export interface ExportFile { name: string; mime: string; bytes: Buffer; format: string }
export const EXPORT_FORMATS = ['wav', 'ogg', 'json', 'midi', 'stems'] as const;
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
}

const CACHE_BYTES = 200 * 1024 * 1024;
const SLICE_FRAMES = 8192;
const AUDIO_PREVIEW_SECONDS = 15;
const AUDIO_PREVIEW_RATE = 22050;
export const SCORE_BARS = 16;
export const safeName = (text: string, length = 80) => text.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, length);

/** The numbers an agent compares between two revisions. */
function headline(report: AnalysisReport): Record<string, number | null> {
  return {
    durationSec: report.durationSec, peakDb: report.level.peakDb, rmsDb: report.level.rmsDb, lufs: report.level.lufs,
    limiterReductionDb: report.level.limiterReductionDb, centroidHz: report.spectrum.centroidHz,
    ...Object.fromEntries(report.spectrum.bandsDb.map((value, index) => [`band.${['sub', 'bass', 'lowMid', 'mid', 'highMid', 'high'][index]}Db`, value])),
    ...(report.sfx ? { attackMs: report.sfx.attackMs, decayMs: report.sfx.decayMs, noisiness: report.sfx.noisiness, pitchStartHz: report.sfx.pitch.startHz, pitchEndHz: report.sfx.pitch.endHz } : {}),
    ...(report.music ? {
      inKeyPct: report.music.inKeyPct, clashes: report.music.clashes.length,
      ...Object.fromEntries(report.music.tracks.flatMap(track => [[`track.${track.id}.rmsDb`, track.rmsDb], [`track.${track.id}.notes`, track.notes]])),
    } : {}),
  };
}

export class Studio {
  private readonly cache = new Map<string, Rendered>();
  private cacheBytes = 0;

  constructor(private readonly store: Store) {}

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
      if (gap > 6) issues.push({ code: 'LEVEL_LOW', severity: 'warning', message: `The peak is ${report.level.peakDb} dBFS; the project aims for ${target} dBFS. Raise the master gain by about ${gap} dB.` });
    } else if (report.level.lufs !== null) {
      const target = project.profile.loudness.musicLufs, gap = round(target - report.level.lufs, 1);
      if (Math.abs(gap) > 3) issues.push({ code: gap > 0 ? 'LEVEL_LOW' : 'LEVEL_HIGH', severity: 'warning', message: `The loudness is ${report.level.lufs} LUFS; the project aims for ${target} LUFS. Change the master gain by about ${gap > 0 ? '+' : ''}${gap} dB.` });
    }
    return issues;
  }

  /** Renders a revision at the project's sample rate (or the given one) and analyses it. Results are cached per revision. */
  async render(assetId: string, revisionId?: string, sampleRate?: number): Promise<Rendered & { asset: Asset; revision: Revision }> {
    const { asset } = this.store.getAsset(assetId);
    const revision = this.store.getRevision(assetId, revisionId);
    const project = this.store.getProject(asset.projectId);
    const rate = sampleRate ?? project.profile.sampleRate;
    const key = `${revision.id}:${rate}:${project.profile.loudness.sfxPeakDb}:${project.profile.loudness.musicLufs}`;
    let rendered = this.cache.get(key);
    if (rendered) {
      // Re-insert so the entry counts as recently used.
      this.cache.delete(key); this.cache.set(key, rendered);
      return { ...rendered, asset, revision };
    }
    if (!revision.validation.valid) throw new AppError('INVALID_DOCUMENT', 'This revision is structurally invalid and cannot be rendered.');
    const { document } = revision;
    const renderer = createRenderer(document, rate);
    const { left, right } = await this.drain(renderer);
    const capped = document.kind === 'sfx' && left.length >= Math.round(SFX_MAX_SECONDS * rate);
    const report = analyzeAudio(left, right, rate, { kind: document.kind, limiterReductionDb: renderer.limiterReductionDb, capped });
    if (document.kind === 'music') {
      // One solo pass per audible track gives its own level and spectrum; the audio itself is not kept.
      const stems: StemLevel[] = [];
      for (const track of document.tracks) {
        if (track.muted || !track.clips.length) continue;
        const stem = await this.drain(createSongRenderer(document, rate, { only: [track.id] }));
        stems.push({ id: track.id, ...stemStats(stem.left, stem.right, rate) });
      }
      const song = analyzeSong(document, { left, right, sampleRate: rate }, stems);
      report.music = song.music;
      report.issues.push(...song.issues);
    }
    report.issues.push(...this.profileIssues(report, project, document.kind));
    rendered = { left, right, sampleRate: rate, report };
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

  private scoreImage(document: MusicDocument, report: AnalysisReport, title: string, bars: { from: number; to: number }) {
    const flats = usesFlats(document.key.tonic, document.key.scale);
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
      noteLabel: pitch => noteName(pitch, flats),
    });
  }

  /** Analysis, images and optional audio of one revision: everything an agent needs to judge a sound it cannot hear. */
  async inspect(assetId: string, options: InspectOptions = {}): Promise<Inspection> {
    const current = await this.render(assetId, options.revisionId);
    const { asset, revision, left, right, sampleRate } = current;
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
    const inspection: Inspection = { asset, revision, report, images: [], ...(options.compareTo ? { compareTo: options.compareTo } : {}), ...(changedBars ? { changedBars } : {}) };
    if (document.kind === 'music') {
      if (options.bars && (options.bars.from > options.bars.to || options.bars.to > document.bars)) throw new AppError('INVALID_BARS', `bars must lie within 1-${document.bars} with from <= to.`);
      if (options.bars && options.bars.to - options.bars.from + 1 > SCORE_BARS) throw new AppError('INVALID_BARS', `One image shows at most ${SCORE_BARS} bars; inspect a longer song in sections.`);
      const from = options.bars?.from ?? 1;
      const bars = { from, to: options.bars?.to ?? Math.min(document.bars, from + SCORE_BARS - 1) };
      const title = `${asset.name}  BARS ${bars.from}-${bars.to} OF ${document.bars}  ${document.bpm} BPM  ${document.timeSignature.join('/')}  ${document.key.tonic} ${document.key.scale}  ${levels}`;
      const canvas = this.scoreImage(document, report, title, bars);
      inspection.images.push({ view: 'score', width: canvas.width, height: canvas.height, png: encodePng(canvas) });
      inspection.bars = bars;
    } else {
      const canvas = plotSound({ left, right, sampleRate, title: `${asset.name}  ${report.durationSec} S  ${levels}  ${sampleRate} HZ`, contourHz: report.sfx?.pitch.contourHz, ghost });
      inspection.images.push({ view: 'sound', width: canvas.width, height: canvas.height, png: encodePng(canvas) });
    }
    if (options.includeAudio) {
      // Small on purpose: mono, half rate, capped length. It is a courtesy for clients whose model can listen.
      const step = Math.max(1, Math.round(sampleRate / AUDIO_PREVIEW_RATE));
      const offset = inspection.bars ? Math.round((inspection.bars.from - 1) * songBarSeconds(document as MusicDocument) * sampleRate) : 0;
      const frames = Math.max(0, Math.min(Math.floor((left.length - offset) / step), Math.floor(AUDIO_PREVIEW_SECONDS * sampleRate / step)));
      const mono = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let j = 0; j < step; j++) sum += left[offset + i * step + j] + right[offset + i * step + j];
        mono[i] = sum / (2 * step);
      }
      inspection.audio = { wav: Buffer.from(encodeWav(mono, mono, sampleRate / step, { channels: 1 })), sampleRate: sampleRate / step, seconds: round(frames * step / sampleRate, 2) };
    }
    return inspection;
  }

  async thumbnail(assetId: string, revisionId?: string): Promise<Buffer> {
    const { left, right } = await this.render(assetId, revisionId);
    return encodePng(plotThumbnail(left, right));
  }

  /** Audio of a song for one export: the whole song, the loop region cut out, or the loop region with its tail wrapped. */
  private async songAudio(document: MusicDocument, sampleRate: number, loop: ExportOptions['loop'], only?: string[]) {
    const barFrames = songBarSeconds(document) * sampleRate;
    const region = document.loop ?? { from: 1, to: document.bars };
    const start = Math.round((region.from - 1) * barFrames), end = Math.round(region.to * barFrames);
    if (loop === 'wrap') {
      // Play the loop twice in looping mode and keep the second pass: it starts with the ring-out of the first.
      const renderer = createSongRenderer(document, sampleRate, { loop: true, only });
      renderer.seek((region.from - 1) * ticksPerBar(document));
      const twice = await this.drain(renderer, (end - start) * 2);
      return { left: twice.left.slice(end - start), right: twice.right.slice(end - start), loop: { start: 0, end: end - start } };
    }
    const whole = await this.drain(createSongRenderer(document, sampleRate, { only }));
    if (loop === 'cut') return { left: whole.left.slice(start, end), right: whole.right.slice(start, end), loop: { start: 0, end: end - start } };
    return { left: whole.left, right: whole.right, loop: document.loop ? { start, end } : undefined };
  }

  /** The files of one export. File names carry no directory; callers decide where they go. */
  async buildExport(assetId: string, options: ExportOptions, base?: string): Promise<{ asset: Asset; revision: Revision; files: ExportFile[] }> {
    const { asset, revision } = this.store.getAsset(assetId);
    const { document } = revision;
    const stem = base ?? (safeName(asset.name) || 'asset');
    type Audio = { left: Float32Array; right: Float32Array; loop?: { start: number; end: number } };
    const wav = (name: string, audio: Audio, rate: number): ExportFile =>
      ({ name, mime: 'audio/wav', format: options.format, bytes: Buffer.from(encodeWav(audio.left, audio.right, rate, { bitDepth: options.bitDepth, channels: options.channels, loop: audio.loop })) });
    // A WAV or, for ogg, the same audio as Ogg Vorbis; loop points exist only in WAV.
    const audioFile = async (name: string, audio: Audio, rate: number): Promise<ExportFile> => options.format === 'ogg'
      ? { name: `${name}.ogg`, mime: 'audio/ogg', format: 'ogg', bytes: Buffer.from(await encodeOgg(audio.left, audio.right, rate, { quality: options.quality, channels: options.channels })) }
      : wav(`${name}.wav`, audio, rate);
    if (options.format === 'json') {
      return { asset, revision, files: [{ name: `${stem}.sonator.json`, mime: 'application/json', format: 'json', bytes: Buffer.from(JSON.stringify(this.store.exportAsset(assetId), null, 2)) }] };
    }
    if (!revision.validation.valid) throw new AppError('INVALID_DOCUMENT', 'This revision is structurally invalid and cannot be exported.');
    const rate = options.sampleRate ?? this.store.getProject(asset.projectId).profile.sampleRate;
    if (document.kind === 'sfx') {
      if (options.format !== 'wav' && options.format !== 'ogg') throw new AppError('WRONG_KIND', `${options.format} exports exist for music only; a sound effect exports as wav, ogg or json.`);
      if (options.loop && options.loop !== 'off') throw new AppError('WRONG_KIND', 'loop applies to music only.');
      const audio = options.sampleRate ? await this.drain(createRenderer(document, rate)) : await this.render(assetId);
      return { asset, revision, files: [await audioFile(stem, { left: audio.left, right: audio.right }, rate)] };
    }
    if (options.format === 'midi') return { asset, revision, files: [{ name: `${stem}.mid`, mime: 'audio/midi', format: 'midi', bytes: Buffer.from(encodeMidi(document)) }] };
    if (options.format === 'stems') {
      const tracks = document.tracks.filter(track => !track.muted && track.clips.length && (!options.track || track.id === options.track));
      if (options.track && !tracks.length) throw new AppError('UNKNOWN_TRACK', `There is no audible track ${options.track} to export.`);
      if (!tracks.length) throw new AppError('EMPTY_ASSET', 'The song has no audible track with clips.');
      const files: ExportFile[] = [];
      for (const track of tracks) files.push(wav(`${stem}.${safeName(track.id, 40)}.wav`, await this.songAudio(document, rate, options.loop, [track.id]), rate));
      return { asset, revision, files };
    }
    return { asset, revision, files: [await audioFile(stem, await this.songAudio(document, rate, options.loop), rate)] };
  }
}
