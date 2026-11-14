// Renders audio off the main thread with the same engine the server exports with. One-shot sounds come back as a
// whole; songs are streamed in chunks to the playback worklet, which asks for more whenever its queue runs low.
// The project's samples arrive once per change and are used by every render after them.
import { analyzeAudio } from '../src/dsp/analyze';
import { createRenderer, createSongRenderer, SFX_MAX_SECONDS, type SongRendererHandle } from '../src/dsp/render';
import { plotSound } from '../src/plots';
import type { AnalysisReport, AudioDocument, MusicDocument, SampleData, SfxDocument } from '../src/types';
import { ticksPerBar } from './playback-helpers';

export type WorkerRequest =
  | { type: 'samples'; samples: Map<string, SampleData> }
  | { type: 'render'; id: number; document: AudioDocument; sampleRate: number }
  | { type: 'inspect'; id: number; document: SfxDocument; sampleRate: number; title: string }
  | { type: 'attach'; port: MessagePort }
  | { type: 'play'; generation: number; document: MusicDocument; sampleRate: number; tick: number; loop: boolean; only?: string[] }
  | { type: 'stop' };
export type WorkerReply =
  | { type: 'rendered'; id: number; left: Float32Array; right: Float32Array; sampleRate: number }
  | { type: 'inspected'; id: number; left: Float32Array; right: Float32Array; sampleRate: number; report: AnalysisReport; image: { width: number; height: number; data: Uint8ClampedArray } }
  | { type: 'failed'; id: number; message: string }
  | { type: 'playing'; generation: number; startFrame: number; framesPerTick: number; loopStart: number; loopEnd: number; songEnd: number; looping: boolean };

// Typed by hand: this file is compiled with the DOM library, which does not describe a worker's global scope.
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerReply, transfer?: Transferable[]): void;
};
const CHUNK = 2048;
let port: MessagePort | null = null;
let samples = new Map<string, SampleData>();
let stream: { generation: number; renderer: SongRendererHandle; ended: boolean } | null = null;
// The worklet may ask for a generation before the page has delivered its song; the request is served when it arrives.
let waiting: { generation: number; frames: number } | null = null;

function feed(generation: number, frames: number) {
  if (!port || !stream || stream.generation !== generation || stream.ended) return;
  for (let remaining = frames; remaining > 0;) {
    const size = Math.min(CHUNK, remaining);
    const left = new Float32Array(size), right = new Float32Array(size);
    const written = stream.renderer.process(left, right, size);
    const last = written < size;
    port.postMessage({ generation, left, right, frames: written, last }, [left.buffer, right.buffer]);
    remaining -= size;
    if (last) { stream.ended = true; return; }
  }
}

scope.onmessage = event => {
  const request = event.data;
  if (request.type === 'samples') samples = request.samples;
  else if (request.type === 'render') {
    try {
      const renderer = createRenderer(request.document, request.sampleRate, { samples });
      const frames = renderer.totalFrames ?? 0;
      const left = new Float32Array(frames), right = new Float32Array(frames);
      renderer.process(left, right, frames);
      scope.postMessage({ type: 'rendered', id: request.id, left, right, sampleRate: request.sampleRate }, [left.buffer, right.buffer]);
    } catch (error) {
      scope.postMessage({ type: 'failed', id: request.id, message: error instanceof Error ? error.message : String(error) });
    }
  } else if (request.type === 'inspect') {
    // The picture and the numbers an agent gets from inspect_asset, computed here so the editor shows the same view.
    try {
      const renderer = createRenderer(request.document, request.sampleRate, { samples });
      const frames = renderer.totalFrames ?? 0;
      const left = new Float32Array(frames), right = new Float32Array(frames);
      renderer.process(left, right, frames);
      const report = analyzeAudio(left, right, request.sampleRate, { kind: 'sfx', limiterReductionDb: renderer.limiterReductionDb, capped: frames >= Math.round(SFX_MAX_SECONDS * request.sampleRate) });
      const image = plotSound({ left, right, sampleRate: request.sampleRate, title: request.title, contourHz: report.sfx?.pitch.contourHz });
      scope.postMessage({ type: 'inspected', id: request.id, left, right, sampleRate: request.sampleRate, report, image }, [left.buffer, right.buffer, image.data.buffer]);
    } catch (error) {
      scope.postMessage({ type: 'failed', id: request.id, message: error instanceof Error ? error.message : String(error) });
    }
  } else if (request.type === 'attach') {
    port = request.port;
    port.onmessage = message => {
      if (message.data.type !== 'need') return;
      if (stream?.generation === message.data.generation) feed(message.data.generation, message.data.frames);
      else waiting = { generation: message.data.generation, frames: message.data.frames };
    };
  } else if (request.type === 'play') {
    const renderer = createSongRenderer(request.document, request.sampleRate, { loop: request.loop, only: request.only, samples });
    renderer.seek(request.tick);
    stream = { generation: request.generation, renderer, ended: false };
    const loop = renderer.loopFrames;
    scope.postMessage({
      type: 'playing', generation: request.generation, startFrame: Math.round(request.tick * renderer.framesPerSongTick),
      framesPerTick: renderer.framesPerSongTick, loopStart: loop.start, loopEnd: loop.end,
      songEnd: Math.round(request.document.bars * ticksPerBar(request.document.timeSignature) * renderer.framesPerSongTick),
      looping: request.loop,
    });
    if (waiting?.generation === request.generation) feed(request.generation, waiting.frames);
    waiting = null;
  } else stream = null;
};
