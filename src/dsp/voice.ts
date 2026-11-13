// Browser-safe. One Voice renders one note of a Patch; a Channel owns the voices of one patch plus its output effects.
// Hot paths use numeric fields and typed arrays only and never allocate.
import type { Adsr, Patch, Sends, Wave } from '../types.js';
import { Chorus, drive } from './effects.js';
import { TAU, cos, dbToGain, exp, midiToHz, mixSeed, pow, sin, tan } from './math.js';

/** Frames per control update. Pitch and filter move in straight lines between updates. */
export const QUANTUM = 32;
const FLOOR = 1e-4; // -80 dB: a releasing voice below this is done
const KILL_SECONDS = 0.005;

const WAVE_ID: Record<Wave, number> = { sine: 0, triangle: 1, saw: 2, square: 3, noise: 4, pink: 5, lfsr: 6 };
const LFO_ID = { sine: 0, triangle: 1, square: 2, random: 3 } as const;
const FILTER_ID = { off: 0, lp: 1, hp: 2, bp: 3 } as const;

function blep(t: number, dt: number): number {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

/** Level of an ADSR at time t (seconds) for a note held for gate seconds. Used at control rate. */
export function adsrLevel(adsr: Adsr, t: number, gate: number): number {
  const at = t < gate ? t : gate;
  const held = at < adsr.attack ? at / adsr.attack : adsr.sustain + (1 - adsr.sustain) * exp(-4.6 * (at - adsr.attack) / adsr.decay);
  return t < gate ? held : held * exp(-6.9 * (t - gate) / adsr.release);
}

/** Seconds until a note held for gate seconds has faded to -60 dB of its full level. */
export function voiceSeconds(amp: Adsr, gate: number): number {
  const floor = 1e-3;
  const attack = Math.max(amp.attack, 0.001);
  if (amp.sustain < floor) {
    // A percussive envelope dies on its own; holding the note longer adds nothing audible.
    const silentAt = attack + amp.decay * Math.log((1 - amp.sustain) / (floor - amp.sustain)) / 4.6;
    if (silentAt < gate) return silentAt;
  }
  const level = gate < attack ? gate / attack : amp.sustain + (1 - amp.sustain) * exp(-4.6 * (gate - attack) / amp.decay);
  return level <= floor ? gate : gate + amp.release * Math.log(level / floor) / 6.9;
}

export class Voice {
  active = false;
  /** Fading out because the channel needed its slot. */
  killed = false;
  /** Order of note-ons within the channel; the smallest is the oldest. */
  order = 0;

  private patch!: Patch;
  private wave1 = 0; private wave2 = 0; private lfoShape = 0; private filterType = 0;
  private pitch = 60;
  private amplitude = 1;
  private age = 0;
  private gate = 0;
  // amp envelope
  private env = 0; private stage = 0; private attackInc = 0; private decayCoef = 0; private releaseCoef = 0; private sustain = 0;
  // oscillators
  private phase1 = 0; private phase2 = 0; private inc1 = 0; private inc2 = 0; private duty1 = 0.5; private duty2 = 0.5;
  private noise1 = 1; private noise2 = 1;
  private pink1a = 0; private pink1b = 0; private pink1c = 0; private pink2a = 0; private pink2b = 0; private pink2c = 0;
  private lfsr1 = 1; private lfsr2 = 1; private lfsrPhase1 = 0; private lfsrPhase2 = 0; private lfsrOut1 = 1; private lfsrOut2 = 1;
  // filter
  private g = 0; private k = 1; private ic1 = 0; private ic2 = 0;
  // lfo
  private lfoRandom = 0; private lfoRandomStep = -1; private lfoSeed = 1;
  private tremolo = 1;

  constructor(private readonly sampleRate: number) {}

  start(patch: Patch, pitch: number, velocity: number, gateFrames: number, seed: number, order: number) {
    const sr = this.sampleRate;
    this.patch = patch;
    this.active = true; this.killed = false; this.order = order;
    this.wave1 = WAVE_ID[patch.osc1.wave]; this.wave2 = WAVE_ID[patch.osc2.wave];
    this.lfoShape = LFO_ID[patch.lfo.shape]; this.filterType = FILTER_ID[patch.filter.type];
    this.pitch = pitch;
    const v = velocity / 127;
    this.amplitude = v * Math.sqrt(v);
    this.age = 0;
    this.gate = Math.max(1, gateFrames);
    this.env = 0; this.stage = 0;
    this.attackInc = 1 / (Math.max(patch.amp.attack, 0.001) * sr);
    this.decayCoef = exp(-4.6 / (patch.amp.decay * sr));
    this.releaseCoef = exp(-6.9 / (patch.amp.release * sr));
    this.sustain = patch.amp.sustain;
    // Fixed start phases keep renders reproducible; noise is seeded per note.
    this.phase1 = 0; this.phase2 = 0;
    this.noise1 = (seed | 1) >>> 0; this.noise2 = (mixSeed(seed, 2) | 1) >>> 0;
    this.pink1a = this.pink1b = this.pink1c = this.pink2a = this.pink2b = this.pink2c = 0;
    this.lfsr1 = 1; this.lfsr2 = 1; this.lfsrPhase1 = 0; this.lfsrPhase2 = 0; this.lfsrOut1 = 1; this.lfsrOut2 = 1;
    this.ic1 = 0; this.ic2 = 0;
    this.k = 1 / (0.707 * pow(35, patch.filter.resonance));
    this.lfoSeed = mixSeed(seed, 3); this.lfoRandomStep = -1; this.lfoRandom = 0;
    this.control(0);
    this.inc1 = this.targetInc1; this.inc2 = this.targetInc2; this.g = this.targetG;
    this.duty1 = this.targetDuty1; this.duty2 = this.targetDuty2; this.tremolo = this.targetTremolo;
  }

  /** Fast fade-out, used when a newer note takes the slot or a drum chokes another. */
  kill() {
    if (!this.active || this.killed) return;
    this.killed = true;
    this.stage = 2;
    this.releaseCoef = exp(-6.9 / (KILL_SECONDS * this.sampleRate));
  }

  private targetInc1 = 0; private targetInc2 = 0; private targetG = 0; private targetDuty1 = 0.5; private targetDuty2 = 0.5; private targetTremolo = 1;

  /** Computes where pitch, filter, pulse width and tremolo stand at the given voice age. */
  private control(ageFrames: number) {
    const { patch } = this; const sr = this.sampleRate;
    const t = ageFrames / sr;
    const { lfo, arp, pitchEnv, filter } = patch;
    // LFO
    let lfoValue = 0;
    if (lfo.pitch !== 0 || lfo.amp !== 0 || lfo.cutoff !== 0 || lfo.duty !== 0) {
      const lfoTime = t - lfo.delay;
      if (lfoTime > 0) {
        const cycles = lfoTime * lfo.rate;
        const phase = cycles - Math.floor(cycles);
        if (this.lfoShape === 0) lfoValue = sin(TAU * phase);
        else if (this.lfoShape === 1) lfoValue = 1 - 4 * Math.abs(phase - 0.5);
        else if (this.lfoShape === 2) lfoValue = phase < 0.5 ? 1 : -1;
        else {
          const step = Math.floor(cycles);
          if (step !== this.lfoRandomStep) { this.lfoRandomStep = step; this.lfoRandom = (mixSeed(this.lfoSeed, step) / 2147483648) - 1; }
          lfoValue = this.lfoRandom;
        }
        const fade = lfo.delay > 0 ? Math.min(1, lfoTime / Math.max(0.05, lfo.delay * 0.5)) : 1;
        lfoValue *= fade;
      }
    }
    // Pitch in semitones
    let semis = this.pitch + lfo.pitch * lfoValue;
    if (pitchEnv.amount !== 0 && t < pitchEnv.time) { const rest = 1 - t / pitchEnv.time; semis += pitchEnv.amount * rest * rest; }
    if (arp.steps.length) {
      const step = Math.floor(t * arp.rate);
      semis += arp.steps[arp.loop ? step % arp.steps.length : Math.min(step, arp.steps.length - 1)];
    }
    const nyquist = sr * 0.49;
    this.targetInc1 = Math.min(nyquist, midiToHz(semis + patch.osc1.semi + patch.osc1.detune / 100)) / sr;
    this.targetInc2 = Math.min(nyquist, midiToHz(semis + patch.osc2.semi + patch.osc2.detune / 100)) / sr;
    const dutyOffset = lfo.duty * lfoValue;
    this.targetDuty1 = Math.min(0.95, Math.max(0.05, patch.osc1.duty + dutyOffset));
    this.targetDuty2 = Math.min(0.95, Math.max(0.05, patch.osc2.duty + dutyOffset));
    this.targetTremolo = 1 - lfo.amp * (0.5 - 0.5 * lfoValue);
    if (this.filterType !== 0) {
      const gateTime = this.killed ? Math.min(this.gate, ageFrames) / sr : this.gate / sr;
      const envelope = filter.envAmount !== 0 ? adsrLevel(filter.env, t, gateTime) : 0;
      const offset = filter.envAmount * envelope + filter.keyTrack * (semis - 60) + lfo.cutoff * lfoValue;
      const cutoff = Math.min(sr * 0.45, Math.max(20, filter.cutoff * pow(2, offset / 12)));
      this.targetG = tan(Math.PI * cutoff / sr);
    }
  }

  /** Adds count mono samples to out[0..count). count is at most QUANTUM. */
  render(out: Float32Array, count: number) {
    const { patch } = this;
    this.control(this.age + count);
    const step = 1 / count;
    const dInc1 = (this.targetInc1 - this.inc1) * step, dInc2 = (this.targetInc2 - this.inc2) * step;
    const dDuty1 = (this.targetDuty1 - this.duty1) * step, dDuty2 = (this.targetDuty2 - this.duty2) * step;
    const dG = (this.targetG - this.g) * step, dTremolo = (this.targetTremolo - this.tremolo) * step;
    const level1 = patch.osc1.level, level2 = patch.osc2.level;
    const fm = patch.fm / TAU;
    const useOsc2 = level2 > 0 || fm > 0;
    const { wave1, wave2, filterType, k, gate, attackInc, decayCoef, sustain, amplitude } = this;
    let { age, env, stage, releaseCoef, phase1, phase2, inc1, inc2, duty1, duty2, g, ic1, ic2, tremolo } = this;
    let { noise1, noise2, pink1a, pink1b, pink1c, pink2a, pink2b, pink2c, lfsr1, lfsr2, lfsrPhase1, lfsrPhase2, lfsrOut1, lfsrOut2 } = this;

    for (let i = 0; i < count; i++) {
      if (age === gate && stage < 2) stage = 2;
      if (stage === 0) { env += attackInc; if (env >= 1) { env = 1; stage = 1; } }
      else if (stage === 1) env = sustain + (env - sustain) * decayCoef;
      else { env *= releaseCoef; if (env < FLOOR) { this.active = false; break; } }

      let o2 = 0;
      if (useOsc2) {
        if (wave2 === 0) o2 = sin(TAU * phase2);
        else if (wave2 === 1) o2 = 1 - 4 * Math.abs(phase2 - 0.5);
        else if (wave2 === 2) o2 = 2 * phase2 - 1 - blep(phase2, inc2);
        else if (wave2 === 3) {
          let shifted = phase2 + 1 - duty2; if (shifted >= 1) shifted -= 1;
          o2 = (phase2 < duty2 ? 1 : -1) + blep(phase2, inc2) - blep(shifted, inc2) - (2 * duty2 - 1);
        } else if (wave2 === 6) {
          lfsrPhase2 += inc2 * 16;
          while (lfsrPhase2 >= 1) { lfsrPhase2 -= 1; const bit = (lfsr2 ^ (lfsr2 >> 1)) & 1; lfsr2 = (lfsr2 >> 1) | (bit << 14); lfsrOut2 = lfsr2 & 1 ? 1 : -1; }
          o2 = lfsrOut2;
        } else {
          noise2 ^= noise2 << 13; noise2 ^= noise2 >>> 17; noise2 ^= noise2 << 5;
          const white = (noise2 >>> 0) / 2147483648 - 1;
          if (wave2 === 4) o2 = white;
          else {
            pink2a = 0.99765 * pink2a + white * 0.0990460; pink2b = 0.96300 * pink2b + white * 0.2965164; pink2c = 0.57000 * pink2c + white * 1.0526913;
            o2 = (pink2a + pink2b + pink2c + white * 0.1848) * 0.22;
          }
        }
        phase2 += inc2; if (phase2 >= 1) phase2 -= 1;
      }

      let o1: number;
      if (wave1 >= 4) {
        if (wave1 === 6) {
          lfsrPhase1 += inc1 * 16;
          while (lfsrPhase1 >= 1) { lfsrPhase1 -= 1; const bit = (lfsr1 ^ (lfsr1 >> 1)) & 1; lfsr1 = (lfsr1 >> 1) | (bit << 14); lfsrOut1 = lfsr1 & 1 ? 1 : -1; }
          o1 = lfsrOut1;
        } else {
          noise1 ^= noise1 << 13; noise1 ^= noise1 >>> 17; noise1 ^= noise1 << 5;
          const white = (noise1 >>> 0) / 2147483648 - 1;
          if (wave1 === 4) o1 = white;
          else {
            pink1a = 0.99765 * pink1a + white * 0.0990460; pink1b = 0.96300 * pink1b + white * 0.2965164; pink1c = 0.57000 * pink1c + white * 1.0526913;
            o1 = (pink1a + pink1b + pink1c + white * 0.1848) * 0.22;
          }
        }
      } else {
        let p = phase1;
        if (fm > 0) { p += fm * o2; p -= Math.floor(p); }
        if (wave1 === 0) o1 = sin(TAU * p);
        else if (wave1 === 1) o1 = 1 - 4 * Math.abs(p - 0.5);
        else if (wave1 === 2) o1 = 2 * p - 1 - blep(p, inc1);
        else {
          let shifted = p + 1 - duty1; if (shifted >= 1) shifted -= 1;
          o1 = (p < duty1 ? 1 : -1) + blep(p, inc1) - blep(shifted, inc1) - (2 * duty1 - 1);
        }
      }
      phase1 += inc1; if (phase1 >= 1) phase1 -= 1;

      let sample = o1 * level1 + o2 * level2;
      if (filterType !== 0) {
        const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
        const v3 = sample - ic2;
        const v1 = a1 * ic1 + a2 * v3;
        const v2 = ic2 + a2 * ic1 + a3 * v3;
        ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
        sample = filterType === 1 ? v2 : filterType === 2 ? sample - k * v1 - v2 : k * v1;
        g += dG;
      }
      out[i] += sample * env * tremolo * amplitude;

      inc1 += dInc1; inc2 += dInc2; duty1 += dDuty1; duty2 += dDuty2; tremolo += dTremolo;
      age++;
    }

    this.age = age; this.env = env; this.stage = stage; this.releaseCoef = releaseCoef;
    this.phase1 = phase1; this.phase2 = phase2; this.ic1 = ic1; this.ic2 = ic2;
    // Land exactly on the targets so rounding never accumulates across quanta.
    this.inc1 = this.targetInc1; this.inc2 = this.targetInc2; this.duty1 = this.targetDuty1; this.duty2 = this.targetDuty2;
    this.g = this.targetG; this.tremolo = this.targetTremolo;
    this.noise1 = noise1; this.noise2 = noise2;
    this.pink1a = pink1a; this.pink1b = pink1b; this.pink1c = pink1c; this.pink2a = pink2a; this.pink2b = pink2b; this.pink2c = pink2c;
    this.lfsr1 = lfsr1; this.lfsr2 = lfsr2; this.lfsrPhase1 = lfsrPhase1; this.lfsrPhase2 = lfsrPhase2; this.lfsrOut1 = lfsrOut1; this.lfsrOut2 = lfsrOut2;
  }
}

export interface ChannelSettings {
  patch: Patch;
  /** Simultaneous notes; a newer note fades out the oldest one beyond this. */
  polyphony: number;
  /** dB, on top of patch.gain */
  gain: number;
  pan: number;
  sends: Sends;
  seed: number;
}

/** The voices of one patch plus its output section: drive, bit reduction, chorus, gain, pan and sends. */
export class Channel {
  private readonly voices: Voice[];
  private readonly patch: Patch;
  private readonly polyphony: number;
  private readonly seed: number;
  private noteCount = 0;
  private readonly mono = new Float32Array(QUANTUM);
  private readonly wetL = new Float32Array(QUANTUM);
  private readonly wetR = new Float32Array(QUANTUM);
  private readonly chorus: Chorus | null;
  private readonly gainL: number;
  private readonly gainR: number;
  private readonly sendReverb: number;
  private readonly sendDelay: number;
  private readonly crushLevels: number;
  private readonly downsample: number;
  private holdCount = 0;
  private holdValue = 0;
  /** Frames of effect tail left after the last voice ended. */
  private tail = 0;
  /** Sum of squares and peak of this channel's output, for per-track statistics. */
  energy = 0;
  peak = 0;

  constructor(private readonly sampleRate: number, settings: ChannelSettings) {
    this.patch = settings.patch;
    this.polyphony = Math.max(1, settings.polyphony);
    this.seed = settings.seed;
    this.voices = Array.from({ length: this.polyphony + 2 }, () => new Voice(sampleRate));
    this.chorus = settings.patch.fx.chorus > 0 ? new Chorus(sampleRate, settings.patch.fx.chorus) : null;
    const gain = dbToGain(settings.patch.gain + settings.gain);
    const angle = (Math.min(1, Math.max(-1, settings.pan)) + 1) * Math.PI / 4;
    // Equal-power pan, scaled so the centre position keeps unity gain per side.
    this.gainL = gain * cos(angle) * Math.SQRT2;
    this.gainR = gain * sin(angle) * Math.SQRT2;
    this.sendReverb = settings.sends.reverb;
    this.sendDelay = settings.sends.delay;
    this.crushLevels = settings.patch.fx.bits < 16 ? 2 ** (settings.patch.fx.bits - 1) : 0;
    this.downsample = settings.patch.fx.downsample;
  }

  noteOn(pitch: number, velocity: number, gateFrames: number) {
    const { voices } = this;
    let sounding = 0; let oldest: Voice | null = null; let free: Voice | null = null; let oldestKilled: Voice | null = null;
    for (const voice of voices) {
      if (!voice.active) { free ??= voice; continue; }
      if (voice.killed) { if (!oldestKilled || voice.order < oldestKilled.order) oldestKilled = voice; continue; }
      sounding++;
      if (!oldest || voice.order < oldest.order) oldest = voice;
    }
    if (sounding >= this.polyphony && oldest) oldest.kill();
    const voice = free ?? oldestKilled ?? oldest!;
    const order = ++this.noteCount;
    voice.start(this.patch, pitch, velocity, gateFrames, mixSeed(this.seed, order), order);
  }

  /** Fades out everything that sounds (drum choke, seek). */
  silence() { for (const voice of this.voices) voice.kill(); }

  get busy(): boolean {
    if (this.tail > 0) return true;
    for (const voice of this.voices) if (voice.active) return true;
    return false;
  }

  /** Adds count frames to the mix and send buses. count is at most QUANTUM. */
  render(mixL: Float32Array, mixR: Float32Array, reverbBus: Float32Array, delayBus: Float32Array, count: number) {
    const { mono, voices } = this;
    let sounding = false;
    for (const voice of voices) if (voice.active) { sounding = true; break; }
    if (!sounding) {
      if (this.tail <= 0) return;
      this.tail -= count;
    } else if (this.chorus) this.tail = this.chorus.tail;
    mono.fill(0, 0, count);
    if (sounding) for (const voice of voices) if (voice.active) voice.render(mono, count);

    if (this.patch.fx.drive > 0) drive(mono, count, this.patch.fx.drive);
    if (this.crushLevels) { const levels = this.crushLevels; for (let i = 0; i < count; i++) mono[i] = Math.round(mono[i] * levels) / levels; }
    if (this.downsample > 1) {
      let { holdCount, holdValue } = this;
      for (let i = 0; i < count; i++) {
        if (holdCount === 0) { holdValue = mono[i]; holdCount = this.downsample; }
        mono[i] = holdValue; holdCount--;
      }
      this.holdCount = holdCount; this.holdValue = holdValue;
    }

    const { gainL, gainR, sendReverb, sendDelay } = this;
    let energy = 0, peak = this.peak;
    if (this.chorus) {
      const { wetL, wetR } = this;
      this.chorus.process(mono, wetL, wetR, count);
      for (let i = 0; i < count; i++) {
        const l = wetL[i] * gainL, r = wetR[i] * gainR;
        mixL[i] += l; mixR[i] += r;
        const sum = (l + r) * 0.5;
        if (sendReverb > 0) reverbBus[i] += sum * sendReverb;
        if (sendDelay > 0) delayBus[i] += sum * sendDelay;
        energy += l * l + r * r;
        const a = Math.abs(l) > Math.abs(r) ? Math.abs(l) : Math.abs(r); if (a > peak) peak = a;
      }
    } else {
      for (let i = 0; i < count; i++) {
        const x = mono[i]; const l = x * gainL, r = x * gainR;
        mixL[i] += l; mixR[i] += r;
        const sum = (l + r) * 0.5;
        if (sendReverb > 0) reverbBus[i] += sum * sendReverb;
        if (sendDelay > 0) delayBus[i] += sum * sendDelay;
        energy += l * l + r * r;
        const a = Math.abs(l) > Math.abs(r) ? Math.abs(l) : Math.abs(r); if (a > peak) peak = a;
      }
    }
    this.energy += energy; this.peak = peak;
  }
}
