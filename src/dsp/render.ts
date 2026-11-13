// Browser-safe. Turns documents into audio. The same code renders exports on the server and playback in the browser,
// and its output does not depend on how the caller slices its process() calls.
import { PPQ, type AudioDocument, type Master, type MusicDocument, type Renderer, type SfxDocument } from '../types.js';
import { Delay, Limiter, Reverb, tailSeconds } from './effects.js';
import { dbToGain, gainToDb, mixSeed } from './math.js';
import { Channel, QUANTUM, voiceSeconds, type ChannelSettings } from './voice.js';

export const SFX_MAX_SECONDS = 10;
const FADE_SECONDS = 0.003;

/** Channels summed into the master bus: reverb and delay sends, master gain, limiter. */
export class Mixer {
  readonly channels: Channel[];
  /** Frames rendered so far, before limiter latency. */
  position = 0;
  private readonly reverb: Reverb | null;
  private readonly delay: Delay | null;
  private readonly limiter: Limiter | null;
  private readonly gain: number;
  private readonly reverbBus = new Float32Array(QUANTUM);
  private readonly delayBus = new Float32Array(QUANTUM);

  constructor(readonly sampleRate: number, channels: ChannelSettings[], master: Master) {
    this.channels = channels.map(settings => new Channel(sampleRate, settings));
    this.reverb = master.reverb.level > 0 && channels.some(channel => channel.sends.reverb > 0) ? new Reverb(sampleRate, master.reverb) : null;
    this.delay = master.delay.level > 0 && channels.some(channel => channel.sends.delay > 0) ? new Delay(sampleRate, master.delay) : null;
    this.limiter = master.limiter ? new Limiter(sampleRate) : null;
    this.gain = dbToGain(master.gain);
  }

  /** Frames the output lags behind the input. */
  get latency() { return this.limiter?.latency ?? 0; }
  /** Largest gain reduction the limiter applied so far, in dB (0 = none). */
  get limiterReductionDb() { return this.limiter ? Math.max(0, -gainToDb(this.limiter.minGain)) : 0; }

  /** Overwrites left/right with the next count frames; count is at most QUANTUM. */
  renderBlock(left: Float32Array, right: Float32Array, count: number) {
    const { reverbBus, delayBus, gain } = this;
    left.fill(0, 0, count); right.fill(0, 0, count);
    reverbBus.fill(0, 0, count); delayBus.fill(0, 0, count);
    for (const channel of this.channels) channel.render(left, right, reverbBus, delayBus, count);
    this.reverb?.process(reverbBus, left, right, count);
    this.delay?.process(delayBus, left, right, count);
    if (gain !== 1) for (let i = 0; i < count; i++) { left[i] *= gain; right[i] *= gain; }
    this.limiter?.process(left, right, count);
    this.position += count;
  }
}

/** Shared pull logic: internal quanta, limiter latency compensation and the closing fade of finite renders. */
export abstract class PullRenderer implements Renderer {
  abstract readonly totalFrames: number | null;
  protected abstract readonly mixer: Mixer;
  private readonly holdL = new Float32Array(QUANTUM);
  private readonly holdR = new Float32Array(QUANTUM);
  private available = 0;
  private cursor = 0;
  private skip = -1;
  /** Frames handed to the caller so far. */
  protected produced = 0;

  /** Fires what is due at mixer.position and returns how many frames (1..QUANTUM) may render before the next event. */
  protected abstract nextQuantum(): number;
  seek(_tick: number) { /* finite renders play from the start */ }
  get limiterReductionDb() { return this.mixer.limiterReductionDb; }

  /** Drops what is buffered, so the next process() call starts at mixer.position. */
  protected flush() { this.available = 0; this.cursor = 0; }

  process(left: Float32Array, right: Float32Array, frames: number): number {
    if (this.skip < 0) this.skip = this.mixer.latency;
    const total = this.totalFrames;
    const want = total === null ? frames : Math.min(frames, total - this.produced);
    let written = 0;
    while (written < want) {
      if (this.available === 0) {
        const count = this.nextQuantum();
        this.mixer.renderBlock(this.holdL, this.holdR, count);
        this.cursor = 0; this.available = count;
        if (this.skip > 0) { const drop = Math.min(this.skip, count); this.skip -= drop; this.cursor = drop; this.available -= drop; continue; }
      }
      const count = Math.min(want - written, this.available);
      left.set(this.holdL.subarray(this.cursor, this.cursor + count), written);
      right.set(this.holdR.subarray(this.cursor, this.cursor + count), written);
      written += count; this.cursor += count; this.available -= count;
    }
    if (total !== null) {
      const fade = Math.min(total, Math.round(FADE_SECONDS * this.mixer.sampleRate));
      const fadeStart = total - fade;
      for (let i = Math.max(0, fadeStart - this.produced); i < written; i++) {
        const scale = (total - (this.produced + i)) / fade;
        left[i] *= scale; right[i] *= scale;
      }
    }
    this.produced += written;
    return written;
  }
}


/** Length of a sound effect in seconds: the last release plus the effect tail, capped at SFX_MAX_SECONDS. */
export function sfxSeconds(doc: SfxDocument): number {
  let end = 0;
  for (const layer of doc.layers) {
    if (layer.muted) continue;
    const { amp } = layer.patch;
    const chorus = layer.patch.fx.chorus > 0 ? 0.02 : 0;
    end = Math.max(end, layer.start + voiceSeconds(amp, layer.length) + chorus);
    // Reverb and echoes ring on after the loud part: the whole note when it sustains, only its start when it is percussive.
    const tail = tailSeconds(doc.master, layer.sends.reverb, layer.sends.delay);
    if (tail > 0) end = Math.max(end, layer.start + (amp.sustain < 0.25 ? Math.min(layer.length, amp.attack + amp.decay * 0.5) : layer.length) + tail);
  }
  if (end === 0) return 0.05;
  return Math.min(SFX_MAX_SECONDS, end + 0.005);
}

class SfxRenderer extends PullRenderer {
  readonly totalFrames: number;
  protected readonly mixer: Mixer;
  private readonly events: { frame: number; channel: number; pitch: number; velocity: number; gate: number }[] = [];
  private next = 0;

  constructor(doc: SfxDocument, sampleRate: number) {
    super();
    const layers = doc.layers.filter(layer => !layer.muted);
    this.mixer = new Mixer(sampleRate, layers.map((layer, index) => ({
      patch: layer.patch, polyphony: 1, gain: layer.gain, pan: layer.pan, sends: layer.sends, seed: mixSeed(doc.seed, index + 1),
    })), doc.master);
    layers.forEach((layer, channel) => this.events.push({
      frame: Math.round(layer.start * sampleRate), channel, pitch: layer.pitch, velocity: layer.velocity,
      gate: Math.max(1, Math.round(layer.length * sampleRate)),
    }));
    this.events.sort((a, b) => a.frame - b.frame || a.channel - b.channel);
    this.totalFrames = Math.max(1, Math.round(sfxSeconds(doc) * sampleRate));
  }

  protected nextQuantum(): number {
    const position = this.mixer.position;
    while (this.next < this.events.length && this.events[this.next].frame <= position) {
      const event = this.events[this.next++];
      this.mixer.channels[event.channel].noteOn(event.pitch, event.velocity, event.gate);
    }
    const grid = QUANTUM - (position % QUANTUM);
    return this.next < this.events.length ? Math.min(grid, this.events[this.next].frame - position) : grid;
  }
}

export function createSfxRenderer(doc: SfxDocument, sampleRate: number): PullRenderer {
  return new SfxRenderer(doc, sampleRate);
}

// ---------------------------------------------------------------------------------------------------------------------
// Songs
// ---------------------------------------------------------------------------------------------------------------------

export interface SongOptions {
  /** Repeat the loop region (or the whole song) for ever; the renderer then never ends. For playback. */
  loop?: boolean;
  /** Only these tracks sound, muted or not: stems and solo. */
  only?: string[];
}
interface SongEvent { frame: number; channel: number; pitch: number; velocity: number; gate: number; choke: number }
const SONG_TAIL_MAX = 8;
const barTicksOf = (doc: MusicDocument) => PPQ * 4 * doc.timeSignature[0] / doc.timeSignature[1];
/** Seconds one bar lasts. */
export const songBarSeconds = (doc: MusicDocument) => 60 / doc.bpm * 4 * doc.timeSignature[0] / doc.timeSignature[1];
/** Seconds the song rings on after its last bar: the longest release or effect tail of what is audible. */
export function songTailSeconds(doc: MusicDocument, only?: string[]): number {
  let tail = 0;
  for (const track of doc.tracks) {
    if (only ? !only.includes(track.id) : track.muted) continue;
    const patches = track.kind === 'synth' ? [track.patch] : track.kit.lanes.map(lane => lane.patch);
    for (const patch of patches) tail = Math.max(tail, patch.amp.release, patch.amp.sustain < 0.25 ? patch.amp.decay : 0);
    tail = Math.max(tail, tailSeconds(doc.master, track.sends.reverb, track.sends.delay));
  }
  return Math.min(SONG_TAIL_MAX, tail) + 0.05;
}

class SongRenderer extends PullRenderer {
  readonly totalFrames: number | null;
  protected readonly mixer: Mixer;
  /** Channel indices per track ID, for per-track levels. */
  readonly trackChannels = new Map<string, number[]>();
  private readonly events: SongEvent[] = [];
  private next = 0;
  /** mixer.position minus the song frame it plays. */
  private offset = 0;
  private readonly framesPerTick: number;
  private readonly songEnd: number;
  private readonly loopStart: number;
  private readonly loopEnd: number;
  private readonly looping: boolean;

  constructor(private readonly doc: MusicDocument, sampleRate: number, options: SongOptions = {}) {
    super();
    const barTicks = barTicksOf(doc);
    this.framesPerTick = 60 / (doc.bpm * PPQ) * sampleRate;
    const frameOf = (tick: number) => Math.round(tick * this.framesPerTick);
    const settings: ChannelSettings[] = [];
    const sixteenth = PPQ / 4;
    doc.tracks.forEach((track, trackIndex) => {
      if (options.only ? !options.only.includes(track.id) : track.muted) return;
      const channels: number[] = [];
      const laneChannel = new Map<number, { channel: number; gate: number; choke: number }>();
      if (track.kind === 'synth') {
        channels.push(settings.length);
        settings.push({ patch: track.patch, polyphony: track.polyphony, gain: track.volume, pan: track.pan, sends: track.sends, seed: mixSeed(doc.seed, trackIndex + 1) });
      } else {
        const first = settings.length;
        track.kit.lanes.forEach((lane, laneIndex) => {
          channels.push(settings.length);
          const choke = lane.choke === undefined ? -1 : first + track.kit.lanes.findIndex(entry => entry.id === lane.choke);
          laneChannel.set(lane.midi, { channel: settings.length, gate: Math.max(1, Math.round(lane.length * sampleRate)), choke });
          settings.push({
            patch: lane.patch, polyphony: 2, gain: track.volume + lane.gain, pan: Math.min(1, Math.max(-1, track.pan + lane.pan)), sends: track.sends,
            seed: mixSeed(doc.seed, trackIndex + 1, laneIndex + 1),
          });
        });
      }
      this.trackChannels.set(track.id, channels);
      const patterns = new Map(track.patterns.map(pattern => [pattern.id, pattern]));
      for (const clip of track.clips) {
        const pattern = patterns.get(clip.patternId);
        if (!pattern) continue;
        const clipStart = (clip.bar - 1) * barTicks, window = pattern.bars * barTicks;
        for (const note of pattern.notes) {
          if (note.start >= window) continue;
          const tick = clipStart + note.start;
          // Swing delays the second and fourth sixteenth of every beat; everything else stays on the grid.
          const swung = doc.swing > 0 && tick % (sixteenth * 2) === sixteenth ? tick + doc.swing * sixteenth : tick;
          if (track.kind === 'synth') {
            this.events.push({ frame: frameOf(swung), channel: channels[0], pitch: note.pitch, velocity: note.velocity, gate: Math.max(1, Math.round(note.length * this.framesPerTick)), choke: -1 });
          } else {
            const lane = laneChannel.get(note.pitch);
            if (lane) this.events.push({ frame: frameOf(swung), channel: lane.channel, pitch: track.kit.lanes[lane.channel - channels[0]].pitch, velocity: note.velocity, gate: lane.gate, choke: lane.choke });
          }
        }
      }
    });
    this.events.sort((a, b) => a.frame - b.frame || a.channel - b.channel || a.pitch - b.pitch);
    this.mixer = new Mixer(sampleRate, settings, doc.master);
    this.songEnd = frameOf(doc.bars * barTicks);
    this.looping = options.loop === true;
    this.loopStart = doc.loop ? frameOf((doc.loop.from - 1) * barTicks) : 0;
    this.loopEnd = doc.loop ? frameOf(doc.loop.to * barTicks) : this.songEnd;
    this.totalFrames = this.looping ? null : this.songEnd + Math.round(songTailSeconds(doc, options.only) * sampleRate);
  }

  private lowerBound(frame: number): number {
    let low = 0, high = this.events.length;
    while (low < high) { const mid = (low + high) >> 1; if (this.events[mid].frame < frame) low = mid + 1; else high = mid; }
    return low;
  }

  /** The song tick the next rendered frame belongs to (before limiter latency and without swing). */
  get tick(): number { return (this.mixer.position - this.offset) / this.framesPerTick; }
  /** Frames of the loop region; playback uses it to map stream time back to the song. */
  get loopFrames(): { start: number; end: number } { return { start: this.loopStart, end: this.loopEnd }; }
  get framesPerSongTick(): number { return this.framesPerTick; }

  override seek(tick: number) {
    const frame = Math.max(0, Math.min(this.songEnd, Math.round(tick * this.framesPerTick)));
    for (const channel of this.mixer.channels) channel.silence();
    this.flush();
    this.offset = this.mixer.position - frame;
    this.next = this.lowerBound(frame);
    // Notes that began before the playhead and still sound would otherwise stay silent until their next start.
    for (let i = 0; i < this.next; i++) {
      const event = this.events[i];
      if (event.choke < 0 && event.frame + event.gate > frame && event.gate > this.mixer.sampleRate * 0.05) {
        this.mixer.channels[event.channel].noteOn(event.pitch, event.velocity, event.frame + event.gate - frame);
      }
    }
  }

  protected nextQuantum(): number {
    let song = this.mixer.position - this.offset;
    if (this.looping && (song === this.loopEnd || song >= this.songEnd)) {
      this.offset += song - this.loopStart;
      song = this.loopStart;
      this.next = this.lowerBound(song);
    }
    while (this.next < this.events.length && this.events[this.next].frame <= song) {
      const event = this.events[this.next++];
      if (event.choke >= 0) this.mixer.channels[event.choke].silence();
      this.mixer.channels[event.channel].noteOn(event.pitch, event.velocity, event.gate);
    }
    let count = QUANTUM - (this.mixer.position % QUANTUM);
    if (this.next < this.events.length) count = Math.min(count, this.events[this.next].frame - song);
    if (this.looping) {
      const wrap = song < this.loopEnd ? this.loopEnd : this.songEnd;
      if (wrap > song) count = Math.min(count, wrap - song);
    }
    return Math.max(1, count);
  }

  /** Peak and mean square of every track's own output so far (before the master bus). */
  trackLevels(frames: number): { id: string; peak: number; meanSquare: number }[] {
    return [...this.trackChannels].map(([id, channels]) => {
      let peak = 0, energy = 0;
      for (const index of channels) { const channel = this.mixer.channels[index]; peak = Math.max(peak, channel.peak); energy += channel.energy; }
      return { id, peak, meanSquare: frames > 0 ? energy / (2 * frames) : 0 };
    });
  }
}
export type SongRendererHandle = SongRenderer;

export function createSongRenderer(doc: MusicDocument, sampleRate: number, options: SongOptions = {}): SongRenderer {
  return new SongRenderer(doc, sampleRate, options);
}

export function createRenderer(doc: AudioDocument, sampleRate: number, options: SongOptions = {}): PullRenderer {
  return doc.kind === 'music' ? createSongRenderer(doc, sampleRate, options) : createSfxRenderer(doc, sampleRate);
}

/** Renders a finite renderer completely. Blocks the thread; servers slice long renders themselves. */
export function renderAll(renderer: Renderer): { left: Float32Array; right: Float32Array } {
  if (renderer.totalFrames === null) throw new Error('RENDER_ENDLESS: A looping song has no end; render a fixed number of frames instead.');
  const left = new Float32Array(renderer.totalFrames), right = new Float32Array(renderer.totalFrames);
  renderer.process(left, right, renderer.totalFrames);
  return { left, right };
}
