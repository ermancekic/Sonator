// Audio output of the editor. One instance per page: sounds are rendered in a worker by the engine the server
// exports with, short ones are played as a whole, songs are streamed through a worklet so playback survives a
// background tab and follows edits while it runs.
import type { AnalysisReport, AudioDocument, MusicDocument, SampleData, SfxDocument } from '../src/types';
import { songTickAt, type StreamInfo } from './playback-helpers';
import type { WorkerReply, WorkerRequest } from './render-worker';

export interface RenderedSound { left: Float32Array; right: Float32Array; sampleRate: number }
/** A rendered sound effect with the analysis and the picture an agent gets from inspect_asset. */
export interface InspectedSound extends RenderedSound { report: AnalysisReport; image: { width: number; height: number; data: Uint8ClampedArray } }
export interface SongOptions { tick?: number; loop?: boolean; only?: string[] }
type Playing = 'none' | 'sound' | 'song';

class Player {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private node: AudioWorkletNode | null = null;
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<number, { resolve(sound: RenderedSound | InspectedSound): void; reject(error: Error): void }>();
  private nextId = 1;
  private generation = 0;
  private volume = 0.8;
  private source: AudioBufferSourceNode | null = null;
  private soundStarted = 0;
  private soundLength = 0;
  private stream: { info: StreamInfo | null; played: number; time: number; options: SongOptions } | null = null;
  /** Bumped on every state change, so React can subscribe to one number. */
  version = 0;
  playing: Playing = 'none';
  /** Queue underruns of the current song stream; 0 means gapless so far. */
  underruns = 0;
  analyser: AnalyserNode | null = null;
  /** Names the project samples the worker renders with; changes whenever they do, '' without samples. */
  samplesSignature = '';

  /** Browsers keep audio silent until the first click or key press. */
  get locked() { return this.context?.state !== 'running'; }
  get sampleRate() { return this.context?.sampleRate ?? 0; }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getVersion = () => this.version;
  private changed() { this.version++; for (const listener of this.listeners) listener(); }

  private startWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./render-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data;
      if (reply.type === 'playing') {
        if (this.stream && reply.generation === this.generation) { const { type: _type, generation: _generation, ...info } = reply; this.stream.info = info; }
        return;
      }
      const waiting = this.pending.get(reply.id);
      if (!waiting) return;
      this.pending.delete(reply.id);
      if (reply.type === 'failed') waiting.reject(new Error(reply.message));
      else { const { type: _type, id: _id, ...sound } = reply; waiting.resolve(sound); }
    };
    this.worker = worker;
    return worker;
  }
  private post(message: WorkerRequest, transfer: Transferable[] = []) { this.startWorker().postMessage(message, transfer); }

  /**
   * Hands the project's samples to the worker; every render after this one uses them. The audio moves to the worker,
   * so the arrays are empty here afterwards. Editors re-render what they show when the signature changes.
   */
  setSamples(signature: string, samples: Map<string, SampleData>) {
    if (signature === this.samplesSignature) return;
    this.post({ type: 'samples', samples }, [...samples.values()].map(sample => sample.data.buffer as ArrayBuffer));
    this.samplesSignature = signature;
    this.changed();
  }

  /** Renders a sound without playing it; the editors draw waveforms from the result. Works before audio is unlocked. */
  render(document: AudioDocument, sampleRate: number): Promise<RenderedSound> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.post({ type: 'render', id, document, sampleRate });
    });
  }

  /** Renders a sound effect together with its analysis and its waveform and spectrogram picture. */
  inspect(document: SfxDocument, sampleRate: number, title: string): Promise<InspectedSound> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: sound => resolve(sound as InspectedSound), reject });
      this.post({ type: 'inspect', id, document, sampleRate, title });
    });
  }

  /** Creates the audio graph for a sample rate; the context is rebuilt when a project uses another rate. */
  private async ensure(sampleRate: number): Promise<AudioContext> {
    if (this.context && this.context.sampleRate !== sampleRate) {
      this.stopAll();
      await this.context.close();
      this.context = null; this.node = null; this.ready = null;
    }
    if (!this.context) {
      const context = new AudioContext({ sampleRate, latencyHint: 'interactive' });
      this.context = context;
      this.gain = context.createGain();
      this.gain.gain.value = this.volume * this.volume;
      this.analyser = context.createAnalyser();
      this.analyser.fftSize = 2048;
      this.gain.connect(this.analyser);
      this.analyser.connect(context.destination);
      context.onstatechange = () => this.changed();
      this.ready = context.audioWorklet.addModule('/pcm-player.js').then(() => {
        const node = new AudioWorkletNode(context, 'pcm-player', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
        node.connect(this.gain!);
        node.port.onmessage = event => this.onPosition(event.data);
        // The worker feeds the worklet directly: no message of the stream passes through this (throttled) thread.
        const channel = new MessageChannel();
        node.port.postMessage({ type: 'attach', port: channel.port1 }, [channel.port1]);
        this.post({ type: 'attach', port: channel.port2 }, [channel.port2]);
        this.node = node;
      });
    }
    await this.ready;
    return this.context;
  }

  /** Call from a click or key handler. Resolves to true when audio may play now. */
  async unlock(sampleRate: number): Promise<boolean> {
    const context = await this.ensure(sampleRate);
    if (context.state !== 'running') await context.resume().catch(() => undefined);
    this.changed();
    return context.state === 'running';
  }

  setVolume(volume: number) {
    this.volume = Math.min(1, Math.max(0, volume));
    if (this.gain) this.gain.gain.value = this.volume * this.volume;
  }

  private stopSound() {
    if (!this.source) return;
    this.source.onended = null;
    try { this.source.stop(); } catch { /* already ended */ }
    this.source.disconnect();
    this.source = null;
  }
  private stopStream() {
    if (!this.stream) return;
    this.stream = null;
    this.generation++;
    this.node?.port.postMessage({ type: 'stop' });
    this.post({ type: 'stop' });
  }
  private stopAll() { this.stopSound(); this.stopStream(); this.playing = 'none'; }
  stop() { this.stopAll(); this.changed(); }

  /** Plays rendered audio once. Returns false when the browser still blocks audio. */
  async playRendered(sound: RenderedSound): Promise<boolean> {
    const context = await this.ensure(sound.sampleRate);
    if (context.state !== 'running') await context.resume().catch(() => undefined);
    if (context.state !== 'running') { this.changed(); return false; }
    this.stopAll();
    const frames = Math.max(1, sound.left.length);
    const buffer = context.createBuffer(2, frames, sound.sampleRate);
    buffer.copyToChannel(sound.left as Float32Array<ArrayBuffer>, 0);
    buffer.copyToChannel(sound.right as Float32Array<ArrayBuffer>, 1);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain!);
    source.onended = () => { if (this.source === source) { this.source = null; this.playing = 'none'; this.changed(); } };
    source.start();
    this.source = source;
    this.soundStarted = context.currentTime; this.soundLength = frames / sound.sampleRate;
    this.playing = 'sound';
    this.changed();
    return true;
  }
  /** Renders and plays a sound effect, or a short audition of a patch. */
  async playSound(document: AudioDocument, sampleRate: number): Promise<boolean> {
    return this.playRendered(await this.render(document, sampleRate));
  }
  /** Seconds into the sound that is playing, or -1. */
  soundTime(): number {
    if (this.playing !== 'sound' || !this.context) return -1;
    return Math.min(this.soundLength, this.context.currentTime - this.soundStarted);
  }

  /** Starts a song at a tick, or replaces the song that is playing (after an edit) without stopping the transport. */
  async playSong(document: MusicDocument, sampleRate: number, options: SongOptions = {}): Promise<boolean> {
    const context = await this.ensure(sampleRate);
    if (context.state !== 'running') await context.resume().catch(() => undefined);
    if (context.state !== 'running') { this.changed(); return false; }
    this.stopSound();
    const generation = ++this.generation;
    this.underruns = 0;
    this.stream = { info: null, played: 0, time: context.currentTime, options };
    this.post({ type: 'play', generation, document, sampleRate, tick: options.tick ?? 0, loop: options.loop ?? false, only: options.only });
    this.node!.port.postMessage({ type: 'start', generation });
    this.playing = 'song';
    this.changed();
    return true;
  }
  /** Swaps the document under a running song and keeps its position. Does nothing when no song plays. */
  async updateSong(document: MusicDocument, sampleRate: number, options: Omit<SongOptions, 'tick'> = {}) {
    if (this.playing !== 'song' || !this.stream) return;
    const tick = this.songTick();
    await this.playSong(document, sampleRate, { ...this.stream.options, ...options, tick: tick < 0 ? 0 : tick });
  }

  private onPosition(message: { type: string; generation: number; played: number; time: number; underruns: number; ended: boolean }) {
    if (message.type !== 'position' || message.generation !== this.generation || !this.stream) return;
    this.stream.played = message.played; this.stream.time = message.time;
    if (message.underruns !== this.underruns) this.underruns = message.underruns;
    if (message.ended) { this.stream = null; this.playing = 'none'; this.changed(); }
  }
  /** The song tick that sounds right now, or -1 when no song plays. Smooth between the worklet's reports. */
  songTick(): number {
    if (this.playing !== 'song' || !this.stream?.info || !this.context) return -1;
    const output = this.context.outputLatency || this.context.baseLatency || 0;
    const since = Math.max(0, this.context.currentTime - this.stream.time - output);
    return songTickAt(this.stream.played + since * this.context.sampleRate, this.stream.info);
  }
}

/** Module-level singleton: React's StrictMode mounts components twice, the audio graph must exist once. */
export const player = new Player();
