// Browser-safe. Built-in sound profiles, instruments, drum kits and the seeded sound-effect generators.
import { createRng, mixSeed } from './dsp/math.js';
import { makePatch, mutatePatch } from './patch.js';
import type { DrumKit, Master, Patch, PresetCatalog, PresetInfo, ProfilePreset, SfxCategory, SfxLayer, SoundProfile } from './types.js';

export const DEFAULT_MASTER: Master = {
  gain: 0,
  reverb: { size: 0.5, damp: 0.5, level: 0.35, type: 'hall', predelay: 0 },
  delay: { time: 0.25, feedback: 0.35, level: 0.3 },
  limiter: true,
  clip: 0,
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
  techno: profile('techno', {
    loudness: { musicLufs: -9, sfxPeakDb: -1 },
    defaults: { bpm: 150, key: { tonic: 'F', scale: 'minor' }, timeSignature: [4, 4] },
    direction: 'Hard techno and rave: a distorted kick on every beat with a rolling rumble under it, off-beat hats and rides, acid lines, hoover and stab riffs. Short dark reverb, everything pumps against the kick, the master is clipped loud.',
  }),
  custom: profile('custom', {}),
};

// ---------------------------------------------------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------------------------------------------------

/** 32 steps of 4-bit levels (0..15 mapped to -1..1): fundamental, a shifted second and a little third harmonic. */
const CHIP_WAVE = [
  0.333, 0.6, 0.867, 0.867, 0.867, 0.733, 0.6, 0.333, 0.2, 0.2, 0.2, 0.333, 0.333, 0.467, 0.467, 0.467,
  0.333, 0.2, -0.067, -0.2, -0.333, -0.467, -0.6, -0.733, -0.867, -1, -1, -1, -0.867, -0.733, -0.333, -0.067,
];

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
  instrument('chip-arp', 'chip', 'Square that cycles a major triad very fast: one note sounds like a major chord. It always plays a major third, so under minor chords write the arpeggio as notes instead (find_idioms kind arp).', {
    osc1: { wave: 'square', level: 0.8, duty: 0.25 }, arp: { steps: [0, 4, 7], rate: 30, loop: true },
    amp: { attack: 0.002, decay: 0.1, sustain: 0.7, release: 0.08 }, gain: -10,
  }),
  instrument('chip-pwm', 'chip', 'Pulse with a slowly moving width: animated, slightly chorused chip lead.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.3 }, lfo: { shape: 'triangle', rate: 1.2, duty: 0.2 },
    amp: { attack: 0.004, decay: 0.1, sustain: 0.75, release: 0.1 }, gain: -10,
  }),
  instrument('chip-wave', 'chip', '32-step 4-bit wavetable lead in the style of the Namco and Game Boy wave channels: hollow, slightly gritty, with a late soft vibrato.', {
    osc1: { wave: 'table', level: 0.8, table: CHIP_WAVE },
    lfo: { shape: 'triangle', rate: 5.5, delay: 0.3, pitch: 0.15 }, amp: { attack: 0.002, decay: 0.15, sustain: 0.7, release: 0.08 }, gain: -6,
  }),
  instrument('nes-pulse-macro', 'chip', 'NES pulse lead driven by tracker macros at 60 Hz: the duty moves from 12.5% through 25% to 50% while the volume steps down from 15 to 8 of 15.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.25 },
    seq: { volume: [1, 0.933, 0.867, 0.8, 0.8, 0.733, 0.733, 0.667, 0.667, 0.6, 0.6, 0.6, 0.533], duty: [0.125, 0.125, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.5], rate: 60 },
    amp: { attack: 0.001, decay: 0.05, sustain: 1, release: 0.07 }, gain: -10,
  }),
  instrument('chip-vibrato-lead', 'chip', 'Square lead that scoops up two semitones into every note (pitch macro) and adds vibrato once the note is held.', {
    osc1: { wave: 'square', level: 0.8, duty: 0.5 },
    seq: { pitch: [-2, -1.2, -0.6, -0.2, 0], rate: 60 }, lfo: { shape: 'sine', rate: 6, delay: 0.3, pitch: 0.35 },
    amp: { attack: 0.002, decay: 0.12, sustain: 0.75, release: 0.08 }, gain: -10,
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
  instrument('supersaw', 'lead', 'Seven detuned saws with chorus: the wide, bright wall of trance and rave leads and chords.', {
    osc1: { wave: 'saw', level: 0.7 }, osc2: { wave: 'saw', level: 0.35, semi: 12 }, unison: { voices: 7, detune: 28 },
    filter: { type: 'lp', cutoff: 5200, resonance: 0.1, envAmount: 14, keyTrack: 0.5, env: { attack: 0.003, decay: 0.3, sustain: 0.5, release: 0.25 } },
    amp: { attack: 0.004, decay: 0.3, sustain: 0.85, release: 0.22 }, fx: { chorus: 0.35 }, gain: -11,
  }),
  instrument('hoover', 'lead', 'The rave hoover: stacked saws over a pulse an octave below whose width keeps moving, a pitch that swoops into every note, chorus and tube drive. Write slides as glides (~) and keep it to one voice.', {
    osc1: { wave: 'saw', level: 0.7 }, osc2: { wave: 'square', level: 0.55, semi: -12, duty: 0.3 }, unison: { voices: 5, detune: 34 }, glide: 0.11,
    pitchEnv: { amount: -5, time: 0.09, curve: 1 }, lfo: { shape: 'triangle', rate: 4.5, duty: 0.22, pitch: 0.12 },
    filter: { type: 'lp', cutoff: 3400, resonance: 0.25, envAmount: 10, keyTrack: 0.4, env: { attack: 0.01, decay: 0.4, sustain: 0.6, release: 0.2 } },
    amp: { attack: 0.004, decay: 0.2, sustain: 0.9, release: 0.14 }, fx: { drive: 0.22, driveType: 'tube', tone: 9000, chorus: 0.7 }, gain: -16,
  }),
  instrument('rave-stab', 'lead', 'Short, bright chord stab of stacked saws with a filter that snaps shut and tube drive: write it as minor chords on off-beats for the rave and hardcore stab riff.', {
    osc1: { wave: 'saw', level: 0.7 }, osc2: { wave: 'saw', level: 0.5, semi: 12, detune: 9 }, unison: { voices: 3, detune: 22 },
    filter: { type: 'lp', cutoff: 1100, resonance: 0.3, envAmount: 42, keyTrack: 0.4, env: { attack: 0.001, decay: 0.16, sustain: 0.12, release: 0.1 } },
    amp: { attack: 0.001, decay: 0.22, sustain: 0.3, release: 0.1 }, fx: { drive: 0.25, driveType: 'tube', tone: 9500, chorus: 0.3 }, gain: -14,
  }),
  instrument('acid-screech', 'lead', '303 square pushed into hard clipping with the filter almost whistling: the screaming acid lead of hard techno. Slides (~) glide, accents (@120) open the filter further.', {
    osc1: { wave: 'square', level: 0.9, duty: 0.5 }, glide: 0.05,
    filter: { type: 'lp', cutoff: 520, resonance: 0.9, envAmount: 50, keyTrack: 0.4, velocity: 14, env: { attack: 0.001, decay: 0.2, sustain: 0.15, release: 0.08 } },
    amp: { attack: 0.002, decay: 0.3, sustain: 0.7, release: 0.05 }, fx: { drive: 0.6, driveType: 'hard', tone: 7500 }, gain: -17,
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
  instrument('acid-glide', 'bass', '303-style saw bass: very resonant filter that snaps shut, and 60 ms slides between notes written as glides (~); a slide does not re-pluck the filter.', {
    osc1: { wave: 'saw', level: 0.9 }, glide: 0.06,
    filter: { type: 'lp', cutoff: 260, resonance: 0.8, envAmount: 44, keyTrack: 0.3, env: { attack: 0.001, decay: 0.24, sustain: 0.08, release: 0.1 } },
    amp: { attack: 0.002, decay: 0.4, sustain: 0.75, release: 0.05 }, fx: { drive: 0.35 }, gain: -13,
  }),
  instrument('reese-bass', 'bass', 'Two saw pairs detuned against each other under a slowly moving low-pass: the growling, phasing reese bass of jungle, drum and bass and dark techno.', {
    osc1: { wave: 'saw', level: 0.7, detune: -16 }, osc2: { wave: 'saw', level: 0.7, detune: 16 }, unison: { voices: 2, detune: 9 },
    filter: { type: 'lp', cutoff: 520, resonance: 0.2, envAmount: 6, keyTrack: 0.3, env: { attack: 0.01, decay: 0.3, sustain: 0.6, release: 0.15 } },
    lfo: { shape: 'sine', rate: 0.25, cutoff: 7 }, amp: { attack: 0.004, decay: 0.2, sustain: 0.9, release: 0.1 }, fx: { drive: 0.3, driveType: 'tube', tone: 4500 }, gain: -12,
  }),
  instrument('rumble-bass', 'bass', 'The rumble under a hard-techno kick: a sub and low noise clipped hard and low-passed until only a growl is left. Play it in rolling sixteenths between the kicks (find_idioms bass-rumble) on a low root and duck it under the kick.', {
    osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'pink', level: 0.6 },
    filter: { type: 'lp', cutoff: 170, resonance: 0.25, keyTrack: 0.2 }, lfo: { shape: 'random', rate: 17, amp: 0.25 },
    amp: { attack: 0.006, decay: 0.16, sustain: 0.55, release: 0.09 }, fx: { drive: 0.75, driveType: 'hard', tone: 190 }, vary: { level: 2, time: 0.15 }, gain: -12,
  }),
  // keys
  instrument('e-piano', 'keys', 'FM electric piano: soft bell attack over a warm tone.', {
    osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 24 }, fm: 0.9,
    amp: { attack: 0.002, decay: 0.9, sustain: 0.25, release: 0.3 }, fx: { chorus: 0.2 }, gain: -8,
  }),
  instrument('bell', 'keys', 'Inharmonic FM bell with a long ring; for sparkles, pickups and melodies on top. Its FM brightness follows the note: above C6 it gets harsh, so lower fm or the filter cutoff there.', {
    osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 19, detune: 14 }, fm: 2.4,
    filter: { type: 'lp', cutoff: 7000, resonance: 0.05, keyTrack: 0.3 },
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
  instrument('kalimba', 'keys', 'Thumb piano: a metal tine with one high overtone, ringing in a small wooden box. Every note comes out a little different in pitch, level and brightness, and soft notes are darker.', {
    osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 31, detune: 20 }, fm: 0.5,
    filter: { type: 'lp', cutoff: 5200, resonance: 0.05, keyTrack: 0.5, velocity: 20 },
    amp: { attack: 0.001, decay: 0.55, sustain: 0, release: 0.4 }, body: { material: 'wood', mix: 0.4, freq: 330, decay: 0.16, tone: 0.45 },
    vary: { pitch: 5, level: 2.5, tone: 4, time: 0.15 }, gain: -3,
  }),
  instrument('plucked-string', 'keys', 'A plucked string: a short burst of noise sets a string resonator ringing at the note, like a harp or nylon guitar. The string follows one note at a time, so write single lines (polyphony 1); hard notes are brighter.', {
    osc1: { wave: 'noise', level: 1 }, filter: { type: 'lp', cutoff: 3200, resonance: 0.1, velocity: 24 },
    amp: { attack: 0, decay: 0.015, sustain: 0, release: 0.01 }, body: { material: 'string', mix: 1, freq: 261.63, decay: 1.6, tone: 0.6, keyTrack: 1 },
    vary: { level: 2, tone: 5 }, gain: 10,
  }),
  instrument('glass-chime', 'keys', 'A struck glass bar: a soft click sets glass partials ringing at the note, clear and long. It follows one note at a time, so write single lines; for sparkling melodies, pickups and music boxes.', {
    osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'sine', level: 0.5 }, filter: { type: 'lp', cutoff: 6000, resonance: 0.1, velocity: 18 },
    amp: { attack: 0, decay: 0.008, sustain: 0, release: 0.008 }, body: { material: 'glass', mix: 0.95, freq: 261.63, decay: 2.2, tone: 0.5, keyTrack: 1 },
    vary: { level: 2, tone: 4 }, gain: 2,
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
  instrument('phaser-pad', 'pad', 'Slow saw and pulse pad through a phaser that sweeps about every three seconds: dreamy, moving background.', {
    osc1: { wave: 'saw', level: 0.5, detune: -6 }, osc2: { wave: 'square', level: 0.35, duty: 0.4, detune: 6 },
    filter: { type: 'lp', cutoff: 1800, resonance: 0.15, envAmount: 8, keyTrack: 0.3, env: { attack: 0.8, decay: 1.2, sustain: 0.6, release: 1 } },
    amp: { attack: 0.6, decay: 0.8, sustain: 0.85, release: 1.2 }, fx: { phaser: 0.75, phaserRate: 0.3, chorus: 0.25 }, gain: -13,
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
  kit('808', 'TR-808 style: long boomy sine kick with a pitch drop, snappy snare, triple-hit clap, metallic square-stack hats and cymbals, the two-tone cowbell.', [
    { id: 'kick', name: 'Kick', midi: 36, pitch: 33, length: 0.5, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 24, time: 0.06 }, amp: { attack: 0, decay: 0.7, sustain: 0, release: 0.35 }, fx: { drive: 0.15 }, gain: -2 } },
    { id: 'snare', name: 'Snare', midi: 38, pitch: 57, length: 0.05, patch: { osc1: { wave: 'triangle', level: 0.55 }, osc2: { wave: 'noise', level: 0.85 }, pitchEnv: { amount: 7, time: 0.025 }, filter: { type: 'hp', cutoff: 200, resonance: 0.15 }, amp: hit(0.15, 0.07), gain: -5 } },
    // Three even bursts 20 ms apart (the macro offsets the decaying envelope), then the tail of the third.
    { id: 'clap', name: 'Clap', midi: 39, pitch: 60, length: 0.06, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 1100, resonance: 0.4 }, seq: { volume: [0.55, 0.05, 0.75, 0.05, 1], rate: 100 }, amp: hit(0.3, 0.12), gain: 4 } },
    { id: 'rim', name: 'Rimshot', midi: 37, pitch: 83, length: 0.02, patch: { osc1: { wave: 'triangle', level: 0.8 }, osc2: { wave: 'square', level: 0.4, semi: 5, detune: 30 }, filter: { type: 'bp', cutoff: 1700, resonance: 0.45 }, amp: hit(0.03, 0.02), gain: -5 } },
    { id: 'hat', name: 'Closed hat', midi: 42, pitch: 80, length: 0.02, choke: 'openhat', patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.5, semi: 7, detune: 43 }, fm: 2, filter: { type: 'hp', cutoff: 7000, resonance: 0.2 }, amp: hit(0.045, 0.02), gain: -8 } },
    { id: 'openhat', name: 'Open hat', midi: 46, pitch: 80, length: 0.15, patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.5, semi: 7, detune: 43 }, fm: 2, filter: { type: 'hp', cutoff: 6500, resonance: 0.2 }, amp: hit(0.4, 0.15), gain: -11 } },
    { id: 'tom-low', name: 'Low tom', midi: 45, pitch: 41, length: 0.1, pan: -0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 7, time: 0.12, curve: 1.5 }, amp: hit(0.45, 0.15), gain: -4 } },
    { id: 'tom-mid', name: 'Mid tom', midi: 47, pitch: 46, length: 0.1, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 7, time: 0.11, curve: 1.5 }, amp: hit(0.4, 0.15), gain: -4 } },
    { id: 'tom-high', name: 'High tom', midi: 50, pitch: 51, length: 0.1, pan: 0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 7, time: 0.1, curve: 1.5 }, amp: hit(0.35, 0.12), gain: -4 } },
    { id: 'crash', name: 'Crash', midi: 49, pitch: 88, length: 0.3, patch: { osc1: { wave: 'square', level: 0.5 }, osc2: { wave: 'noise', level: 0.5 }, fm: 1.5, filter: { type: 'hp', cutoff: 4500, resonance: 0.15 }, amp: hit(1.4, 0.7), gain: -11 } },
    { id: 'ride', name: 'Ride', midi: 51, pitch: 93, length: 0.1, patch: { osc1: { wave: 'square', level: 0.5 }, osc2: { wave: 'square', level: 0.4, semi: 5, detune: -27 }, fm: 1.2, filter: { type: 'hp', cutoff: 5000, resonance: 0.3 }, amp: hit(0.6, 0.25), gain: -12 } },
    { id: 'cowbell', name: 'Cowbell', midi: 56, pitch: 73, length: 0.05, patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.6, semi: 7, detune: -20 }, filter: { type: 'bp', cutoff: 1200, resonance: 0.35 }, amp: hit(0.25, 0.1), gain: -6 } },
    { id: 'shaker', name: 'Shaker', midi: 70, pitch: 60, length: 0.02, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 6000 }, amp: { attack: 0.004, decay: 0.035, sustain: 0, release: 0.02 }, gain: -11 } },
  ]),
  kit('acoustic', 'Synthesized acoustic kit: round kick with a beater click, wiry snare over a ringing shell, toms with a drum head tuned to their note and a stick attack, bright hats and cymbals. No two hits are the same: level, tone and length differ a little, and soft hits are duller.', [
    // The filter opens for 20 ms on each hit: the noise and the upper harmonics form the beater click.
    { id: 'kick', name: 'Kick', midi: 36, pitch: 38, length: 0.08, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.25 }, pitchEnv: { amount: 10, time: 0.035 }, filter: { type: 'lp', cutoff: 180, resonance: 0.1, envAmount: 52, velocity: 10, env: { attack: 0, decay: 0.02, sustain: 0, release: 0.02 } }, amp: hit(0.28, 0.1), fx: { drive: 0.1 }, vary: { pitch: 4, level: 1.5, tone: 2 }, gain: -2 } },
    // The shell: a drum head that the stroke sets ringing under the wires.
    { id: 'snare', name: 'Snare', midi: 38, pitch: 55, length: 0.08, patch: { osc1: { wave: 'triangle', level: 0.5 }, osc2: { wave: 'noise', level: 0.9 }, pitchEnv: { amount: 4, time: 0.03 }, filter: { type: 'hp', cutoff: 220, resonance: 0.05 }, amp: hit(0.24, 0.12), body: { material: 'skin', mix: 0.15, freq: 330, decay: 0.09, tone: 0.75 }, fx: { drive: 0.15 }, vary: { pitch: 5, level: 2, time: 0.12 }, gain: -5 } },
    { id: 'clap', name: 'Clap', midi: 39, pitch: 60, length: 0.06, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 1400, resonance: 0.25 }, seq: { volume: [0.6, 0.15, 0.8, 0.2, 1], rate: 70 }, amp: hit(0.22, 0.1), vary: { level: 2, tone: 2, time: 0.15 }, gain: 0 } },
    { id: 'rim', name: 'Rimshot', midi: 37, pitch: 76, length: 0.02, patch: { osc1: { wave: 'triangle', level: 0.8 }, osc2: { wave: 'noise', level: 0.3 }, filter: { type: 'bp', cutoff: 1000, resonance: 0.3 }, amp: hit(0.04, 0.02), body: { material: 'wood', mix: 0.5, freq: 880, decay: 0.05, tone: 0.6 }, vary: { level: 2, tone: 2 }, gain: -5 } },
    { id: 'hat', name: 'Closed hat', midi: 42, pitch: 100, length: 0.02, choke: 'openhat', patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'square', level: 0.25 }, filter: { type: 'hp', cutoff: 8500, resonance: 0.1 }, amp: hit(0.05, 0.03), vary: { level: 2.5, tone: 2, time: 0.2 }, gain: -7 } },
    { id: 'openhat', name: 'Open hat', midi: 46, pitch: 100, length: 0.2, patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'square', level: 0.25 }, filter: { type: 'hp', cutoff: 7500, resonance: 0.1 }, amp: hit(0.5, 0.2), vary: { level: 2, tone: 2, time: 0.1 }, gain: -9 } },
    // The head is tuned to the tom's note (key tracking 1 from C4), so the three toms differ in pitch only.
    { id: 'tom-low', name: 'Low tom', midi: 45, pitch: 41, length: 0.1, pan: -0.3, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.12 }, pitchEnv: { amount: 4, time: 0.15, curve: 1.5 }, filter: { type: 'lp', cutoff: 400, envAmount: 40, velocity: 10, env: { attack: 0, decay: 0.03, sustain: 0, release: 0.03 } }, amp: hit(0.4, 0.15), body: { material: 'skin', mix: 0.18, freq: 261.63, decay: 0.3, tone: 0.6, keyTrack: 1 }, vary: { pitch: 6, level: 2, tone: 2 }, gain: -5 } },
    { id: 'tom-mid', name: 'Mid tom', midi: 47, pitch: 45, length: 0.1, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.12 }, pitchEnv: { amount: 4, time: 0.14, curve: 1.5 }, filter: { type: 'lp', cutoff: 450, envAmount: 40, velocity: 10, env: { attack: 0, decay: 0.03, sustain: 0, release: 0.03 } }, amp: hit(0.35, 0.14), body: { material: 'skin', mix: 0.18, freq: 261.63, decay: 0.27, tone: 0.6, keyTrack: 1 }, vary: { pitch: 6, level: 2, tone: 2 }, gain: -5 } },
    { id: 'tom-high', name: 'High tom', midi: 50, pitch: 50, length: 0.1, pan: 0.3, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.12 }, pitchEnv: { amount: 4, time: 0.12, curve: 1.5 }, filter: { type: 'lp', cutoff: 550, envAmount: 40, velocity: 10, env: { attack: 0, decay: 0.03, sustain: 0, release: 0.03 } }, amp: hit(0.3, 0.12), body: { material: 'skin', mix: 0.18, freq: 261.63, decay: 0.24, tone: 0.6, keyTrack: 1 }, vary: { pitch: 6, level: 2, tone: 2 }, gain: -5 } },
    { id: 'crash', name: 'Crash', midi: 49, pitch: 94, length: 0.3, patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'square', level: 0.3 }, filter: { type: 'hp', cutoff: 3500, resonance: 0.1 }, amp: hit(1.8, 0.8), vary: { level: 2, time: 0.1 }, gain: -9 } },
    { id: 'ride', name: 'Ride', midi: 51, pitch: 94, length: 0.1, patch: { osc1: { wave: 'noise', level: 0.5 }, osc2: { wave: 'square', level: 0.4 }, filter: { type: 'hp', cutoff: 3000, resonance: 0.2 }, amp: hit(0.9, 0.35), vary: { level: 2, tone: 2 }, gain: -11 } },
    { id: 'cowbell', name: 'Cowbell', midi: 56, pitch: 77, length: 0.05, patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.5, semi: 7, detune: -20 }, filter: { type: 'bp', cutoff: 1100, resonance: 0.5 }, amp: hit(0.22, 0.1), body: { material: 'metal', mix: 0.35, freq: 587, decay: 0.2, tone: 0.6 }, vary: { level: 2 }, gain: -3 } },
    { id: 'shaker', name: 'Shaker', midi: 70, pitch: 60, length: 0.03, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 6500 }, amp: { attack: 0.015, decay: 0.07, sustain: 0, release: 0.03 }, vary: { level: 3, tone: 2, time: 0.25 }, gain: -10 } },
  ]),
  kit('909', 'TR-909 style, the drum machine of house and techno: a punchy kick with a click, a snare of tone and noise, a wide clap, bright metallic hats, ride and crash, lightly driven toms.', [
    { id: 'kick', name: 'Kick', midi: 36, pitch: 33, length: 0.22, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.2 }, pitchEnv: { amount: 30, time: 0.045, curve: 3 }, filter: { type: 'lp', cutoff: 220, resonance: 0.1, envAmount: 54, env: { attack: 0, decay: 0.012, sustain: 0, release: 0.012 } }, amp: hit(0.34, 0.12), fx: { drive: 0.3, driveType: 'tube' }, gain: -3 } },
    { id: 'snare', name: 'Snare', midi: 38, pitch: 55, length: 0.06, patch: { osc1: { wave: 'triangle', level: 0.7 }, osc2: { wave: 'noise', level: 0.8 }, pitchEnv: { amount: 7, time: 0.02 }, filter: { type: 'hp', cutoff: 230, resonance: 0.1 }, amp: hit(0.19, 0.09), fx: { drive: 0.2, driveType: 'tube' }, vary: { level: 1, tone: 2 }, gain: -8 } },
    { id: 'clap', name: 'Clap', midi: 39, pitch: 60, length: 0.07, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 1250, resonance: 0.3 }, seq: { volume: [0.6, 0.1, 0.8, 0.1, 0.9, 0.15, 1], rate: 110 }, amp: hit(0.34, 0.14), gain: 3 } },
    { id: 'rim', name: 'Rimshot', midi: 37, pitch: 84, length: 0.02, patch: { osc1: { wave: 'triangle', level: 0.8 }, osc2: { wave: 'square', level: 0.35, semi: 7, detune: 20 }, filter: { type: 'bp', cutoff: 1900, resonance: 0.4 }, amp: hit(0.028, 0.02), fx: { drive: 0.2, driveType: 'tube' }, gain: -7 } },
    { id: 'hat', name: 'Closed hat', midi: 42, pitch: 92, length: 0.02, choke: 'openhat', patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'square', level: 0.45, semi: 7, detune: 31 }, fm: 3, filter: { type: 'hp', cutoff: 7000, resonance: 0.15 }, amp: hit(0.04, 0.02), fx: { bits: 10 }, vary: { level: 1.5, time: 0.1 }, gain: -8 } },
    { id: 'openhat', name: 'Open hat', midi: 46, pitch: 92, length: 0.14, patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'square', level: 0.45, semi: 7, detune: 31 }, fm: 3, filter: { type: 'hp', cutoff: 6500, resonance: 0.15 }, amp: hit(0.36, 0.14), fx: { bits: 10 }, gain: -10 } },
    { id: 'tom-low', name: 'Low tom', midi: 45, pitch: 40, length: 0.1, pan: -0.3, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.08 }, pitchEnv: { amount: 9, time: 0.08 }, amp: hit(0.36, 0.14), fx: { drive: 0.2, driveType: 'tube' }, gain: -7 } },
    { id: 'tom-mid', name: 'Mid tom', midi: 47, pitch: 45, length: 0.1, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.08 }, pitchEnv: { amount: 9, time: 0.075 }, amp: hit(0.32, 0.13), fx: { drive: 0.2, driveType: 'tube' }, gain: -7 } },
    { id: 'tom-high', name: 'High tom', midi: 50, pitch: 50, length: 0.1, pan: 0.3, patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'noise', level: 0.08 }, pitchEnv: { amount: 9, time: 0.07 }, amp: hit(0.28, 0.12), fx: { drive: 0.2, driveType: 'tube' }, gain: -7 } },
    { id: 'crash', name: 'Crash', midi: 49, pitch: 90, length: 0.3, patch: { osc1: { wave: 'noise', level: 0.7 }, osc2: { wave: 'square', level: 0.5, semi: 5, detune: 37 }, fm: 2.5, filter: { type: 'hp', cutoff: 5000, resonance: 0.1 }, amp: hit(1.6, 0.8), fx: { bits: 10 }, gain: -11 } },
    { id: 'ride', name: 'Ride', midi: 51, pitch: 95, length: 0.1, patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.5, semi: 5, detune: -27 }, fm: 2, filter: { type: 'hp', cutoff: 6000, resonance: 0.25 }, amp: hit(0.7, 0.3), fx: { bits: 10 }, vary: { level: 1.5 }, gain: -12 } },
    { id: 'cowbell', name: 'Cowbell', midi: 56, pitch: 73, length: 0.05, patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.6, semi: 7, detune: -20 }, filter: { type: 'bp', cutoff: 1300, resonance: 0.35 }, amp: hit(0.22, 0.1), gain: -7 } },
    { id: 'shaker', name: 'Shaker', midi: 70, pitch: 60, length: 0.02, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 6500 }, amp: { attack: 0.004, decay: 0.04, sustain: 0, release: 0.02 }, vary: { level: 2, time: 0.2 }, gain: -11 } },
  ]),
  // The kick holds its level while the clipper is saturated and only then falls: the long, square body of the genre.
  kit('techno', 'Hard-techno kit: a long kick clipped into a square body, a clipped snare and clap, sharp bright hats and ride, distorted toms for rolling percussion and a metal clank on the cowbell lane. Put the kick on a track of its own so the rest can duck under it.', [
    { id: 'kick', name: 'Kick', midi: 36, pitch: 31, length: 0.25, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 42, time: 0.06, curve: 3 }, amp: { attack: 0, decay: 0.42, sustain: 0, release: 0.14 }, fx: { drive: 0.85, driveType: 'hard', tone: 5200 }, gain: -5 } },
    { id: 'snare', name: 'Snare', midi: 38, pitch: 55, length: 0.07, patch: { osc1: { wave: 'triangle', level: 0.7 }, osc2: { wave: 'noise', level: 0.9 }, pitchEnv: { amount: 9, time: 0.02 }, filter: { type: 'hp', cutoff: 210, resonance: 0.1 }, amp: hit(0.22, 0.1), fx: { drive: 0.55, driveType: 'hard', tone: 9000 }, gain: -13 } },
    { id: 'clap', name: 'Clap', midi: 39, pitch: 60, length: 0.08, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 1150, resonance: 0.3 }, seq: { volume: [0.6, 0.1, 0.8, 0.1, 0.9, 0.15, 1], rate: 100 }, amp: hit(0.4, 0.16), fx: { drive: 0.45, driveType: 'tube', tone: 8000 }, gain: -8 } },
    { id: 'rim', name: 'Rimshot', midi: 37, pitch: 86, length: 0.02, patch: { osc1: { wave: 'triangle', level: 0.8 }, osc2: { wave: 'noise', level: 0.3 }, filter: { type: 'bp', cutoff: 2200, resonance: 0.4 }, amp: hit(0.03, 0.02), body: { material: 'metal', mix: 0.5, freq: 1250, decay: 0.07, tone: 0.7 }, fx: { drive: 0.4, driveType: 'hard' }, gain: -9 } },
    { id: 'hat', name: 'Closed hat', midi: 42, pitch: 94, length: 0.02, choke: 'openhat', patch: { osc1: { wave: 'noise', level: 0.85 }, osc2: { wave: 'square', level: 0.45, semi: 7, detune: 31 }, fm: 3.5, filter: { type: 'hp', cutoff: 8000, resonance: 0.2 }, amp: hit(0.03, 0.015), fx: { bits: 9 }, vary: { level: 1.5, time: 0.1 }, gain: -8 } },
    { id: 'openhat', name: 'Open hat', midi: 46, pitch: 94, length: 0.12, patch: { osc1: { wave: 'noise', level: 0.85 }, osc2: { wave: 'square', level: 0.45, semi: 7, detune: 31 }, fm: 3.5, filter: { type: 'hp', cutoff: 7200, resonance: 0.2 }, amp: hit(0.3, 0.1), fx: { drive: 0.25, driveType: 'tube', bits: 9 }, gain: -13 } },
    { id: 'tom-low', name: 'Low tom', midi: 45, pitch: 38, length: 0.1, pan: -0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 12, time: 0.06 }, amp: hit(0.3, 0.12), fx: { drive: 0.6, driveType: 'hard', tone: 3500 }, vary: { level: 1.5 }, gain: -13 } },
    { id: 'tom-mid', name: 'Mid tom', midi: 47, pitch: 43, length: 0.1, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 12, time: 0.055 }, amp: hit(0.26, 0.11), fx: { drive: 0.6, driveType: 'hard', tone: 4000 }, vary: { level: 1.5 }, gain: -13 } },
    { id: 'tom-high', name: 'High tom', midi: 50, pitch: 48, length: 0.1, pan: 0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 12, time: 0.05 }, amp: hit(0.22, 0.1), fx: { drive: 0.6, driveType: 'hard', tone: 4500 }, vary: { level: 1.5 }, gain: -13 } },
    { id: 'crash', name: 'Crash', midi: 49, pitch: 90, length: 0.3, patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'square', level: 0.4, semi: 5, detune: 37 }, fm: 2.5, filter: { type: 'hp', cutoff: 4500, resonance: 0.1 }, amp: hit(1.8, 0.9), fx: { drive: 0.2, driveType: 'tube', bits: 9 }, gain: -15 } },
    { id: 'ride', name: 'Ride', midi: 51, pitch: 97, length: 0.08, patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.5, semi: 5, detune: -27 }, fm: 2.5, filter: { type: 'hp', cutoff: 6800, resonance: 0.3 }, amp: hit(0.45, 0.2), fx: { bits: 9 }, vary: { level: 1.5 }, gain: -11 } },
    { id: 'cowbell', name: 'Clank', midi: 56, pitch: 72, length: 0.03, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 1800, resonance: 0.3 }, amp: hit(0.02, 0.015), body: { material: 'metal', mix: 0.9, freq: 540, decay: 0.22, tone: 0.75 }, fx: { drive: 0.45, driveType: 'hard', tone: 9000 }, vary: { level: 2 }, gain: -6 } },
    { id: 'shaker', name: 'Shaker', midi: 70, pitch: 60, length: 0.02, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 7000 }, amp: { attack: 0.003, decay: 0.035, sustain: 0, release: 0.02 }, vary: { level: 2, time: 0.2 }, gain: -11 } },
  ]),
  kit('lofi', 'Dusty lo-fi kit: soft transients, low-passed and bit-reduced like a sampler at a low rate; sits back in a cosy mix.', [
    { id: 'kick', name: 'Kick', midi: 36, pitch: 35, length: 0.08, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 14, time: 0.05 }, filter: { type: 'lp', cutoff: 900, resonance: 0.1 }, amp: { attack: 0.003, decay: 0.32, sustain: 0, release: 0.12 }, fx: { drive: 0.2, bits: 10, downsample: 2 }, gain: -2 } },
    { id: 'snare', name: 'Snare', midi: 38, pitch: 54, length: 0.06, patch: { osc1: { wave: 'triangle', level: 0.5 }, osc2: { wave: 'noise', level: 0.7 }, pitchEnv: { amount: 5, time: 0.03 }, filter: { type: 'lp', cutoff: 4500, resonance: 0.1 }, amp: { attack: 0.003, decay: 0.2, sustain: 0, release: 0.1 }, fx: { bits: 8, downsample: 3 }, gain: -3 } },
    { id: 'clap', name: 'Clap', midi: 39, pitch: 60, length: 0.05, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 1000, resonance: 0.3 }, seq: { volume: [0.6, 0.15, 0.85, 0.15, 1], rate: 90 }, amp: { attack: 0.003, decay: 0.2, sustain: 0, release: 0.1 }, fx: { bits: 8, downsample: 3 }, gain: 4 } },
    { id: 'rim', name: 'Rimshot', midi: 37, pitch: 74, length: 0.02, patch: { osc1: { wave: 'triangle', level: 0.8 }, filter: { type: 'lp', cutoff: 2500 }, amp: { attack: 0.002, decay: 0.05, sustain: 0, release: 0.03 }, fx: { bits: 8, downsample: 3 }, gain: -5 } },
    { id: 'hat', name: 'Closed hat', midi: 42, pitch: 60, length: 0.02, choke: 'openhat', patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 7000, resonance: 0.1 }, amp: { attack: 0.002, decay: 0.04, sustain: 0, release: 0.025 }, fx: { bits: 8, downsample: 2 }, gain: -7 } },
    { id: 'openhat', name: 'Open hat', midi: 46, pitch: 60, length: 0.12, patch: { osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'bp', cutoff: 6500, resonance: 0.1 }, amp: { attack: 0.003, decay: 0.25, sustain: 0, release: 0.1 }, fx: { bits: 8, downsample: 2 }, gain: -8 } },
    { id: 'tom-low', name: 'Low tom', midi: 45, pitch: 43, length: 0.08, pan: -0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 8, time: 0.1 }, filter: { type: 'lp', cutoff: 1200 }, amp: { attack: 0.003, decay: 0.3, sustain: 0, release: 0.12 }, fx: { bits: 10, downsample: 2 }, gain: -5 } },
    { id: 'tom-mid', name: 'Mid tom', midi: 47, pitch: 48, length: 0.08, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 8, time: 0.1 }, filter: { type: 'lp', cutoff: 1400 }, amp: { attack: 0.003, decay: 0.27, sustain: 0, release: 0.12 }, fx: { bits: 10, downsample: 2 }, gain: -5 } },
    { id: 'tom-high', name: 'High tom', midi: 50, pitch: 53, length: 0.08, pan: 0.3, patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 8, time: 0.09 }, filter: { type: 'lp', cutoff: 1600 }, amp: { attack: 0.003, decay: 0.24, sustain: 0, release: 0.1 }, fx: { bits: 10, downsample: 2 }, gain: -5 } },
    { id: 'crash', name: 'Crash', midi: 49, pitch: 100, length: 0.3, patch: { osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'lfsr', level: 0.3 }, filter: { type: 'bp', cutoff: 5000, resonance: 0.1 }, amp: { attack: 0.004, decay: 1.1, sustain: 0, release: 0.5 }, fx: { bits: 8, downsample: 2 }, gain: -8 } },
    { id: 'ride', name: 'Ride', midi: 51, pitch: 96, length: 0.1, patch: { osc1: { wave: 'lfsr', level: 0.6 }, osc2: { wave: 'noise', level: 0.3 }, filter: { type: 'bp', cutoff: 5500, resonance: 0.15 }, amp: { attack: 0.003, decay: 0.5, sustain: 0, release: 0.25 }, fx: { bits: 8, downsample: 2 }, gain: -9 } },
    { id: 'cowbell', name: 'Cowbell', midi: 56, pitch: 75, length: 0.05, patch: { osc1: { wave: 'square', level: 0.6 }, osc2: { wave: 'square', level: 0.5, semi: 7 }, filter: { type: 'lp', cutoff: 1800, resonance: 0.2 }, amp: { attack: 0.003, decay: 0.18, sustain: 0, release: 0.08 }, fx: { bits: 7, downsample: 3 }, gain: -13 } },
    { id: 'shaker', name: 'Shaker', midi: 70, pitch: 60, length: 0.03, patch: { osc1: { wave: 'pink', level: 0.9 }, filter: { type: 'bp', cutoff: 6000, resonance: 0.1 }, amp: { attack: 0.012, decay: 0.06, sustain: 0, release: 0.03 }, fx: { bits: 8, downsample: 2 }, gain: -2 } },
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
  { id: 'footstep', description: 'One step: soft thud plus a filtered scuff; the seed picks grass, dirt, stone or wood.' },
  { id: 'confirm', description: 'UI accept: two or three quick rising tones (third or fifth), bright and clean.' },
  { id: 'cancel', description: 'UI back or deny: a falling interval or a low double blip, slightly dark.' },
  { id: 'whoosh', description: 'Swing or pass-by: filtered noise that swells in and fades out while its band sweeps.' },
  { id: 'creature', description: 'Vocal chirp, call or growl with vibrato, a formant filter and an up-down contour; the seed sets the size.' },
  { id: 'glitch', description: 'Digital stutter: bit-crushed tones with random pitch jumps and dropouts.' },
  { id: 'jingle', description: 'Short reward fanfare: three to six notes in a major key that end high and ring.' },
  { id: 'magic', description: 'Spell sparkle: shimmering bell tones that sweep upward, with chorus or phaser and a little reverb.' },
  { id: 'impact', description: 'Something solid being struck: a short burst rings a resonating body; the seed picks wood, metal, glass or stone and its size.' },
  { id: 'random', description: 'A random category with strongly varied parameters.' },
];

interface LayerSpec { id: string; name: string; patch: Parameters<typeof makePatch>[0]; pitch: number; start?: number; length: number; velocity?: number; gain?: number; pan?: number; reverb?: number; delay?: number }
const layer = (spec: LayerSpec): SfxLayer => ({
  id: spec.id, name: spec.name, muted: false, locked: false, patch: makePatch(spec.patch),
  pitch: spec.pitch, start: spec.start ?? 0, length: spec.length, velocity: spec.velocity ?? 120,
  gain: spec.gain ?? 0, pan: spec.pan ?? 0, sends: { reverb: spec.reverb ?? 0, delay: spec.delay ?? 0 },
});

/** Jingle melodies in a major key: [semitones above the root, length in units]; the last note rings. */
const JINGLE_MOTIFS: [number, number][][] = [
  [[0, 1], [4, 1], [7, 1], [12, 1]],
  [[7, 1], [7, 1], [7, 1], [12, 1]],
  [[0, 1], [4, 1], [7, 1], [4, 1], [12, 1]],
  [[0, 1], [2, 1], [4, 1], [7, 1], [12, 1]],
  [[-5, 1], [0, 1], [4, 1], [7, 1], [12, 1]],
  [[7, 1], [4, 1], [7, 1], [12, 1], [16, 1]],
  [[0, 1], [0, 1], [4, 1], [7, 2], [12, 1]],
  [[4, 1], [7, 1], [12, 2], [11, 1], [12, 1], [16, 1]],
];
/** Pitch jumps of the glitch stutter in semitones; 0 twice so the base note recurs. */
const GLITCH_JUMPS = [-12, -7, -5, 0, 0, 3, 5, 7, 12, 19, 24];
const RANDOM_SOURCES = ['coin', 'laser', 'explosion', 'powerup', 'hit', 'jump', 'blip', 'alarm', 'footstep', 'confirm', 'cancel', 'whoosh', 'creature', 'glitch', 'jingle', 'magic', 'impact'] as const;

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
    case 'footstep': {
      const surface = pick(['grass', 'dirt', 'stone', 'wood'] as const);
      const soft = surface === 'grass' || surface === 'dirt';
      // The scuff carries the surface: dark outdoors, a bright short band on stone, a woody band on planks.
      const filter = surface === 'grass' ? { type: 'lp' as const, cutoff: r3(range(1800, 2800)), resonance: 0.1 }
        : surface === 'dirt' ? { type: 'lp' as const, cutoff: r3(range(700, 1200)), resonance: 0.1 }
          : surface === 'stone' ? { type: 'bp' as const, cutoff: r3(range(2500, 4000)), resonance: 0.25 }
            : { type: 'bp' as const, cutoff: r3(range(1000, 1800)), resonance: 0.3 };
      const scuffDecay = r3(soft ? range(0.06, 0.1) : range(0.035, 0.06));
      // Leaves and soil crackle: a fast random tremolo roughens the noise.
      const crunch = soft ? { shape: 'random' as const, rate: r3(range(35, 60)), amp: r3(range(0.3, 0.55)) } : {};
      const noise = surface === 'dirt' ? 'pink' as const : 'noise' as const;
      const layers = [
        layer({
          id: 'thud', name: 'Thud', pitch: whole(36, 43), length: 0.14, gain: surface === 'grass' ? -4 : soft ? -1 : -3,
          patch: {
            osc1: { wave: soft ? 'sine' : 'triangle', level: 0.9 }, pitchEnv: { amount: whole(5, 9), time: r3(range(0.025, 0.04)) },
            amp: { attack: 0.002, decay: r3(soft ? range(0.05, 0.08) : range(0.04, 0.06)), sustain: 0, release: 0.03 }, gain: -3,
          },
        }),
        layer({
          id: 'scuff', name: 'Scuff', pitch: 60, length: 0.16, gain: soft ? -2 : 0,
          patch: { osc1: { wave: noise, level: 0.9 }, filter, lfo: crunch, amp: { attack: 0.002, decay: scuffDecay, sustain: 0, release: 0.03 }, gain: -3 },
        }),
      ];
      if (surface === 'wood') layers.push(layer({
        id: 'knock', name: 'Knock', pitch: whole(50, 57), length: 0.12, gain: -2,
        patch: {
          osc1: { wave: 'triangle', level: 0.9 }, osc2: { wave: 'sine', level: 0.25, semi: 17, detune: 40 }, pitchEnv: { amount: 3, time: 0.02 },
          amp: { attack: 0, decay: r3(range(0.05, 0.08)), sustain: 0, release: 0.03 }, gain: -4,
        },
      }));
      else if (surface === 'stone') layers.push(layer({
        id: 'grit', name: 'Grit', pitch: whole(90, 100), start: r3(range(0.008, 0.02)), length: 0.05, gain: -6,
        patch: { osc1: { wave: 'lfsr', level: 0.8 }, filter: { type: 'hp', cutoff: 5000 }, amp: { attack: 0, decay: r3(range(0.02, 0.03)), sustain: 0, release: 0.02 }, gain: -4 },
      }));
      // Heel, then toe: a quieter second scuff.
      else if (chance(0.7)) layers.push(layer({
        id: 'toe', name: 'Toe', pitch: 60, start: r3(range(0.035, 0.06)), length: 0.1, gain: -6,
        patch: { osc1: { wave: noise, level: 0.9 }, filter, lfo: crunch, amp: { attack: 0.002, decay: r3(scuffDecay * 0.7), sustain: 0, release: 0.03 }, gain: -3 },
      }));
      return layers;
    }
    case 'confirm': {
      const steps = pick([[0, 4], [0, 7], [0, 4, 7], [0, 7, 12]]);
      const top = steps[steps.length - 1];
      const pitch = whole(74, 81) - (top === 12 ? 5 : 0);
      const rate = r3(range(15, 20));
      const tone = pick(['square', 'square', 'triangle', 'sine'] as const);
      const lastAt = r3((steps.length - 1) / rate);
      const layers = [layer({
        id: 'tones', name: 'Tones', pitch, length: r3(lastAt + range(0.045, 0.07)), gain: 0,
        patch: {
          osc1: { wave: tone, level: 0.8, duty: pick([0.5, 0.25]) }, osc2: { wave: 'sine', level: tone === 'square' ? 0.15 : 0.3, semi: 12 },
          arp: { steps, rate, loop: false },
          amp: { attack: 0, decay: 0.12, sustain: 0.45, release: 0.05 }, gain: tone === 'square' ? -5 : -3,
        },
      })];
      if (chance(0.5)) layers.push(layer({
        id: 'shine', name: 'Shine', pitch: pitch + top + 12, start: lastAt, length: 0.03, gain: -9,
        patch: { osc1: { wave: 'sine', level: 0.8 }, amp: { attack: 0, decay: 0.06, sustain: 0, release: 0.03 }, gain: -3 },
      }));
      return layers;
    }
    case 'cancel': {
      const tone = pick(['square', 'square', 'triangle'] as const);
      const patch = {
        osc1: { wave: tone, level: 0.8, duty: 0.5 }, filter: { type: 'lp' as const, cutoff: r3(range(1200, 2200)), resonance: 0.1 },
        amp: { attack: 0, decay: 0.08, sustain: 0.5, release: 0.04 }, gain: tone === 'square' ? -4 : -2,
      };
      if (chance(0.5)) {
        // A falling interval (minor third "uh-oh", major third, fourth or fifth), sometimes sagging a semitone.
        const rate = r3(range(11, 16));
        return [layer({
          id: 'tones', name: 'Tones', pitch: whole(64, 71), length: r3(1 / rate + range(0.06, 0.1)), gain: 0,
          patch: { ...patch, arp: { steps: [0, -pick([3, 4, 5, 7])], rate, loop: false }, pitchEnv: chance(0.5) ? { amount: 0, target: -1, time: 0.15, curve: 1 } : {} },
        })];
      }
      // A low double blip, the second one the same or a little lower.
      const pitch = whole(55, 62);
      const blip = r3(range(0.04, 0.06));
      return [
        layer({ id: 'blip1', name: 'Blip 1', pitch, length: blip, gain: 0, patch }),
        layer({ id: 'blip2', name: 'Blip 2', pitch: pitch - pick([0, 0, 1, 2]), start: r3(blip + range(0.025, 0.04)), length: blip, gain: -1, patch }),
      ];
    }
    case 'whoosh': {
      // A quick fade in (never a hard attack), then a longer fade out; the gate ends once the fade is inaudible.
      const swell = r3(range(0.05, 0.14));
      const fade = r3(range(0.18, 0.42));
      const length = r3(swell + fade * 1.15);
      const shape = pick(['pass', 'pass', 'rise', 'fall'] as const);
      const sweep = r3(swell + fade);
      const layers = [layer({
        id: 'air', name: 'Air', pitch: 60, length, gain: 0,
        patch: {
          osc1: { wave: pick(['noise', 'noise', 'pink'] as const), level: 0.9 },
          // pass: the band opens with the swell and closes with the fade; rise and fall: the band follows a pitch sweep.
          filter: shape === 'pass'
            ? { type: 'bp', cutoff: r3(range(300, 600)), resonance: r3(range(0.25, 0.45)), envAmount: whole(28, 40), env: { attack: r3(swell * range(1, 1.6)), decay: fade, sustain: 0, release: 0.1 } }
            : { type: 'bp', cutoff: r3(range(900, 1600)), resonance: r3(range(0.2, 0.4)), keyTrack: 1 },
          pitchEnv: shape === 'rise' ? { amount: -whole(14, 20), target: whole(4, 10), time: sweep, curve: 1 }
            : shape === 'fall' ? { amount: whole(10, 16), target: -whole(8, 14), time: sweep, curve: 1 } : {},
          amp: { attack: swell, decay: fade, sustain: 0, release: 0.08 },
          fx: chance(0.35) ? { phaser: r3(range(0.4, 0.8)), phaserRate: r3(range(1.5, 4)) } : {},
          gain: shape === 'pass' ? 3 : 7,
        },
      })];
      if (chance(0.5)) layers.push(layer({
        id: 'body', name: 'Body', pitch: 60, length, gain: -4,
        patch: { osc1: { wave: 'pink', level: 0.9 }, filter: { type: 'lp', cutoff: r3(range(250, 450)), resonance: 0.15 }, amp: { attack: r3(swell * 1.2), decay: r3(fade * 0.8), sustain: 0, release: 0.08 }, gain: 0 },
      }));
      return layers;
    }
    case 'creature': {
      const size = random();
      const kind = size < 0.35 ? 'chirp' : size < 0.7 ? 'call' : 'growl';
      const length = r3(kind === 'chirp' ? range(0.12, 0.25) : kind === 'call' ? range(0.25, 0.45) : range(0.35, 0.55));
      const pitch = kind === 'chirp' ? whole(76, 86) : kind === 'call' ? whole(55, 66) : whole(40, 47);
      // Up-down contour as a pitch macro: rise to a peak somewhere in the first half, then fall below the start.
      const count = Math.max(8, Math.min(whole(12, 20), Math.floor(length * 100)));
      const height = kind === 'chirp' ? range(4, 9) : kind === 'call' ? range(3, 6) : range(2, 4);
      const gamma = Math.log(0.5) / Math.log(range(0.3, 0.6));
      const end = -range(1, kind === 'growl' ? 5 : 3);
      const contour = Array.from({ length: count }, (_, i) => { const x = i / (count - 1); return Math.round((height * Math.sin(Math.PI * x ** gamma) + end * x * x) * 10) / 10; });
      const formant = r3(kind === 'chirp' ? range(1800, 3200) : kind === 'call' ? range(700, 1400) : range(350, 700));
      const layers = [layer({
        id: 'voice', name: 'Voice', pitch, length, gain: 0,
        patch: {
          osc1: { wave: kind === 'chirp' ? 'square' : 'saw', level: 0.8, duty: pick([0.25, 0.125]) },
          // The growl's sub pulse switches early in its first cycle, so the low voice speaks at once.
          osc2: kind === 'growl' ? { wave: 'square', level: 0.4, semi: -12, duty: 0.3 } : { wave: 'saw', level: kind === 'call' ? 0.4 : 0, detune: whole(8, 15) },
          seq: { pitch: contour, rate: r3(count / (length * 0.9)) },
          // A growl barks: it starts a few semitones high and drops into the voice.
          pitchEnv: kind === 'growl' ? { amount: whole(5, 9), time: r3(range(0.04, 0.07)) } : {},
          // Chirps trill, calls waver, growls rattle (fast random pitch and level).
          lfo: kind === 'growl' ? { shape: pick(['random', 'square'] as const), rate: r3(range(25, 40)), pitch: r3(range(0.4, 1.2)), amp: r3(range(0.3, 0.5)) }
            : { shape: 'sine', rate: r3(kind === 'chirp' ? range(12, 20) : range(7, 12)), pitch: r3(kind === 'chirp' ? range(0.6, 1.5) : range(0.3, 0.8)) },
          filter: { type: 'bp', cutoff: formant, resonance: r3(range(0.35, 0.55)), envAmount: kind === 'call' ? whole(8, 14) : 0, env: { attack: 0.06, decay: 0.2, sustain: 0.3, release: 0.1 } },
          amp: { attack: kind === 'growl' ? 0.005 : 0.003, decay: 0.12, sustain: 0.75, release: r3(range(0.05, 0.1)) },
          fx: kind === 'growl' ? { drive: r3(range(0.15, 0.3)) } : {},
          // The narrow formant band leaves less of a chirp or call than of a growl's rich spectrum.
          gain: kind === 'growl' ? -2 : kind === 'call' ? 1 : 2,
        },
      })];
      if (chance(kind === 'chirp' ? 0.3 : 0.6)) layers.push(layer({
        id: 'breath', name: 'Breath', pitch: 60, length, gain: -10,
        patch: { osc1: { wave: 'noise', level: 0.8 }, filter: { type: 'bp', cutoff: r3(formant * 1.5), resonance: 0.3 }, amp: { attack: 0.01, decay: 0.15, sustain: 0.6, release: 0.08 }, gain: 0 },
      }));
      return layers;
    }
    case 'glitch': {
      const length = r3(range(0.1, 0.4));
      // 4-16 macro steps that fill the gate exactly, at most 60 per second.
      const count = Math.max(4, Math.min(Math.round(length * range(18, 40)), Math.floor(length * 60)));
      const rate = r3(count / length);
      const jumps = Array.from({ length: count }, (_, i) => i === 0 ? 0 : pick(GLITCH_JUMPS));
      // Dropouts; the first and last steps sound, so the effect starts at once and is not cut short.
      const gates = Array.from({ length: count }, (_, i) => i === 0 || i === count - 1 ? 1 : pick([1, 1, 0.8, 0.5, 0, 0]));
      // A random single-cycle wave at full scale on 4-bit-like levels; the second half mirrors the first, so it carries no DC.
      const raw = Array.from({ length: pick([4, 8]) }, () => range(0.15, 1) * (chance(0.5) ? 1 : -1));
      const scale = 1 / Math.max(...raw.map(Math.abs));
      const half = raw.map(value => r3(Math.round(value * scale * 7) / 7));
      const table = [...half, ...half.map(value => -value)];
      const wave = pick(['square', 'saw', 'table', 'table'] as const);
      const repeat = whole(15, 30);
      const layers = [layer({
        id: 'data', name: 'Data', pitch: whole(60, 79), length, gain: 0,
        patch: {
          osc1: { wave, level: 0.8, duty: pick([0.5, 0.25]), table: wave === 'table' ? table : [] },
          seq: { pitch: jumps, volume: gates, rate },
          // Some seeds ratchet: the pitch envelope restarts many times a second.
          pitchEnv: chance(0.4) ? { amount: whole(12, 24), time: r3(0.9 / repeat), repeat, curve: 1 } : {},
          amp: { attack: 0, decay: 0.2, sustain: 0.8, release: 0.02 },
          fx: { bits: whole(4, 6), downsample: whole(3, 12) },
          gain: -4,
        },
      })];
      if (chance(0.6)) layers.push(layer({
        id: 'crackle', name: 'Crackle', pitch: whole(80, 105), length: r3(length * range(0.5, 1)), gain: -6,
        patch: {
          osc1: { wave: 'lfsr', level: 0.8 }, filter: { type: 'hp', cutoff: 1500 },
          seq: { volume: Array.from({ length: Math.min(32, count * 2) }, () => pick([1, 0, 0, 0.6])), rate: r3(rate * 2) },
          amp: { attack: 0, decay: 0.3, sustain: 0.7, release: 0.02 }, fx: { bits: 4, downsample: whole(2, 6) }, gain: -4,
        },
      }));
      return layers;
    }
    case 'jingle': {
      const motif = pick(JINGLE_MOTIFS);
      const unit = r3(range(0.07, 0.1));
      const root = whole(67, 76);
      // Two macro steps per unit: each note starts at full level and dips, so repeated notes are heard as new ones.
      const pitches: number[] = [], levels: number[] = [];
      motif.forEach(([semi, units], index) => {
        const last = index === motif.length - 1;
        const shape = units > 1 ? [1, 0.8, 0.65, 0.55] : [1, 0.62];
        for (let step = 0; step < (last ? 1 : units * 2); step++) { pitches.push(semi); levels.push(last ? 1 : shape[step]); }
      });
      const finalAt = r3(motif.slice(0, -1).reduce((sum, [, units]) => sum + units, 0) * unit);
      const top = root + motif[motif.length - 1][0];
      const reverb = r3(range(0.08, 0.16));
      const layers = [layer({
        id: 'lead', name: 'Lead', pitch: root, length: r3(finalAt + range(0.15, 0.25)), gain: 0, reverb,
        patch: {
          osc1: { wave: pick(['square', 'square', 'triangle'] as const), level: 0.8, duty: pick([0.5, 0.25]) },
          osc2: { wave: 'square', level: 0.2, semi: 12, duty: 0.125 },
          seq: { pitch: pitches, volume: chance(0.3) ? [] : levels, rate: r3(2 / unit) },
          amp: { attack: 0, decay: 0.3, sustain: 0.6, release: r3(range(0.22, 0.32)) },
          gain: -5,
        },
      })];
      if (chance(0.7)) layers.push(layer({
        id: 'bell', name: 'Bell', pitch: top + (top + 12 <= 98 ? 12 : 0), start: finalAt, length: 0.05, gain: -8, reverb,
        patch: { osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'sine', level: 0, semi: 19, detune: 14 }, fm: 2.5, amp: { attack: 0, decay: r3(range(0.35, 0.55)), sustain: 0, release: 0.3 }, gain: -6 },
      }));
      return layers;
    }
    case 'magic': {
      const pitch = whole(79, 86);
      const length = r3(range(0.3, 0.55));
      const reverb = r3(range(0.15, 0.3));
      const shimmer = pick([[0, 4, 7, 11], [0, 7, 12, 16], [0, 4, 7, 12, 16, 19], [0, 2, 4, 6, 8, 10], [0, 5, 7, 12]]);
      const layers = [layer({
        id: 'sparkle', name: 'Sparkle', pitch, length, gain: 0, reverb,
        patch: {
          osc1: { wave: 'sine', level: 0.9 }, osc2: { wave: 'sine', level: 0, semi: pick([12, 19, 24]), detune: whole(-8, 8) }, fm: r3(range(1, 2.5)),
          arp: { steps: shimmer, rate: r3(range(18, 30)), loop: true },
          // The upward sweep starts slowly and accelerates.
          pitchEnv: { amount: -whole(5, 12), target: whole(2, 7), time: r3(length + range(0.1, 0.3)), curve: r3(range(0.6, 1)) },
          amp: { attack: 0.002, decay: r3(range(0.35, 0.6)), sustain: 0.2, release: r3(range(0.25, 0.4)) },
          fx: chance(0.5) ? { chorus: r3(range(0.4, 0.7)) } : { phaser: r3(range(0.5, 0.9)), phaserRate: r3(range(2, 5)) },
          gain: -5,
        },
      })];
      if (chance(0.7)) layers.push(layer({
        id: 'twinkle', name: 'Twinkle', pitch: pitch + 12, start: r3(range(0.03, 0.08)), length: r3(length * 0.8), gain: -8, reverb,
        patch: {
          osc1: { wave: 'triangle', level: 0.8 }, lfo: { shape: 'random', rate: r3(range(14, 22)), pitch: r3(range(2, 5)), amp: 0.6 },
          pitchEnv: { amount: 0, target: whole(3, 7), time: length, curve: 1 },
          amp: { attack: 0.002, decay: 0.25, sustain: 0.2, release: 0.2 }, fx: { chorus: 0.5 }, gain: -5,
        },
      }));
      if (chance(0.4)) layers.push(layer({
        id: 'dust', name: 'Dust', pitch: 60, length, gain: -12,
        patch: { osc1: { wave: 'noise', level: 0.8 }, filter: { type: 'hp', cutoff: r3(range(6000, 9000)) }, amp: { attack: 0.04, decay: 0.3, sustain: 0, release: 0.15 }, fx: { phaser: 0.6, phaserRate: 3 }, gain: 0 },
      }));
      return layers;
    }
    case 'impact': {
      const material = pick(['wood', 'metal', 'glass', 'stone'] as const);
      // Size sets the pitch of the body and how long it rings; stone is a damped block that only knocks.
      const size = random();
      const freq = r3(material === 'wood' ? range(140, 520) : material === 'metal' ? range(180, 900) : material === 'glass' ? range(900, 2600) : range(260, 620));
      const decay = r3(material === 'wood' ? range(0.07, 0.2) : material === 'metal' ? range(0.5, 1.3) : material === 'glass' ? range(0.35, 0.9) : range(0.03, 0.06));
      const body = material === 'stone' ? 'wood' as const : material;
      // The strike: a few milliseconds of noise, darker for a soft mallet; everything after it is the body ringing.
      const strike = r3(range(0.003, 0.008));
      const layers = [layer({
        id: 'body', name: 'Body', pitch: 60, length: 0.02, gain: material === 'metal' ? 4 : material === 'glass' ? 5 : material === 'wood' ? 1 : -3,
        patch: {
          osc1: { wave: 'noise', level: 1 }, filter: { type: 'lp', cutoff: r3(material === 'glass' ? range(7000, 12000) : material === 'stone' ? range(2500, 4500) : range(3000, 9000)), resonance: 0.1 },
          amp: { attack: 0, decay: strike, sustain: 0, release: strike },
          body: { material: body, mix: 1, freq, decay, tone: r3(material === 'wood' ? range(0.35, 0.6) : material === 'stone' ? range(0.5, 0.8) : range(0.6, 0.95)) },
          gain: 6,
        },
      })];
      if (material === 'wood' || material === 'stone' || (material === 'metal' && size < 0.5)) layers.push(layer({
        // The weight behind the blow: a low thump that drops a few semitones.
        id: 'thump', name: 'Thump', pitch: whole(34, 46), length: 0.05, gain: material === 'stone' ? -7 : -6,
        patch: { osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: whole(5, 10), time: r3(range(0.02, 0.04)) }, amp: { attack: 0.001, decay: r3(range(0.05, 0.09)), sustain: 0, release: 0.04 }, gain: -3 },
      }));
      if (material === 'stone') layers.push(layer({
        id: 'grit', name: 'Grit', pitch: whole(88, 100), start: r3(range(0.004, 0.012)), length: 0.04, gain: -11,
        patch: { osc1: { wave: 'lfsr', level: 0.8 }, filter: { type: 'hp', cutoff: 4000 }, amp: { attack: 0, decay: r3(range(0.02, 0.035)), sustain: 0, release: 0.02 }, gain: -4 },
      }));
      else if (material !== 'wood' && chance(0.6)) layers.push(layer({
        // A second, smaller piece rings a little later and out of tune with the first: a clang or a clink.
        id: 'ring', name: 'Ring', pitch: 60, start: r3(range(0.006, 0.02)), length: 0.02, gain: material === 'metal' ? 1 : 0,
        patch: {
          osc1: { wave: 'noise', level: 1 }, filter: { type: 'lp', cutoff: 10000, resonance: 0.1 }, amp: { attack: 0, decay: 0.004, sustain: 0, release: 0.004 },
          body: { material, mix: 1, freq: r3(freq * range(1.3, 1.9)), decay: r3(decay * range(0.5, 0.8)), tone: r3(range(0.7, 1)) }, gain: 6,
        },
      }));
      return layers;
    }
    case 'random': {
      const source = pick(RANDOM_SOURCES);
      // The timbre varies strongly; the level stays within 3 dB of the source, a percussive start stays immediate and
      // the tail at most doubles, so the result is still a usable one-shot.
      return generateSfx(source, mixSeed(seed, 77)).map(item => {
        const patch = mutatePatch(item.patch, 0.35, random);
        const { amp, gain } = item.patch;
        patch.gain = Math.min(gain + 3, Math.max(gain - 3, patch.gain));
        if (amp.attack < 0.02) patch.amp.attack = Math.min(patch.amp.attack, 0.01);
        patch.amp.decay = Math.min(patch.amp.decay, amp.decay * 2);
        patch.amp.release = Math.min(patch.amp.release, amp.release * 2);
        return { ...item, patch };
      });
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
