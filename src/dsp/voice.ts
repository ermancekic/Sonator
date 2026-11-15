// Browser-safe. One Voice renders one note of a Patch; a Channel owns the voices of one patch plus its output effects.
// Hot paths use numeric fields and typed arrays only and never allocate.
import { MAX_UNISON } from '../patch.js';
import type { Adsr, Patch, SampleData, Sends, Wave } from '../types.js';
import { Body, Chorus, Drive, OVERSAMPLE_LATENCY, Phaser, Tone, drive } from './effects.js';
import { TAU, cos, dbToGain, exp, midiToHz, mixSeed, pow, sin, tan } from './math.js';

/** Frames per control update. Pitch and filter move in straight lines between updates. */
export const QUANTUM = 32;
const FLOOR = 1e-4; // -80 dB: a releasing voice below this is done
const KILL_SECONDS = 0.005;
const VIBRATO_HZ = 5.5;
const VIBRATO_FADE = 0.15;

const WAVE_ID: Record<Wave, number> = { sine: 0, triangle: 1, saw: 2, square: 3, noise: 4, pink: 5, lfsr: 6, table: 7, sample: 8 };
const LFO_ID = { sine: 0, triangle: 1, square: 2, random: 3 } as const;
const FILTER_ID = { off: 0, lp: 1, hp: 2, bp: 3 } as const;
const NO_TABLE = new Float32Array([0]);
/** A seeded number in [0, 1) for one property of one note. */
const chance = (seed: number, property: number) => mixSeed(seed, property) / 4294967296;

function blep(t: number, dt: number): number {
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}

/** One sample of a tonal wave at phase p (0..1) advancing by inc per frame; the unison copies use it. */
function periodic(wave: number, p: number, inc: number, duty: number, table: Float32Array): number {
  if (wave === 0) return sin(TAU * p);
  if (wave === 1) return 1 - 4 * Math.abs(p - 0.5);
  if (wave === 2) return 2 * p - 1 - blep(p, inc);
  if (wave === 7) return table[Math.floor(p * table.length)];
  let shifted = p + 1 - duty; if (shifted >= 1) shifted -= 1;
  return (p < duty ? 1 : -1) + blep(p, inc) - blep(shifted, inc) - (2 * duty - 1);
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

/** Song-level modulation a channel applies to all of its voices: automated pitch and cutoff offsets in semitones. */
export interface ChannelModulation { pitch: number; cutoff: number }
/** How a note is played: slide in from the previous note, vibrato depth and bend in semitones. */
export interface NoteArticulation { glide?: boolean; vib?: number; bend?: number }

/** The step of a tracker macro of `length` steps at time t of a note held for gateTime seconds. */
function macroStep(seq: Patch['seq'], length: number, t: number, gateTime: number): number {
  if (seq.release >= 0 && t >= gateTime) return Math.min(length - 1, Math.min(seq.release, length - 1) + Math.floor((t - gateTime) * seq.rate));
  const step = Math.floor(t * seq.rate);
  if (step < length) return step;
  if (seq.loop >= 0 && seq.loop < length) return seq.loop + (step - seq.loop) % (length - seq.loop);
  return length - 1;
}

export class Voice {
  active = false;
  /** Fading out because the channel needed its slot. */
  killed = false;
  /** Order of note-ons within the channel; the smallest is the oldest. */
  order = 0;

  private patch!: Patch;
  private mod: ChannelModulation = { pitch: 0, cutoff: 0 };
  private wave1 = 0; private wave2 = 0; private lfoShape = 0; private filterType = 0;
  pitch = 60;
  private amplitude = 1;
  private age = 0;
  private gate = 0;
  // articulation: glide start pitch, start age and length in frames; vibrato and bend depth
  private glideFrom = 60; private glideStart = 0; private glideFrames = 0;
  private vib = 0; private bend = 0;
  // Age at which the bend starts: 0, or the moment a glide continued this voice with a new note.
  private bendStart = 0;
  // amp envelope
  private env = 0; private stage = 0; private attackInc = 0; private decayCoef = 0; private releaseCoef = 0; private sustain = 0;
  // oscillators
  private phase1 = 0; private phase2 = 0; private inc1 = 0; private inc2 = 0; private duty1 = 0.5; private duty2 = 0.5;
  private noise1 = 1; private noise2 = 1;
  private pink1a = 0; private pink1b = 0; private pink1c = 0; private pink2a = 0; private pink2b = 0; private pink2c = 0;
  private lfsr1 = 1; private lfsr2 = 1; private lfsrPhase1 = 0; private lfsrPhase2 = 0; private lfsrOut1 = 1; private lfsrOut2 = 1;
  private table1: Float32Array = NO_TABLE; private table2: Float32Array = NO_TABLE;
  private sample1: SampleData | null = null; private sample2: SampleData | null = null;
  private position1 = 0; private position2 = 0;
  // filter
  private g = 0; private k = 1; private ic1 = 0; private ic2 = 0;
  // lfo
  private lfoRandom = 0; private lfoRandomStep = -1; private lfoSeed = 1;
  private tremolo = 1;
  // unison: copies of the tonal oscillators, each with its own phase and a pitch ratio around the note
  private unison = 1; private unisonGain = 1;
  private readonly unisonRatio = new Float64Array(MAX_UNISON);
  private readonly unisonPhase1 = new Float64Array(MAX_UNISON);
  private readonly unisonPhase2 = new Float64Array(MAX_UNISON);
  // what this note does differently from the last one: semitones of pitch and of cutoff
  private varyPitch = 0; private cutoffOffset = 0;

  constructor(private readonly sampleRate: number) {}

  start(patch: Patch, pitch: number, velocity: number, gateFrames: number, seed: number, order: number, sources: { mod?: ChannelModulation; table1?: Float32Array; table2?: Float32Array; sample1?: SampleData | null; sample2?: SampleData | null; articulation?: NoteArticulation } = {}) {
    const sr = this.sampleRate;
    this.patch = patch;
    this.mod = sources.mod ?? { pitch: 0, cutoff: 0 };
    this.active = true; this.killed = false; this.order = order;
    this.wave1 = WAVE_ID[patch.osc1.wave]; this.wave2 = WAVE_ID[patch.osc2.wave];
    this.lfoShape = LFO_ID[patch.lfo.shape]; this.filterType = FILTER_ID[patch.filter.type];
    this.pitch = pitch;
    this.glideFrom = pitch; this.glideStart = 0; this.glideFrames = 0;
    this.vib = sources.articulation?.vib ?? 0; this.bend = sources.articulation?.bend ?? 0; this.bendStart = 0;
    const v = velocity / 127;
    const { vary, unison } = patch;
    // Every difference between notes comes from the note's seed, so a render stays reproducible.
    this.amplitude = v * Math.sqrt(v) * (vary.level > 0 ? dbToGain(-chance(seed, 11) * vary.level) : 1);
    this.varyPitch = vary.pitch > 0 ? (chance(seed, 12) * 2 - 1) * vary.pitch / 100 : 0;
    // Soft notes are darker by filter.velocity; vary.tone moves the cutoff either way.
    this.cutoffOffset = (vary.tone > 0 ? (chance(seed, 13) * 2 - 1) * vary.tone : 0) - patch.filter.velocity * (1 - v);
    const stretch = vary.time > 0 ? pow(2, (chance(seed, 14) * 2 - 1) * vary.time) : 1;
    this.age = 0;
    this.gate = Math.max(1, gateFrames);
    this.env = 0; this.stage = 0;
    this.attackInc = 1 / (Math.max(patch.amp.attack, 0.001) * sr);
    this.decayCoef = exp(-4.6 / (patch.amp.decay * stretch * sr));
    this.releaseCoef = exp(-6.9 / (patch.amp.release * stretch * sr));
    this.sustain = patch.amp.sustain;
    // Oscillators start at phase 0 unless vary.phase spreads their start; noise is seeded per note.
    this.phase1 = vary.phase > 0 ? chance(seed, 15) * vary.phase : 0;
    this.phase2 = vary.phase > 0 ? chance(seed, 16) * vary.phase : 0;
    this.unison = Math.min(MAX_UNISON, Math.max(1, unison.voices));
    if (this.unison > 1) {
      this.unisonGain = 1 / Math.sqrt(this.unison);
      for (let copy = 0; copy < this.unison; copy++) {
        // Spread evenly from -detune to +detune cents; seeded phases keep the copies from starting as one spike.
        this.unisonRatio[copy] = pow(2, unison.detune * (2 * copy / (this.unison - 1) - 1) / 1200);
        this.unisonPhase1[copy] = chance(seed, 20 + copy);
        this.unisonPhase2[copy] = chance(seed, 40 + copy);
      }
    }
    this.noise1 = (seed | 1) >>> 0; this.noise2 = (mixSeed(seed, 2) | 1) >>> 0;
    this.pink1a = this.pink1b = this.pink1c = this.pink2a = this.pink2b = this.pink2c = 0;
    this.lfsr1 = 1; this.lfsr2 = 1; this.lfsrPhase1 = 0; this.lfsrPhase2 = 0; this.lfsrOut1 = 1; this.lfsrOut2 = 1;
    this.table1 = sources.table1 ?? NO_TABLE; this.table2 = sources.table2 ?? NO_TABLE;
    this.sample1 = sources.sample1 ?? null; this.sample2 = sources.sample2 ?? null;
    this.position1 = 0; this.position2 = 0;
    this.ic1 = 0; this.ic2 = 0;
    this.k = 1 / (0.707 * pow(35, patch.filter.resonance));
    this.lfoSeed = mixSeed(seed, 3); this.lfoRandomStep = -1; this.lfoRandom = 0;
    this.control(0);
    this.inc1 = this.targetInc1; this.inc2 = this.targetInc2; this.g = this.targetG;
    this.duty1 = this.targetDuty1; this.duty2 = this.targetDuty2; this.tremolo = this.targetTremolo;
  }

  /** Starts a slide from `from` (semitones) to the voice's pitch over `frames`; used by glides without a sounding voice. */
  slideFrom(from: number, frames: number) { this.glideFrom = from; this.glideStart = this.age; this.glideFrames = Math.max(1, frames); }

  /** The pitch the voice plays right now, glide included, in semitones. */
  private basePitch(ageFrames: number): number {
    if (this.glideFrames <= 0) return this.pitch;
    const progress = Math.min(1, Math.max(0, (ageFrames - this.glideStart) / this.glideFrames));
    return this.glideFrom + (this.pitch - this.glideFrom) * progress;
  }

  /** Legato: the sounding note glides to a new pitch without restarting its envelope, and is held for gateFrames more. */
  legato(pitch: number, gateFrames: number, glideFrames: number, articulation?: NoteArticulation) {
    this.glideFrom = this.basePitch(this.age);
    this.glideStart = this.age; this.glideFrames = Math.max(1, glideFrames);
    this.pitch = pitch;
    this.gate = this.age + Math.max(1, gateFrames);
    this.vib = articulation?.vib ?? 0; this.bend = articulation?.bend ?? 0; this.bendStart = this.age;
    if (this.stage === 2 && !this.killed) this.stage = 1;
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
    const { lfo, arp, pitchEnv, filter, seq } = patch;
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
    let semis = this.basePitch(ageFrames) + lfo.pitch * lfoValue + this.mod.pitch + this.varyPitch;
    if (this.bend !== 0) semis += this.bend * Math.min(1, Math.max(0, ageFrames - this.bendStart) / Math.max(1, this.gate - this.bendStart));
    if (this.vib > 0) semis += this.vib * Math.min(1, t / VIBRATO_FADE) * sin(TAU * VIBRATO_HZ * t);
    if (pitchEnv.amount !== 0 || pitchEnv.target !== 0) {
      const local = pitchEnv.repeat > 0 ? t % (1 / pitchEnv.repeat) : t;
      if (local < pitchEnv.time) {
        const rest = 1 - local / pitchEnv.time;
        semis += pitchEnv.target + (pitchEnv.amount - pitchEnv.target) * (pitchEnv.curve === 2 ? rest * rest : pow(rest, pitchEnv.curve));
      } else semis += pitchEnv.target;
    }
    if (arp.steps.length) {
      const step = Math.floor(t * arp.rate);
      semis += arp.steps[arp.loop ? step % arp.steps.length : Math.min(step, arp.steps.length - 1)];
    }
    const gateTime = this.gate / sr;
    if (seq.pitch.length) semis += seq.pitch[macroStep(seq, seq.pitch.length, t, gateTime)];
    const nyquist = sr * 0.49;
    this.targetInc1 = Math.min(nyquist, midiToHz(semis + patch.osc1.semi + patch.osc1.detune / 100)) / sr;
    this.targetInc2 = Math.min(nyquist, midiToHz(semis + patch.osc2.semi + patch.osc2.detune / 100)) / sr;
    const dutyOffset = lfo.duty * lfoValue;
    const duty1 = seq.duty.length ? seq.duty[macroStep(seq, seq.duty.length, t, gateTime)] : patch.osc1.duty;
    const duty2 = seq.duty.length ? seq.duty[macroStep(seq, seq.duty.length, t, gateTime)] : patch.osc2.duty;
    this.targetDuty1 = Math.min(0.95, Math.max(0.05, duty1 + dutyOffset));
    this.targetDuty2 = Math.min(0.95, Math.max(0.05, duty2 + dutyOffset));
    this.targetTremolo = (1 - lfo.amp * (0.5 - 0.5 * lfoValue)) * (seq.volume.length ? seq.volume[macroStep(seq, seq.volume.length, t, gateTime)] : 1);
    if (this.filterType !== 0) {
      const filterGate = this.killed ? Math.min(this.gate, ageFrames) / sr : gateTime;
      const envelope = filter.envAmount !== 0 ? adsrLevel(filter.env, t, filterGate) : 0;
      const offset = filter.envAmount * envelope + filter.keyTrack * (semis - 60) + lfo.cutoff * lfoValue + this.mod.cutoff + this.cutoffOffset;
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
    const { wave1, wave2, filterType, k, gate, attackInc, decayCoef, sustain, amplitude, table1, table2, sample1, sample2 } = this;
    const { unison, unisonGain, unisonRatio, unisonPhase1, unisonPhase2 } = this;
    // Osc2 is stacked only as a sounding oscillator; as an FM modulator it stays one clean wave.
    const stack2 = unison > 1 && fm === 0 && (wave2 < 4 || wave2 === 7);
    let { age, env, stage, releaseCoef, phase1, phase2, inc1, inc2, duty1, duty2, g, ic1, ic2, tremolo, position1, position2 } = this;
    let { noise1, noise2, pink1a, pink1b, pink1c, pink2a, pink2b, pink2c, lfsr1, lfsr2, lfsrPhase1, lfsrPhase2, lfsrOut1, lfsrOut2 } = this;
    // A sample advances by its own rate: played at its root note it moves one recorded frame per recorded frame.
    const speed1 = sample1 ? sample1.sampleRate / midiToHz(sample1.root) : 0;
    const speed2 = sample2 ? sample2.sampleRate / midiToHz(sample2.root) : 0;

    for (let i = 0; i < count; i++) {
      if (age === gate && stage < 2) stage = 2;
      if (stage === 0) { env += attackInc; if (env >= 1) { env = 1; stage = 1; } }
      else if (stage === 1) env = sustain + (env - sustain) * decayCoef;
      else { env *= releaseCoef; if (env < FLOOR) { this.active = false; break; } }

      let o2 = 0;
      if (useOsc2) {
        if (stack2) {
          for (let copy = 0; copy < unison; copy++) {
            const inc = inc2 * unisonRatio[copy], p = unisonPhase2[copy];
            o2 += periodic(wave2, p, inc, duty2, table2);
            unisonPhase2[copy] = p + inc >= 1 ? p + inc - 1 : p + inc;
          }
          o2 *= unisonGain;
        } else if (wave2 === 0) o2 = sin(TAU * phase2);
        else if (wave2 === 1) o2 = 1 - 4 * Math.abs(phase2 - 0.5);
        else if (wave2 === 2) o2 = 2 * phase2 - 1 - blep(phase2, inc2);
        else if (wave2 === 3) {
          let shifted = phase2 + 1 - duty2; if (shifted >= 1) shifted -= 1;
          o2 = (phase2 < duty2 ? 1 : -1) + blep(phase2, inc2) - blep(shifted, inc2) - (2 * duty2 - 1);
        } else if (wave2 === 7) o2 = table2[Math.floor(phase2 * table2.length)];
        else if (wave2 === 8) {
          if (sample2) {
            const data = sample2.data;
            if (sample2.loopEnd > sample2.loopStart && position2 >= sample2.loopEnd) position2 -= sample2.loopEnd - sample2.loopStart;
            const index = Math.floor(position2);
            o2 = index + 1 < data.length ? data[index] + (data[index + 1] - data[index]) * (position2 - index) : 0;
            position2 += inc2 * speed2;
          }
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
      if (wave1 === 4 || wave1 === 5 || wave1 === 6) {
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
      } else if (wave1 === 8) {
        o1 = 0;
        if (sample1) {
          const data = sample1.data;
          if (sample1.loopEnd > sample1.loopStart && position1 >= sample1.loopEnd) position1 -= sample1.loopEnd - sample1.loopStart;
          const index = Math.floor(position1);
          o1 = index + 1 < data.length ? data[index] + (data[index + 1] - data[index]) * (position1 - index) : 0;
          position1 += inc1 * speed1;
        }
      } else if (unison > 1) {
        o1 = 0;
        for (let copy = 0; copy < unison; copy++) {
          const inc = inc1 * unisonRatio[copy];
          let p = unisonPhase1[copy];
          unisonPhase1[copy] = p + inc >= 1 ? p + inc - 1 : p + inc;
          if (fm > 0) { p += fm * o2; p -= Math.floor(p); }
          o1 += periodic(wave1, p, inc, duty1, table1);
        }
        o1 *= unisonGain;
      } else {
        let p = phase1;
        if (fm > 0) { p += fm * o2; p -= Math.floor(p); }
        if (wave1 === 0) o1 = sin(TAU * p);
        else if (wave1 === 1) o1 = 1 - 4 * Math.abs(p - 0.5);
        else if (wave1 === 2) o1 = 2 * p - 1 - blep(p, inc1);
        else if (wave1 === 7) o1 = table1[Math.floor(p * table1.length)];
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
    this.position1 = position1; this.position2 = position2;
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
  /** Project samples by ID, for oscillators with wave sample. */
  samples?: Map<string, SampleData>;
}

const tableOf = (values: number[]) => values.length ? Float32Array.from(values) : NO_TABLE;

/** The voices of one patch plus its output section: body, drive, bit reduction, tone, phaser, chorus, gain, pan and sends. */
export class Channel {
  private readonly voices: Voice[];
  private readonly patch: Patch;
  private readonly polyphony: number;
  private readonly seed: number;
  private noteCount = 0;
  private lastPitch: number | null = null;
  private readonly mono = new Float32Array(QUANTUM);
  private readonly wetL = new Float32Array(QUANTUM);
  private readonly wetR = new Float32Array(QUANTUM);
  private readonly chorus: Chorus | null;
  private readonly phaser: Phaser | null;
  private readonly body: Body | null;
  /** The oversampled drive types; the soft drive runs in place without it. */
  private readonly shaper: Drive | null;
  private readonly tone: Tone | null;
  /** Frames the output section rings on after the last voice ended. */
  private readonly tailFrames: number;
  private readonly gainL: number;
  private readonly gainR: number;
  private readonly sendReverb: number;
  private readonly sendDelay: number;
  private readonly crushLevels: number;
  private readonly downsample: number;
  private readonly sources: { mod: ChannelModulation; table1: Float32Array; table2: Float32Array; sample1: SampleData | null; sample2: SampleData | null };
  private holdCount = 0;
  private holdValue = 0;
  /** Frames of effect tail left after the last voice ended. */
  private tail = 0;
  /** Automated pitch and cutoff offsets, set by the song renderer before each block. */
  readonly mod: ChannelModulation = { pitch: 0, cutoff: 0 };
  /** Sum of squares and peak of this channel's output, for per-track statistics. */
  energy = 0;
  peak = 0;

  constructor(private readonly sampleRate: number, settings: ChannelSettings) {
    this.patch = settings.patch;
    this.polyphony = Math.max(1, settings.polyphony);
    this.seed = settings.seed;
    this.voices = Array.from({ length: this.polyphony + 2 }, () => new Voice(sampleRate));
    this.chorus = settings.patch.fx.chorus > 0 ? new Chorus(sampleRate, settings.patch.fx.chorus) : null;
    this.phaser = settings.patch.fx.phaser > 0 ? new Phaser(sampleRate, settings.patch.fx.phaser, settings.patch.fx.phaserRate) : null;
    const { fx, body } = settings.patch;
    this.body = body.mix > 0 ? new Body(sampleRate, body) : null;
    this.shaper = fx.drive > 0 && fx.driveType !== 'soft' ? new Drive(sampleRate, fx.driveType, fx.drive) : null;
    this.tone = fx.tone < 20000 ? new Tone(sampleRate, fx.tone) : null;
    this.tailFrames = Math.max(this.chorus?.tail ?? 0, this.phaser ? Math.ceil(0.01 * sampleRate) : 0, this.body?.tail ?? 0)
      + (this.shaper ? OVERSAMPLE_LATENCY : 0) + (this.tone ? Math.ceil(4 * sampleRate / fx.tone) : 0);
    const gain = dbToGain(settings.patch.gain + settings.gain);
    const angle = (Math.min(1, Math.max(-1, settings.pan)) + 1) * Math.PI / 4;
    // Equal-power pan, scaled so the centre position keeps unity gain per side.
    this.gainL = gain * cos(angle) * Math.SQRT2;
    this.gainR = gain * sin(angle) * Math.SQRT2;
    this.sendReverb = settings.sends.reverb;
    this.sendDelay = settings.sends.delay;
    this.crushLevels = settings.patch.fx.bits < 16 ? 2 ** (settings.patch.fx.bits - 1) : 0;
    this.downsample = settings.patch.fx.downsample;
    const sample = (id: string) => (id && settings.samples?.get(id)) || null;
    this.sources = {
      mod: this.mod, table1: tableOf(settings.patch.osc1.table), table2: tableOf(settings.patch.osc2.table),
      sample1: settings.patch.osc1.wave === 'sample' ? sample(settings.patch.osc1.sample) : null,
      sample2: settings.patch.osc2.wave === 'sample' ? sample(settings.patch.osc2.sample) : null,
    };
  }

  noteOn(pitch: number, velocity: number, gateFrames: number, articulation?: NoteArticulation) {
    const { voices } = this;
    const glideFrames = Math.round(this.patch.glide * this.sampleRate);
    if (articulation?.glide && glideFrames > 0) {
      // A glide continues the most recent sounding note instead of starting a new one.
      let latest: Voice | null = null;
      for (const voice of voices) if (voice.active && !voice.killed && (!latest || voice.order > latest.order)) latest = voice;
      if (latest) { latest.legato(pitch, gateFrames, glideFrames, articulation); this.body?.tune(pitch); this.lastPitch = pitch; return; }
    }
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
    this.body?.tune(pitch);
    voice.start(this.patch, pitch, velocity, gateFrames, mixSeed(this.seed, order), order, articulation ? { ...this.sources, articulation } : this.sources);
    // Nothing sounds any more: the glide starts from the last note played.
    if (articulation?.glide && glideFrames > 0 && this.lastPitch !== null && this.lastPitch !== pitch) voice.slideFrom(this.lastPitch, glideFrames);
    this.lastPitch = pitch;
  }

  /** Fades out everything that sounds (drum choke, seek). */
  silence() { for (const voice of this.voices) voice.kill(); }
  /** Fades out the voices that sound a pitch, so a note restarted at a loop seam does not double. */
  release(pitch: number) { for (const voice of this.voices) if (voice.active && !voice.killed && voice.pitch === pitch) voice.kill(); }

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
    } else if (this.tailFrames > 0) this.tail = this.tailFrames;
    mono.fill(0, 0, count);
    if (sounding) for (const voice of voices) if (voice.active) voice.render(mono, count);

    this.body?.process(mono, count);
    if (this.shaper) this.shaper.process(mono, count);
    else if (this.patch.fx.drive > 0) drive(mono, count, this.patch.fx.drive);
    if (this.crushLevels) { const levels = this.crushLevels; for (let i = 0; i < count; i++) mono[i] = Math.round(mono[i] * levels) / levels; }
    if (this.downsample > 1) {
      let { holdCount, holdValue } = this;
      for (let i = 0; i < count; i++) {
        if (holdCount === 0) { holdValue = mono[i]; holdCount = this.downsample; }
        mono[i] = holdValue; holdCount--;
      }
      this.holdCount = holdCount; this.holdValue = holdValue;
    }
    this.tone?.process(mono, count);
    this.phaser?.process(mono, count);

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
