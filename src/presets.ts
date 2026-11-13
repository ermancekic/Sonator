// Browser-safe. Built-in sound profiles, instruments, drum kits and the seeded sound-effect generators.
import { createRng, mixSeed } from './dsp/math.js';
import { makePatch, mutatePatch } from './patch.js';
import type { DrumKit, Master, Patch, PresetCatalog, PresetInfo, ProfilePreset, SfxCategory, SfxLayer, SoundProfile } from './types.js';

export const DEFAULT_MASTER: Master = {
  gain: 0,
  reverb: { size: 0.5, damp: 0.5, level: 0.35 },
  delay: { time: 0.25, feedback: 0.35, level: 0.3 },
  limiter: true,
};

// ---------------------------------------------------------------------------------------------------------------------
// Sound profiles
// ---------------------------------------------------------------------------------------------------------------------

const profile = (preset: ProfilePreset, overrides: Partial<SoundProfile>): SoundProfile => ({
  preset, sampleRate: 44100,
  loudness: { musicLufs: -16, sfxPeakDb: -3 },
  defaults: { bpm: 120, key: { tonic: 'C', scale: 'major' }, timeSignature: [4, 4] },
  constraints: { locked: false },
  bank: [],
  direction: '',
  ...overrides,
});
export const PROFILE_PRESETS: Record<ProfilePreset, SoundProfile> = {
  'chiptune-8bit': profile('chiptune-8bit', {
    defaults: { bpm: 140, key: { tonic: 'C', scale: 'major' }, timeSignature: [4, 4] },
    constraints: { allowedWaves: ['square', 'triangle', 'lfsr', 'noise'], maxTracks: 4, locked: false },
    direction: 'NES-era chiptune: two pulse voices, a triangle bass and one noise channel. Short, bright, immediate; no reverb.',
  }),
  'chiptune-16bit': profile('chiptune-16bit', {
    defaults: { bpm: 128, key: { tonic: 'A', scale: 'minor' }, timeSignature: [4, 4] },
    constraints: { maxTracks: 8, locked: false },
    direction: '16-bit console sound: richer waveforms, FM bells and basses, light chorus and a little reverb.',
  }),
  synthwave: profile('synthwave', {
    loudness: { musicLufs: -14, sfxPeakDb: -3 },
    defaults: { bpm: 100, key: { tonic: 'A', scale: 'minor' }, timeSignature: [4, 4] },
    direction: 'Retro-futuristic synthwave: detuned saw leads, plucked basses, wide pads, gated drums, generous reverb and delay.',
  }),
  lofi: profile('lofi', {
    loudness: { musicLufs: -18, sfxPeakDb: -6 },
    defaults: { bpm: 80, key: { tonic: 'D', scale: 'dorian' }, timeSignature: [4, 4] },
    direction: 'Lo-fi and cosy: soft electric piano, round bass, dusty drums with swing, reduced highs.',
  }),
  custom: profile('custom', {}),
};

// ---------------------------------------------------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------------------------------------------------

export interface InstrumentPreset extends PresetInfo { patch: Patch }
const instrument = (name: string, group: string, description: string, overrides: Parameters<typeof makePatch>[0]): InstrumentPreset =>
  ({ name, group, description, patch: makePatch(overrides) });

export const INSTRUMENTS: InstrumentPreset[] = [
  // chip
  instrument('chip-lead', 'chip', 'Plain 50% square lead, the classic 8-bit melody voice.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.5 }, amp: { attack: 0.002, decay: 0.08, sustain: 0.75, release: 0.06 }, gain: -10,
  }),
  instrument('chip-pulse-25', 'chip', '25% pulse: thinner and more nasal than the square, good for a second melody or harmony voice.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.25 }, amp: { attack: 0.002, decay: 0.08, sustain: 0.7, release: 0.06 }, gain: -9,
  }),
  instrument('chip-pulse-12', 'chip', '12.5% pulse: reedy and bright, cuts through as a lead or for fast arpeggios.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.125 }, amp: { attack: 0.002, decay: 0.06, sustain: 0.7, release: 0.05 }, gain: -8,
  }),
  instrument('chip-triangle', 'chip', 'Triangle wave for chiptune bass lines and soft flute-like melodies.', {
    osc1: { wave: 'triangle', level: 1 }, amp: { attack: 0.002, decay: 0.05, sustain: 1, release: 0.04 }, gain: -6,
  }),
  instrument('chip-arp', 'chip', 'Square that cycles a major triad very fast: one note sounds like a chord.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.25 }, arp: { steps: [0, 4, 7], rate: 30, loop: true },
    amp: { attack: 0.002, decay: 0.1, sustain: 0.7, release: 0.08 }, gain: -10,
  }),
  instrument('chip-pwm', 'chip', 'Pulse with a slowly moving width: animated, slightly chorused chip lead.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.3 }, lfo: { shape: 'triangle', rate: 1.2, duty: 0.2 },
    amp: { attack: 0.004, decay: 0.1, sustain: 0.75, release: 0.1 }, gain: -10,
  }),
  // leads
  instrument('saw-lead', 'lead', 'Two detuned saws through a low-pass: full, bright synth lead.', {
    osc1: { wave: 'saw', level: 0.6, detune: -7 }, osc2: { wave: 'saw', level: 0.6, detune: 7 },
    filter: { type: 'lp', cutoff: 3200, resonance: 0.2, envAmount: 18, keyTrack: 0.4, env: { attack: 0.005, decay: 0.25, sustain: 0.4, release: 0.2 } },
    amp: { attack: 0.005, decay: 0.2, sustain: 0.8, release: 0.15 }, fx: { chorus: 0.25 }, gain: -12,
  }),
  instrument('soft-lead', 'lead', 'Sine plus triangle with delayed vibrato: gentle whistle-like lead.', {
    osc1: { wave: 'sine', level: 0.7 }, osc2: { wave: 'triangle', level: 0.3 },
    lfo: { shape: 'sine', rate: 5.5, delay: 0.25, pitch: 0.25 }, amp: { attack: 0.02, decay: 0.2, sustain: 0.8, release: 0.2 }, gain: -8,
  }),
  instrument('pluck', 'lead', 'Saw with a fast closing filter: short plucked note for arpeggios and melodies.', {
    osc1: { wave: 'saw', level: 0.8 },
    filter: { type: 'lp', cutoff: 900, resonance: 0.25, envAmount: 42, keyTrack: 0.5, env: { attack: 0.001, decay: 0.14, sustain: 0, release: 0.12 } },
    amp: { attack: 0.001, decay: 0.3, sustain: 0, release: 0.2 }, gain: -8,
  }),
  // bass
  instrument('sub-bass', 'bass', 'Pure sine sub bass; carries the low end without masking anything.', {
    osc1: { wave: 'sine', level: 1 }, amp: { attack: 0.004, decay: 0.1, sustain: 0.9, release: 0.08 }, gain: -6,
  }),
  instrument('square-bass', 'bass', 'Filtered square bass with a little punch at the start.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.5 },
    filter: { type: 'lp', cutoff: 500, resonance: 0.15, envAmount: 24, keyTrack: 0.3, env: { attack: 0.001, decay: 0.12, sustain: 0.2, release: 0.1 } },
    amp: { attack: 0.002, decay: 0.15, sustain: 0.8, release: 0.08 }, gain: -9,
  }),
  instrument('acid-bass', 'bass', 'Saw through a resonant filter that snaps shut: squelchy acid bass line.', {
    osc1: { wave: 'saw', level: 0.9 },
    filter: { type: 'lp', cutoff: 320, resonance: 0.7, envAmount: 40, keyTrack: 0.2, env: { attack: 0.001, decay: 0.18, sustain: 0.05, release: 0.1 } },
    amp: { attack: 0.002, decay: 0.2, sustain: 0.6, release: 0.06 }, fx: { drive: 0.25 }, gain: -12,
  }),
  instrument('fm-bass', 'bass', 'FM bass: round body with a hard, metallic attack.', {
    osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 12 }, fm: 2.2,
    amp: { attack: 0.001, decay: 0.25, sustain: 0.5, release: 0.08 }, gain: -8,
  }),
  // keys
  instrument('e-piano', 'keys', 'FM electric piano: soft bell attack over a warm tone.', {
    osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 24 }, fm: 0.9,
    amp: { attack: 0.002, decay: 0.9, sustain: 0.25, release: 0.3 }, fx: { chorus: 0.2 }, gain: -8,
  }),
  instrument('bell', 'keys', 'Inharmonic FM bell with a long ring; for sparkles, pickups and melodies on top.', {
    osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 19, detune: 14 }, fm: 3,
    amp: { attack: 0.001, decay: 1.4, sustain: 0, release: 1.0 }, gain: -10,
  }),
  instrument('organ', 'keys', 'Two sines an octave apart: steady, hollow organ tone.', {
    osc1: { wave: 'sine', level: 0.8 }, osc2: { wave: 'sine', level: 0.5, semi: 12 },
    amp: { attack: 0.006, decay: 0.05, sustain: 1, release: 0.06 }, fx: { chorus: 0.3 }, gain: -10,
  }),
  instrument('marimba', 'keys', 'Short mellow mallet: triangle with a quick decay.', {
    osc1: { wave: 'triangle', level: 0.9 }, osc2: { wave: 'sine', level: 0.3, semi: 24 },
    amp: { attack: 0.001, decay: 0.28, sustain: 0, release: 0.2 }, gain: -6,
  }),
  // pads
  instrument('warm-pad', 'pad', 'Slow detuned saws under a low-pass with chorus: wide, warm background pad.', {
    osc1: { wave: 'saw', level: 0.5, detune: -9 }, osc2: { wave: 'saw', level: 0.5, detune: 9 },
    filter: { type: 'lp', cutoff: 1400, resonance: 0.1, envAmount: 10, keyTrack: 0.3, env: { attack: 0.6, decay: 1, sustain: 0.6, release: 0.8 } },
    amp: { attack: 0.5, decay: 0.5, sustain: 0.85, release: 0.9 }, fx: { chorus: 0.6 }, gain: -16,
  }),
  instrument('string-pad', 'pad', 'Brighter saw ensemble with slow vibrato, like synth strings.', {
    osc1: { wave: 'saw', level: 0.5, detune: -12 }, osc2: { wave: 'saw', level: 0.5, semi: 12, detune: 8 },
    filter: { type: 'lp', cutoff: 3000, resonance: 0.05, keyTrack: 0.4 },
    lfo: { shape: 'sine', rate: 4.5, delay: 0.4, pitch: 0.12 }, amp: { attack: 0.25, decay: 0.4, sustain: 0.85, release: 0.6 }, fx: { chorus: 0.5 }, gain: -16,
  }),
  instrument('glass-pad', 'pad', 'Triangle and sine with chorus: clear, glassy pad that leaves room for a lead.', {
    osc1: { wave: 'triangle', level: 0.7 }, osc2: { wave: 'sine', level: 0.4, semi: 12, detune: 6 },
    amp: { attack: 0.3, decay: 0.6, sustain: 0.7, release: 1.0 }, fx: { chorus: 0.7 }, gain: -10,
  }),
  // fx
  instrument('noise-sweep', 'fx', 'Filtered noise that opens up over the note: riser and whoosh for transitions.', {
    osc1: { wave: 'noise', level: 0.8 },
    filter: { type: 'bp', cutoff: 400, resonance: 0.35, envAmount: 48, env: { attack: 1.5, decay: 0.3, sustain: 1, release: 0.3 } },
    amp: { attack: 1.2, decay: 0.2, sustain: 1, release: 0.25 }, gain: -12,
  }),
];

export interface KitPreset extends PresetInfo { kit: DrumKit }
interface LaneSpec { id: string; name: string; midi: number; pitch: number; length: number; gain?: number; pan?: number; choke?: string; patch: Parameters<typeof makePatch>[0] }
const kit = (name: string, description: string, lanes: LaneSpec[]): KitPreset => ({
  name, group: 'drums', description,
  kit: { lanes: lanes.map(({ patch, gain, pan, choke, ...lane }) => ({ ...lane, patch: makePatch(patch), gain: gain ?? 0, pan: pan ?? 0, ...(choke ? { choke } : {}) })) },
});
const hit = (decay: number, release = decay * 0.5) => ({ attack: 0, decay, sustain: 0, release });
/** Lane IDs and General MIDI keys are the same in every kit, so patterns survive a kit change. */
export const DRUM_KITS: KitPreset[] = [
  kit('electro', 'Drum-machine kit in the style of classic analogue boxes: round sine kick, noisy snare, crisp hats.', [
    { id: 'kick', name: 'Kick', midi: 36, pitch: 33, length: 0.08, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 30, time: 0.07 }, amp: hit(0.32, 0.1), fx: { drive: 0.25 }, gain: -3 } },
    { id: 'snare', name: 'Snare', midi: 38, pitch: 52, length: 0.05, patch: { osc1: { wave: 'triangle', level: 0.6 }, osc2: { wave: 'noise', level: 0.8 }, pitchEnv: { amount: 8, time: 0.04 }, filter: { type: 'hp', cutoff: 160 }, amp: hit(0.16, 0.08), gain: -6 } },
    { id: 'clap', name: 'Clap', midi: 39, pitch: 60, length: 0.04, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 1300, resonance: 0.35 }, amp: { attack: 0.002, decay: 0.14, sustain: 0, release: 0.1 }, gain: -2 } },
    { id: 'rim', name: 'Rimshot', midi: 37, pitch: 78, length: 0.02, patch: { osc1: { wave: 'square', level: 0.8 }, filter: { type: 'bp', cutoff: 1800, resonance: 0.3 }, amp: hit(0.025, 0.02), gain: -6 } },
    { id: 'hat', name: 'Closed hat', midi: 42, pitch: 60, length: 0.02, choke: 'openhat', patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 7500 }, amp: hit(0.035, 0.02), gain: -9 } },
    { id: 'openhat', name: 'Open hat', midi: 46, pitch: 60, length: 0.12, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 6500 }, amp: hit(0.28, 0.12), gain: -10 } },
    { id: 'tom-low', name: 'Low tom', midi: 45, pitch: 43, length: 0.08, pan: -0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 10, time: 0.1 }, amp: hit(0.28, 0.12), gain: -5 } },
    { id: 'tom-mid', name: 'Mid tom', midi: 47, pitch: 48, length: 0.08, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 10, time: 0.1 }, amp: hit(0.25, 0.12), gain: -5 } },
    { id: 'tom-high', name: 'High tom', midi: 50, pitch: 53, length: 0.08, pan: 0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 10, time: 0.09 }, amp: hit(0.22, 0.1), gain: -5 } },
    { id: 'crash', name: 'Crash', midi: 49, pitch: 100, length: 0.3, patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'lfsr', level: 0.3 }, filter: { type: 'hp', cutoff: 4500 }, amp: hit(1.3, 0.6), gain: -11 } },
    { id: 'ride', name: 'Ride', midi: 51, pitch: 96, length: 0.1, patch: { osc1: { wave: 'lfsr', level: 0.6 }, osc2: { wave: 'noise', level: 0.3 }, filter: { type: 'hp', cutoff: 5500 }, amp: hit(0.5, 0.25), gain: -12 } },
    { id: 'cowbell', name: 'Cowbell', midi: 56, pitch: 75, length: 0.05, patch: { osc1: { wave: 'square', level: 0.7 }, osc2: { wave: 'square', level: 0.6, semi: 7 }, filter: { type: 'bp', cutoff: 2000, resonance: 0.3 }, amp: hit(0.18, 0.08), gain: -8 } },
    { id: 'shaker', name: 'Shaker', midi: 70, pitch: 60, length: 0.03, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 5000 }, amp: { attack: 0.012, decay: 0.06, sustain: 0, release: 0.03 }, gain: -11 } },
  ]),
  kit('chip', '8-bit console kit: triangle kick and toms, everything else from the pitched noise channel.', [
    { id: 'kick', name: 'Kick', midi: 36, pitch: 36, length: 0.05, patch: { osc1: { wave: 'triangle', level: 1 }, pitchEnv: { amount: 24, time: 0.06 }, amp: hit(0.12, 0.05), gain: -2 } },
    { id: 'snare', name: 'Snare', midi: 38, pitch: 72, length: 0.04, patch: { osc1: { wave: 'lfsr', level: 0.9 }, amp: hit(0.1, 0.05), gain: -7 } },
    { id: 'clap', name: 'Clap', midi: 39, pitch: 84, length: 0.03, patch: { osc1: { wave: 'noise', level: 0.9 }, amp: hit(0.07, 0.04), gain: -8 } },
    { id: 'rim', name: 'Rimshot', midi: 37, pitch: 84, length: 0.015, patch: { osc1: { wave: 'square', level: 0.8, duty: 0.125 }, amp: hit(0.02, 0.015), gain: -8 } },
    { id: 'hat', name: 'Closed hat', midi: 42, pitch: 108, length: 0.015, choke: 'openhat', patch: { osc1: { wave: 'lfsr', level: 0.9 }, amp: hit(0.03, 0.015), gain: -12 } },
    { id: 'openhat', name: 'Open hat', midi: 46, pitch: 108, length: 0.08, patch: { osc1: { wave: 'lfsr', level: 0.9 }, amp: hit(0.18, 0.08), gain: -12 } },
    { id: 'tom-low', name: 'Low tom', midi: 45, pitch: 45, length: 0.06, patch: { osc1: { wave: 'triangle', level: 1 }, pitchEnv: { amount: 12, time: 0.1 }, amp: hit(0.16, 0.06), gain: -3 } },
    { id: 'tom-mid', name: 'Mid tom', midi: 47, pitch: 50, length: 0.06, patch: { osc1: { wave: 'triangle', level: 1 }, pitchEnv: { amount: 12, time: 0.1 }, amp: hit(0.15, 0.06), gain: -3 } },
    { id: 'tom-high', name: 'High tom', midi: 50, pitch: 55, length: 0.06, patch: { osc1: { wave: 'triangle', level: 1 }, pitchEnv: { amount: 12, time: 0.09 }, amp: hit(0.14, 0.06), gain: -3 } },
    { id: 'crash', name: 'Crash', midi: 49, pitch: 96, length: 0.2, patch: { osc1: { wave: 'lfsr', level: 0.9 }, pitchEnv: { amount: 12, time: 0.3 }, amp: hit(0.6, 0.3), gain: -12 } },
    { id: 'ride', name: 'Ride', midi: 51, pitch: 104, length: 0.06, patch: { osc1: { wave: 'lfsr', level: 0.9 }, amp: hit(0.25, 0.1), gain: -14 } },
    { id: 'cowbell', name: 'Cowbell', midi: 56, pitch: 79, length: 0.04, patch: { osc1: { wave: 'square', level: 0.8, duty: 0.25 }, amp: hit(0.1, 0.05), gain: -10 } },
    { id: 'shaker', name: 'Shaker', midi: 70, pitch: 114, length: 0.02, patch: { osc1: { wave: 'lfsr', level: 0.9 }, amp: { attack: 0.008, decay: 0.04, sustain: 0, release: 0.02 }, gain: -13 } },
  ]),
];

// ---------------------------------------------------------------------------------------------------------------------
// Sound-effect generators
// ---------------------------------------------------------------------------------------------------------------------

export const SFX_CATEGORIES: { id: SfxCategory; description: string }[] = [
  { id: 'coin', description: 'Pickup: two quick rising notes that ring out.' },
  { id: 'laser', description: 'Shot: a tone that falls fast from high to low.' },
  { id: 'explosion', description: 'Noise burst with a low thump that decays slowly.' },
  { id: 'powerup', description: 'Rising run of notes that signals a reward or level-up.' },
  { id: 'hit', description: 'Short impact or hurt sound: low thud plus a noise snap.' },
  { id: 'jump', description: 'Quick upward sweep.' },
  { id: 'blip', description: 'Very short tone for menu selection and text.' },
  { id: 'click', description: 'Tiny tick for buttons and UI feedback.' },
  { id: 'alarm', description: 'Wobbling warning tone.' },
  { id: 'random', description: 'A random category with strongly varied parameters.' },
];

interface LayerSpec { id: string; name: string; patch: Parameters<typeof makePatch>[0]; pitch: number; start?: number; length: number; velocity?: number; gain?: number; pan?: number; reverb?: number; delay?: number }
const layer = (spec: LayerSpec): SfxLayer => ({
  id: spec.id, name: spec.name, muted: false, locked: false, patch: makePatch(spec.patch),
  pitch: spec.pitch, start: spec.start ?? 0, length: spec.length, velocity: spec.velocity ?? 120,
  gain: spec.gain ?? 0, pan: spec.pan ?? 0, sends: { reverb: spec.reverb ?? 0, delay: spec.delay ?? 0 },
});

/** A blank audible layer: what create_asset and add_layer start from. */
export const defaultLayer = (id: string, name: string): SfxLayer => layer({ id, name, patch: { gain: -6 }, pitch: 69, length: 0.2 });

/** Builds the layers of a sound effect. The same category and seed always give the same sound. */
export function generateSfx(category: SfxCategory, seed: number): SfxLayer[] {
  const random = createRng(mixSeed(seed, category.length, category.charCodeAt(0), category.charCodeAt(category.length - 1)));
  const range = (min: number, max: number) => min + (max - min) * random();
  const whole = (min: number, max: number) => Math.floor(range(min, max + 1));
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
  const chance = (probability: number) => random() < probability;
  const r3 = (value: number) => Math.round(value * 1000) / 1000;

  switch (category) {
    case 'coin': {
      const pitch = whole(81, 86);
      const tone = pick(['square', 'square', 'triangle'] as const);
      const layers = [layer({
        id: 'tone', name: 'Tone', pitch, length: r3(range(0.28, 0.42)), gain: 0,
        patch: {
          osc1: { wave: tone, level: 0.8, duty: pick([0.5, 0.25]) }, arp: { steps: [0, pick([5, 7, 12])], rate: r3(range(11, 16)), loop: false },
          amp: { attack: 0, decay: r3(range(0.25, 0.4)), sustain: 0, release: 0.12 }, gain: -3,
        },
      })];
      if (chance(0.6)) layers.push(layer({
        id: 'sparkle', name: 'Sparkle', pitch: pitch + 12, start: 0.07, length: 0.2, gain: -6,
        patch: { osc1: { wave: 'sine', level: 0.8 }, amp: { attack: 0, decay: 0.2, sustain: 0, release: 0.1 }, gain: -3 },
      }));
      return layers;
    }
    case 'laser': {
      const layers = [layer({
        id: 'zap', name: 'Zap', pitch: whole(48, 62), length: r3(range(0.12, 0.28)), gain: 0,
        patch: {
          osc1: { wave: pick(['saw', 'square', 'square'] as const), level: 0.8, duty: pick([0.5, 0.25, 0.125]) },
          pitchEnv: { amount: whole(24, 40), time: r3(range(0.1, 0.24)) },
          lfo: chance(0.3) ? { shape: 'square', rate: r3(range(18, 32)), pitch: r3(range(1, 4)) } : {},
          amp: { attack: 0, decay: r3(range(0.1, 0.22)), sustain: 0, release: 0.05 }, gain: -4,
        },
      })];
      if (chance(0.5)) layers.push(layer({
        id: 'snap', name: 'Snap', pitch: 84, length: 0.02, gain: -6,
        patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 4000 }, amp: { attack: 0, decay: 0.025, sustain: 0, release: 0.02 }, gain: -3 },
      }));
      return layers;
    }
    case 'explosion': {
      const size = range(0.5, 1.2);
      const layers = [
        layer({
          id: 'blast', name: 'Blast', pitch: 60, length: r3(size * 0.5), gain: 0, reverb: r3(range(0.1, 0.35)),
          patch: {
            osc1: { wave: 'noise', level: 0.9 }, osc2: { wave: 'pink', level: 0.6 },
            filter: { type: 'lp', cutoff: r3(range(250, 600)), resonance: 0.1, envAmount: whole(40, 60), env: { attack: 0, decay: r3(size * 0.6), sustain: 0, release: 0.3 } },
            amp: { attack: 0.001, decay: r3(size), sustain: 0, release: r3(size * 0.4) }, fx: { drive: r3(range(0.2, 0.6)), bits: pick([16, 16, 8, 6]) }, gain: -7,
          },
        }),
        layer({
          id: 'thump', name: 'Thump', pitch: whole(28, 36), length: r3(size * 0.3), gain: 0,
          patch: {
            osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: whole(18, 30), time: r3(range(0.1, 0.2)) },
            amp: { attack: 0.001, decay: r3(size * 0.5), sustain: 0, release: 0.2 }, fx: { drive: 0.2 }, gain: -5,
          },
        }),
      ];
      if (chance(0.5)) layers.push(layer({
        id: 'crackle', name: 'Crackle', pitch: whole(40, 55), start: 0.03, length: r3(size * 0.4), gain: -8,
        patch: { osc1: { wave: 'lfsr', level: 0.8 }, pitchEnv: { amount: 12, time: r3(size * 0.5) }, amp: { attack: 0.01, decay: r3(size * 0.6), sustain: 0, release: 0.2 }, gain: -3 },
      }));
      return layers;
    }
    case 'powerup': {
      const steps = pick([[0, 4, 7, 12], [0, 5, 7, 12], [0, 3, 7, 10, 12], [0, 2, 4, 7, 9, 12]]);
      const length = r3(range(0.45, 0.8));
      return [layer({
        id: 'run', name: 'Run', pitch: whole(64, 74), length, gain: 0,
        patch: {
          osc1: { wave: pick(['square', 'square', 'triangle'] as const), level: 0.8, duty: pick([0.5, 0.25]) },
          arp: { steps, rate: r3(steps.length / (length * range(0.45, 0.7))), loop: chance(0.4) },
          lfo: { shape: 'sine', rate: 7, delay: 0.15, pitch: r3(range(0, 0.3)) },
          amp: { attack: 0.002, decay: 0.15, sustain: 0.75, release: r3(range(0.12, 0.25)) }, gain: -4,
        },
      })];
    }
    case 'hit': {
      return [
        layer({
          id: 'thud', name: 'Thud', pitch: whole(40, 52), length: 0.06, gain: 0,
          patch: {
            osc1: { wave: pick(['square', 'triangle', 'saw'] as const), level: 0.9 }, pitchEnv: { amount: whole(8, 16), time: r3(range(0.05, 0.1)) },
            amp: { attack: 0, decay: r3(range(0.07, 0.14)), sustain: 0, release: 0.05 }, fx: { drive: r3(range(0.2, 0.5)) }, gain: -3,
          },
        }),
        layer({
          id: 'snap', name: 'Snap', pitch: 60, length: 0.03, gain: -2,
          patch: {
            osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'lp', cutoff: r3(range(2500, 6000)), resonance: 0.1 },
            amp: { attack: 0, decay: r3(range(0.04, 0.09)), sustain: 0, release: 0.04 }, gain: -3,
          },
        }),
      ];
    }
    case 'jump': {
      return [layer({
        id: 'sweep', name: 'Sweep', pitch: whole(67, 76), length: r3(range(0.14, 0.24)), gain: 0,
        patch: {
          osc1: { wave: pick(['square', 'square', 'triangle'] as const), level: 0.8, duty: pick([0.5, 0.25]) },
          pitchEnv: { amount: -whole(10, 18), time: r3(range(0.12, 0.22)) },
          amp: { attack: 0, decay: r3(range(0.12, 0.2)), sustain: 0.3, release: 0.06 }, gain: -4,
        },
      })];
    }
    case 'blip': {
      return [layer({
        id: 'blip', name: 'Blip', pitch: whole(72, 86), length: r3(range(0.04, 0.08)), gain: 0,
        patch: {
          osc1: { wave: pick(['square', 'triangle', 'sine'] as const), level: 0.8, duty: pick([0.5, 0.25]) },
          arp: chance(0.4) ? { steps: [0, pick([7, 12])], rate: 28, loop: false } : {},
          amp: { attack: 0, decay: r3(range(0.04, 0.08)), sustain: 0.4, release: 0.03 }, gain: -4,
        },
      })];
    }
    case 'click': {
      return [
        layer({
          id: 'tick', name: 'Tick', pitch: whole(80, 92), length: 0.012, gain: 0,
          patch: { osc1: { wave: pick(['sine', 'triangle'] as const), level: 0.9 }, pitchEnv: { amount: whole(8, 14), time: 0.015 }, amp: { attack: 0, decay: 0.02, sustain: 0, release: 0.015 }, gain: -3 },
        }),
        layer({
          id: 'noise', name: 'Noise', pitch: 60, length: 0.006, gain: -8,
          patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 5000 }, amp: { attack: 0, decay: 0.01, sustain: 0, release: 0.008 }, gain: -3 },
        }),
      ];
    }
    case 'alarm': {
      return [layer({
        id: 'siren', name: 'Siren', pitch: whole(69, 79), length: r3(range(0.7, 1.2)), gain: -1,
        patch: {
          osc1: { wave: pick(['square', 'saw'] as const), level: 0.8, duty: pick([0.5, 0.25]) },
          lfo: { shape: pick(['square', 'sine', 'triangle'] as const), rate: r3(range(3, 8)), pitch: r3(range(2, 6)) },
          amp: { attack: 0.005, decay: 0.05, sustain: 1, release: 0.05 }, gain: -5,
        },
      })];
    }
    case 'random': {
      const source = pick(['coin', 'laser', 'explosion', 'powerup', 'hit', 'jump', 'blip', 'alarm'] as const);
      return generateSfx(source, mixSeed(seed, 77)).map(item => ({ ...item, patch: mutatePatch(item.patch, 0.35, random) }));
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------------------------------------------------

/** Resolves an instrument name: the project bank first, then the built-ins. */
export function findInstrument(name: string, bank: SoundProfile['bank'] = []): Patch | undefined {
  const own = bank.find(entry => entry.name === name);
  if (own) return structuredClone(own.patch);
  const builtIn = INSTRUMENTS.find(entry => entry.name === name);
  return builtIn ? structuredClone(builtIn.patch) : undefined;
}
export const findKit = (name: string): DrumKit | undefined => {
  const kit = DRUM_KITS.find(entry => entry.name === name);
  return kit ? structuredClone(kit.kit) : undefined;
};

export function presetCatalog(): PresetCatalog {
  return {
    profiles: PROFILE_PRESETS,
    instruments: INSTRUMENTS.map(({ name, group, description }) => ({ name, group, description })),
    kits: DRUM_KITS.map(({ name, group, description }) => ({ name, group, description })),
    sfxCategories: SFX_CATEGORIES,
  };
}
