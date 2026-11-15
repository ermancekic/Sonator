// Browser-safe. Turns documents into audio. The same code renders exports on the server and playback in the browser,
// and its output does not depend on how the caller slices its process() calls.
import { PPQ, type Adsr, type AudioDocument, type Automation, type Inserts, type Master, type MusicDocument, type Patch, type Renderer, type SampleData, type SfxDocument } from '../types.js';
import { automationValue, chordTimeline, flattenTrack } from '../timeline.js';
import { FLAM_SECONDS } from '../notation.js';
import { Clipper, Compressor, Delay, Eq, HallReverb, Limiter, Reverb, tailSeconds } from './effects.js';
import { dbToGain, exp, gainToDb, mixSeed } from './math.js';
import { Channel, QUANTUM, voiceSeconds, type ChannelSettings, type NoteArticulation } from './voice.js';

export const SFX_MAX_SECONDS = 10;
const FADE_SECONDS = 0.003;

/** What the shared pull logic needs from a mixer. */
interface BlockMixer {
  readonly sampleRate: number;
  readonly channels: Channel[];
  position: number;
  readonly latency: number;
  readonly limiterReductionDb: number;
  renderBlock(left: Float32Array, right: Float32Array, count: number): void;
}

/** The end of both mixers: the reverb and delay returns, then master gain, clipper and limiter. */
class MasterBus {
  readonly reverbBus = new Float32Array(QUANTUM);
  readonly delayBus = new Float32Array(QUANTUM);
  /** Frames the output lags behind the input. */
  readonly latency: number;
  private readonly reverb: Reverb | HallReverb | null;
  private readonly delay: Delay | null;
  private readonly clipper: Clipper | null;
  private readonly limiter: Limiter | null;
  private readonly gain: number;

  constructor(sampleRate: number, master: Master, wantsReverb: boolean, wantsDelay: boolean) {
    this.reverb = !(master.reverb.level > 0 && wantsReverb) ? null : master.reverb.type === 'hall' ? new HallReverb(sampleRate, master.reverb) : new Reverb(sampleRate, master.reverb);
    this.delay = master.delay.level > 0 && wantsDelay ? new Delay(sampleRate, master.delay) : null;
    this.clipper = master.clip > 0 ? new Clipper(master.clip) : null;
    this.limiter = master.limiter ? new Limiter(sampleRate) : null;
    this.gain = dbToGain(master.gain);
    this.latency = (this.clipper?.latency ?? 0) + (this.limiter?.latency ?? 0);
  }

  /** Largest gain reduction the limiter applied so far, in dB (0 = none). */
  get limiterReductionDb() { return this.limiter ? Math.max(0, -gainToDb(this.limiter.minGain)) : 0; }

  /** Empties the send buses for the next block. */
  clear(count: number) { this.reverbBus.fill(0, 0, count); this.delayBus.fill(0, 0, count); }

  /** Adds what the send buses return to the mix and finishes it in place. */
  finish(left: Float32Array, right: Float32Array, count: number) {
    const { gain } = this;
    this.reverb?.process(this.reverbBus, left, right, count);
    this.delay?.process(this.delayBus, left, right, count);
    if (gain !== 1) for (let i = 0; i < count; i++) { left[i] *= gain; right[i] *= gain; }
    this.clipper?.process(left, right, count);
    this.limiter?.process(left, right, count);
  }
}

/** Channels summed into the master bus. */
export class Mixer implements BlockMixer {
  readonly channels: Channel[];
  /** Frames rendered so far, before the latency of the master bus. */
  position = 0;
  private readonly master: MasterBus;

  constructor(readonly sampleRate: number, channels: ChannelSettings[], master: Master) {
    this.channels = channels.map(settings => new Channel(sampleRate, settings));
    this.master = new MasterBus(sampleRate, master, channels.some(channel => channel.sends.reverb > 0), channels.some(channel => channel.sends.delay > 0));
  }

  get latency() { return this.master.latency; }
  get limiterReductionDb() { return this.master.limiterReductionDb; }

  /** Overwrites left/right with the next count frames; count is at most QUANTUM. */
  renderBlock(left: Float32Array, right: Float32Array, count: number) {
    const { reverbBus, delayBus } = this.master;
    left.fill(0, 0, count); right.fill(0, 0, count);
    this.master.clear(count);
    for (const channel of this.channels) channel.render(left, right, reverbBus, delayBus, count);
    this.master.finish(left, right, count);
    this.position += count;
  }
}

/** Shared pull logic: internal quanta, limiter latency compensation and the closing fade of finite renders. */
export abstract class PullRenderer implements Renderer {
  abstract readonly totalFrames: number | null;
  protected abstract readonly mixer: BlockMixer;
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

export interface RenderOptions {
  /** Project samples by ID, for oscillators with wave sample. Without them those oscillators stay silent. */
  samples?: Map<string, SampleData>;
}

/** The envelope at its longest: vary.time stretches decay and release of single notes by up to this much. */
const longestAmp = (patch: Patch): Adsr => patch.vary.time > 0
  ? { ...patch.amp, decay: patch.amp.decay * Math.pow(2, patch.vary.time), release: patch.amp.release * Math.pow(2, patch.vary.time) } : patch.amp;
/**
 * Seconds the body, the oversampled drive and the tone filter of a patch ring on after its voices ended. The body
 * counts until it is 48 dB down: its last fifth is below what anyone hears, and a render that waited for it would
 * end in silence.
 */
const ringSeconds = ({ body, fx }: Patch) =>
  (body.mix > 0 ? body.decay * 0.8 : 0) + (fx.drive > 0 && fx.driveType !== 'soft' ? 0.001 : 0) + (fx.tone < 20000 ? 4 / fx.tone : 0);

/** Length of a sound effect in seconds: the last release plus the effect tail, capped at SFX_MAX_SECONDS. */
export function sfxSeconds(doc: SfxDocument): number {
  let end = 0;
  for (const layer of doc.layers) {
    if (layer.muted) continue;
    const amp = longestAmp(layer.patch);
    const chorus = (layer.patch.fx.chorus > 0 || layer.patch.fx.phaser > 0 ? 0.02 : 0) + ringSeconds(layer.patch);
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

  constructor(doc: SfxDocument, sampleRate: number, options: RenderOptions = {}) {
    super();
    const layers = doc.layers.filter(layer => !layer.muted);
    this.mixer = new Mixer(sampleRate, layers.map((layer, index) => ({
      patch: layer.patch, polyphony: 1, gain: layer.gain, pan: layer.pan, sends: layer.sends, seed: mixSeed(doc.seed, index + 1), samples: options.samples,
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

export function createSfxRenderer(doc: SfxDocument, sampleRate: number, options: RenderOptions = {}): PullRenderer {
  return new SfxRenderer(doc, sampleRate, options);
}

// ---------------------------------------------------------------------------------------------------------------------
// Songs
// ---------------------------------------------------------------------------------------------------------------------

export interface SongOptions extends RenderOptions {
  /** Repeat the loop region (or the whole song) for ever; the renderer then never ends. For playback. */
  loop?: boolean;
  /** Only these tracks sound, muted or not: stems and solo. */
  only?: string[];
}
interface SongEvent { frame: number; channel: number; pitch: number; velocity: number; gate: number; choke: number; articulation?: NoteArticulation }
const SONG_TAIL_MAX = 8;
const barTicksOf = (doc: MusicDocument) => PPQ * 4 * doc.timeSignature[0] / doc.timeSignature[1];
/** Seconds one bar lasts. */
export const songBarSeconds = (doc: MusicDocument) => 60 / doc.bpm * 4 * doc.timeSignature[0] / doc.timeSignature[1];

/**
 * The tick a note starting at `start` plays at with the song's swing. Swing delays the off-beat unit of every beat (the
 * second and fourth sixteenth, or with swingUnit 8 the "and"), counted from the bar line (odd meters such as 7/16 start
 * every bar on the beat) and with some slack for played timing; triplets and everything else stay put.
 */
export function swungTick(doc: Pick<MusicDocument, 'swing' | 'swingUnit' | 'timeSignature'>, start: number): number {
  if (doc.swing <= 0) return start;
  const unit = doc.swingUnit === 8 ? PPQ / 2 : PPQ / 4, barTicks = PPQ * 4 * doc.timeSignature[0] / doc.timeSignature[1];
  const position = start % barTicks, step = Math.round(position / unit);
  return step % 2 === 1 && step * unit < barTicks && Math.abs(position - step * unit) <= PPQ / 16 ? start + doc.swing * unit : start;
}
/** The highest send level a track reaches, automation included. */
const sendLevel = (track: MusicDocument['tracks'][number], kind: 'reverb' | 'delay') =>
  Math.max(track.sends[kind], ...(track.automation?.find(lane => lane.param === kind)?.points.map(point => point.value) ?? []));
/** Seconds the song rings on after its last bar: the longest release or effect tail of what is audible. */
export function songTailSeconds(doc: MusicDocument, only?: string[]): number {
  let tail = 0;
  for (const track of doc.tracks) {
    if (only ? !only.includes(track.id) : track.muted) continue;
    const patches = track.kind === 'synth' ? [track.patch] : track.kit.lanes.map(lane => lane.patch);
    for (const patch of patches) { const amp = longestAmp(patch); tail = Math.max(tail, Math.max(amp.release, amp.sustain < 0.25 ? amp.decay : 0) + ringSeconds(patch)); }
    tail = Math.max(tail, tailSeconds(doc.master, sendLevel(track, 'reverb'), sendLevel(track, 'delay')));
  }
  return Math.min(SONG_TAIL_MAX, tail) + 0.05;
}

/** How a track's bus processes its channels: inserts, ducking and automation, then the fader into the mix. */
interface BusSpec {
  id: string;
  channels: number[];
  automation: Automation[];
  inserts?: Inserts;
  /** Bus index of the duck source, or -1. */
  duckSource: number;
  sends: { reverb: number; delay: number };
  /** The track pan when it is automated: channels then render centred and the bus balances. */
  panAutomated: boolean;
}

class TrackBus {
  readonly left = new Float32Array(QUANTUM);
  readonly right = new Float32Array(QUANTUM);
  readonly eq: Eq | null;
  readonly comp: Compressor | null;
  private readonly volume: Automation | null;
  private readonly pan: Automation | null;
  private readonly reverb: Automation | null;
  private readonly delay: Automation | null;
  readonly cutoff: Automation | null;
  readonly pitch: Automation | null;
  private gain = 1;
  private duckEnvelope = 0;
  private duckGain = 1;
  private readonly duckRelease: number;
  private readonly duckAttack: number;
  /** Peak of the bus after its inserts in the current block, for the tracks it ducks. */
  peak = 0;

  constructor(readonly spec: BusSpec, sampleRate: number) {
    const lane = (param: Automation['param']) => spec.automation.find(entry => entry.param === param) ?? null;
    this.volume = lane('volume'); this.pan = lane('pan'); this.reverb = lane('reverb'); this.delay = lane('delay');
    this.cutoff = lane('cutoff'); this.pitch = lane('pitch');
    this.eq = spec.inserts?.eq ? new Eq(sampleRate, spec.inserts.eq) : null;
    this.comp = spec.inserts?.comp ? new Compressor(sampleRate, spec.inserts.comp) : null;
    this.duckRelease = exp(-1 / (Math.max(0.01, spec.inserts?.duck?.release ?? 0.15) * sampleRate));
    this.duckAttack = exp(-1 / (0.002 * sampleRate));
    this.gain = this.volume ? dbToGain(automationValue(this.volume, 1)) : 1;
  }

  /** Applies EQ and compressor in place and measures the peak. */
  insert(count: number) {
    this.eq?.process(this.left, this.right, count);
    this.comp?.process(this.left, this.right, count);
    let peak = 0;
    for (let i = 0; i < count; i++) { const a = Math.max(Math.abs(this.left[i]), Math.abs(this.right[i])); if (a > peak) peak = a; }
    this.peak = peak;
  }

  /** Fader stage: ducking by the source's peak, automated volume, balance and sends, added to the mix and send buses. */
  mix(count: number, bar: number, duckSource: TrackBus | null, mixL: Float32Array, mixR: Float32Array, reverbBus: Float32Array, delayBus: Float32Array) {
    const { left, right, spec } = this;
    const target = this.volume ? dbToGain(automationValue(this.volume, bar)) : 1;
    const step = (target - this.gain) / count;
    let gain = this.gain;
    let balanceL = 1, balanceR = 1;
    if (this.pan) {
      const angle = (Math.min(1, Math.max(-1, automationValue(this.pan, bar))) + 1) * Math.PI / 4;
      balanceL = Math.cos(angle) * Math.SQRT2; balanceR = Math.sin(angle) * Math.SQRT2;
    }
    const sendReverb = this.reverb ? automationValue(this.reverb, bar) : spec.sends.reverb;
    const sendDelay = this.delay ? automationValue(this.delay, bar) : spec.sends.delay;
    const duck = spec.inserts?.duck;
    let envelope = this.duckEnvelope, duckGain = this.duckGain;
    for (let i = 0; i < count; i++) {
      gain += step;
      let g = gain;
      if (duck && duckSource) {
        // Full ducking from -12 dBFS of the source up; the level follows the source's block peak.
        const level = duckSource.peak;
        envelope = level > envelope ? this.duckAttack * envelope + (1 - this.duckAttack) * level : this.duckRelease * envelope + (1 - this.duckRelease) * level;
        const wanted = dbToGain(-duck.amount * Math.min(1, envelope / 0.25));
        duckGain += (wanted - duckGain) * 0.05;
        g *= duckGain;
      }
      const l = left[i] * g * balanceL, r = right[i] * g * balanceR;
      mixL[i] += l; mixR[i] += r;
      const sum = (l + r) * 0.5;
      if (sendReverb > 0) reverbBus[i] += sum * sendReverb;
      if (sendDelay > 0) delayBus[i] += sum * sendDelay;
    }
    this.gain = target; this.duckEnvelope = envelope; this.duckGain = duckGain;
  }
}

/**
 * The song mixer: every track renders its channels into its own bus, which applies EQ, compressor, ducking and
 * automation before the master effects. tick is the song position of the next block, set by the renderer.
 */
class BusMixer implements BlockMixer {
  readonly channels: Channel[];
  position = 0;
  /** Song tick at the start of the next block. */
  tick = 0;
  private readonly buses: TrackBus[];
  private readonly master: MasterBus;
  private readonly silent = new Float32Array(QUANTUM);

  constructor(readonly sampleRate: number, channels: ChannelSettings[], buses: BusSpec[], master: Master, private readonly barTicks: number) {
    this.channels = channels.map(settings => new Channel(sampleRate, settings));
    this.buses = buses.map(spec => new TrackBus(spec, sampleRate));
    const wants = (kind: 'reverb' | 'delay') => buses.some(bus => bus.sends[kind] > 0 || bus.automation.some(lane => lane.param === kind && lane.points.some(point => point.value > 0)));
    this.master = new MasterBus(sampleRate, master, wants('reverb'), wants('delay'));
  }

  get latency() { return this.master.latency; }
  get limiterReductionDb() { return this.master.limiterReductionDb; }

  renderBlock(left: Float32Array, right: Float32Array, count: number) {
    const { silent } = this;
    const { reverbBus, delayBus } = this.master;
    const bar = 1 + this.tick / this.barTicks;
    left.fill(0, 0, count); right.fill(0, 0, count);
    this.master.clear(count);
    for (const bus of this.buses) {
      bus.left.fill(0, 0, count); bus.right.fill(0, 0, count);
      const pitch = bus.pitch ? automationValue(bus.pitch, bar) : 0, cutoff = bus.cutoff ? automationValue(bus.cutoff, bar) : 0;
      for (const index of bus.spec.channels) {
        const channel = this.channels[index];
        channel.mod.pitch = pitch; channel.mod.cutoff = cutoff;
        // Channels feed their bus dry; the bus sends after its inserts and fader.
        channel.render(bus.left, bus.right, silent, silent, count);
      }
      bus.insert(count);
    }
    for (const bus of this.buses) bus.mix(count, bar, bus.spec.duckSource >= 0 ? this.buses[bus.spec.duckSource] : null, left, right, reverbBus, delayBus);
    this.master.finish(left, right, count);
    this.position += count;
  }
}

class SongRenderer extends PullRenderer {
  readonly totalFrames: number | null;
  protected readonly mixer: BusMixer;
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
    const buses: BusSpec[] = [];
    const busOf = new Map<string, number>();
    const flam = Math.round(FLAM_SECONDS * sampleRate);
    const spans = chordTimeline(doc);
    const audible = doc.tracks.filter(track => options.only ? options.only.includes(track.id) : !track.muted);
    audible.forEach(track => busOf.set(track.id, busOf.size));
    doc.tracks.forEach((track, trackIndex) => {
      if (!busOf.has(track.id)) return;
      const channels: number[] = [];
      const laneChannel = new Map<number, { channel: number; gate: number; choke: number; pitch: number }>();
      const panAutomated = !!track.automation?.some(lane => lane.param === 'pan');
      const trackPan = panAutomated ? 0 : track.pan;
      const noSends = { reverb: 0, delay: 0 };
      if (track.kind === 'synth') {
        channels.push(settings.length);
        settings.push({ patch: track.patch, polyphony: track.polyphony, gain: track.volume, pan: trackPan, sends: noSends, seed: mixSeed(doc.seed, trackIndex + 1), samples: options.samples });
      } else {
        const first = settings.length;
        track.kit.lanes.forEach((lane, laneIndex) => {
          channels.push(settings.length);
          const choke = lane.choke === undefined ? -1 : first + track.kit.lanes.findIndex(entry => entry.id === lane.choke);
          laneChannel.set(lane.midi, { channel: settings.length, gate: Math.max(1, Math.round(lane.length * sampleRate)), choke, pitch: lane.pitch });
          settings.push({
            patch: lane.patch, polyphony: 2, gain: track.volume + lane.gain, pan: Math.min(1, Math.max(-1, trackPan + lane.pan)), sends: noSends,
            seed: mixSeed(doc.seed, trackIndex + 1, laneIndex + 1), samples: options.samples,
          });
        });
      }
      this.trackChannels.set(track.id, channels);
      const duckSource = track.inserts?.duck ? busOf.get(track.inserts.duck.source) ?? -1 : -1;
      buses.push({ id: track.id, channels, automation: track.automation ?? [], inserts: track.inserts, duckSource, sends: { ...track.sends }, panAutomated });
      for (const note of flattenTrack(doc, track, spans)) {
        const tick = swungTick(doc, note.start);
        const frame = frameOf(tick);
        const lane = track.kind === 'drums' ? laneChannel.get(note.pitch) : undefined;
        if (track.kind === 'drums' && !lane) continue;
        const channel = lane ? lane.channel : channels[0];
        const pitch = lane ? lane.pitch : note.pitch;
        const choke = lane ? lane.choke : -1;
        const articulation: NoteArticulation | undefined = track.kind === 'synth' && (note.glide || note.vib || note.bend)
          ? { ...(note.glide ? { glide: true } : {}), ...(note.vib ? { vib: note.vib } : {}), ...(note.bend ? { bend: note.bend } : {}) } : undefined;
        const length = Math.max(1, Math.round(note.length * this.framesPerTick));
        const gateOf = (frames: number) => lane ? lane.gate : Math.max(1, frames);
        if (note.flam) this.events.push({ frame: Math.max(0, frame - flam), channel, pitch, velocity: Math.max(1, Math.round(note.velocity * 0.55)), gate: gateOf(Math.min(flam, length)), choke });
        const repeats = note.ret ?? 1;
        // A retriggered note is split into equal hits; each plays like the note itself.
        for (let hit = 0; hit < repeats; hit++) {
          const at = frame + Math.round(hit * length / repeats);
          const gate = repeats > 1 ? Math.max(1, Math.round(length / repeats)) : length;
          this.events.push({ frame: at, channel, pitch, velocity: note.velocity, gate: gateOf(gate), choke, ...(articulation && hit === 0 ? { articulation } : {}) });
        }
      }
    });
    this.events.sort((a, b) => a.frame - b.frame || a.channel - b.channel || a.pitch - b.pitch);
    this.mixer = new BusMixer(sampleRate, settings, buses, doc.master, barTicks);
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
    this.chase(frame);
  }

  /**
   * Starts the notes that began before `frame` and still sound there, for the frames they have left, ending at `until`
   * at the latest. Without it they would stay silent until their next start (after a seek, or on every loop pass).
   */
  private chase(frame: number, until = Infinity) {
    for (let i = 0; i < this.next; i++) {
      const event = this.events[i], end = event.frame + event.gate;
      if (event.choke >= 0 || end <= frame || event.gate <= this.mixer.sampleRate * 0.05) continue;
      const channel = this.mixer.channels[event.channel];
      // A note that also sounded at the loop end still rings from the pass before: restart it rather than double it.
      if (end > until) channel.release(event.pitch);
      channel.noteOn(event.pitch, event.velocity, Math.min(end, until) - frame);
    }
  }

  protected nextQuantum(): number {
    let song = this.mixer.position - this.offset;
    if (this.looping && (song === this.loopEnd || song >= this.songEnd)) {
      this.offset += song - this.loopStart;
      song = this.loopStart;
      this.next = this.lowerBound(song);
      this.chase(song, this.loopEnd);
    }
    while (this.next < this.events.length && this.events[this.next].frame <= song) {
      const event = this.events[this.next++];
      if (event.choke >= 0) this.mixer.channels[event.choke].silence();
      this.mixer.channels[event.channel].noteOn(event.pitch, event.velocity, event.gate, event.articulation);
    }
    this.mixer.tick = song / this.framesPerTick;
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
  return doc.kind === 'music' ? createSongRenderer(doc, sampleRate, options) : createSfxRenderer(doc, sampleRate, options);
}

/** Renders a finite renderer completely. Blocks the thread; servers slice long renders themselves. */
export function renderAll(renderer: Renderer): { left: Float32Array; right: Float32Array } {
  if (renderer.totalFrames === null) throw new Error('RENDER_ENDLESS: A looping song has no end; render a fixed number of frames instead.');
  const left = new Float32Array(renderer.totalFrames), right = new Float32Array(renderer.totalFrames);
  renderer.process(left, right, renderer.totalFrames);
  return { left, right };
}
