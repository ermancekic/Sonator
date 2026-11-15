// Documents in the shape they were saved in before unison, the resonating body, variation, drive types, the tone
// filter, the reverb type, the pre-delay and the master clipper existed. sound-design.test.ts renders them through the
// migration and compares the samples with hashes taken from the engine of that time.
import type { makePatch } from '../src/patch.js';
import type { MusicDocument, Patch, SfxDocument } from '../src/types.js';

type MakePatch = typeof makePatch;
const ADDED_GROUPS = ['unison', 'body', 'vary'] as const;

/** A patch as an earlier version wrote it: without the parameters added since. */
function saved(patch: Patch): Patch {
  const old = structuredClone(patch) as unknown as Record<string, Record<string, unknown>>;
  for (const group of ADDED_GROUPS) delete old[group];
  delete old.filter.velocity; delete old.fx.driveType; delete old.fx.tone;
  return old as unknown as Patch;
}
const OLD_MASTER = { gain: 3, reverb: { size: 0.6, damp: 0.4, level: 0.5 }, delay: { time: 0.12, feedback: 0.4, level: 0.4 }, limiter: true };

/** Three layers that pass through every stage an older sound could use. */
export function legacySound(make: MakePatch): SfxDocument {
  const layer = (id: string, patch: Patch, pitch: number, start: number, length: number, reverb: number, delay: number) =>
    ({ id, name: id, muted: false, locked: false, patch: saved(patch), pitch, start, length, velocity: 110, gain: -3, pan: id === 'noise' ? 0.4 : -0.2, sends: { reverb, delay } });
  return {
    kind: 'sfx', schemaVersion: 1, seed: 77, master: structuredClone(OLD_MASTER),
    layers: [
      layer('tone', make({
        osc1: { wave: 'saw', level: 0.7, detune: -8 }, osc2: { wave: 'square', level: 0.5, semi: 12, detune: 9, duty: 0.3 },
        filter: { type: 'lp', cutoff: 900, resonance: 0.5, envAmount: 36, keyTrack: 0.4, env: { attack: 0.005, decay: 0.2, sustain: 0.2, release: 0.15 } },
        lfo: { shape: 'sine', rate: 6, delay: 0.05, pitch: 0.3, duty: 0.1 }, arp: { steps: [0, 7, 12], rate: 14, loop: true },
        amp: { attack: 0.003, decay: 0.2, sustain: 0.6, release: 0.2 }, fx: { drive: 0.4, chorus: 0.5 }, gain: -8,
      }), 57, 0, 0.35, 0.4, 0.3),
      layer('noise', make({
        osc1: { wave: 'noise', level: 0.8 }, osc2: { wave: 'pink', level: 0.5 }, filter: { type: 'hp', cutoff: 1200, resonance: 0.2 },
        amp: { attack: 0, decay: 0.18, sustain: 0, release: 0.1 }, fx: { bits: 6, downsample: 3, phaser: 0.6, phaserRate: 2 }, gain: -10,
      }), 60, 0.05, 0.1, 0.2, 0),
      layer('bell', make({
        osc1: { wave: 'sine', level: 1 }, osc2: { wave: 'table', level: 0.2, semi: 19, table: [0.2, 0.9, 0.4, -0.3, -0.9, -0.5, 0.1, 0.6] }, fm: 3,
        pitchEnv: { amount: 12, time: 0.08, target: -2, curve: 1.5 }, seq: { volume: [1, 0.7, 0.9, 0.5], rate: 30, loop: 1 },
        amp: { attack: 0.001, decay: 0.4, sustain: 0, release: 0.3 }, gain: -9,
      }), 76, 0.12, 0.2, 0.5, 0.4),
    ],
  } as unknown as SfxDocument;
}

/** Two bars with a gliding bass that ducks under a two-lane drum track, with inserts and automation. */
export function legacySong(make: MakePatch): MusicDocument {
  const bass = make({
    osc1: { wave: 'saw', level: 0.9 }, glide: 0.06,
    filter: { type: 'lp', cutoff: 300, resonance: 0.7, envAmount: 40, keyTrack: 0.3, env: { attack: 0.001, decay: 0.2, sustain: 0.1, release: 0.1 } },
    amp: { attack: 0.002, decay: 0.3, sustain: 0.7, release: 0.06 }, fx: { drive: 0.35 }, gain: -12,
  });
  const kick = make({ osc1: { wave: 'sine', level: 1 }, pitchEnv: { amount: 28, time: 0.06 }, amp: { attack: 0, decay: 0.3, sustain: 0, release: 0.1 }, fx: { drive: 0.25 }, gain: -3 });
  const hat = make({ osc1: { wave: 'noise', level: 0.9 }, filter: { type: 'hp', cutoff: 7500 }, amp: { attack: 0, decay: 0.04, sustain: 0, release: 0.02 }, gain: -9 });
  const note = (start: number, length: number, pitch: number, velocity = 100, glide = false) => ({ start, length, pitch, velocity, ...(glide ? { glide: true } : {}) });
  return {
    kind: 'music', schemaVersion: 1, seed: 5, bpm: 132, timeSignature: [4, 4], key: { tonic: 'A', scale: 'minor' }, swing: 0.2, bars: 2, loop: null,
    master: structuredClone(OLD_MASTER),
    tracks: [
      {
        id: 'drums', name: 'Drums', kind: 'drums', volume: -2, pan: 0, muted: false, locked: false, sends: { reverb: 0.1, delay: 0 },
        kit: { lanes: [
          { id: 'kick', name: 'Kick', midi: 36, patch: saved(kick), pitch: 33, length: 0.08, gain: 0, pan: 0 },
          { id: 'hat', name: 'Hat', midi: 42, patch: saved(hat), pitch: 60, length: 0.02, gain: 0, pan: 0.2 },
        ] },
        patterns: [{ id: 'A', name: 'A', bars: 1, notes: [0, 96, 192, 288].map(start => note(start, 24, 36)).concat([48, 72, 144, 240, 336].map(start => note(start, 12, 42, 80))) }],
        clips: [{ bar: 1, patternId: 'A' }, { bar: 2, patternId: 'A' }],
        inserts: { comp: { threshold: -18, ratio: 4, attack: 0.005, release: 0.1, makeup: 2 } },
      },
      {
        id: 'bass', name: 'Bass', kind: 'synth', patch: saved(bass), polyphony: 1, volume: -4, pan: 0, muted: false, locked: false, sends: { reverb: 0.15, delay: 0.25 },
        patterns: [{ id: 'A', name: 'A', bars: 2, notes: [note(0, 48, 33, 120), note(48, 24, 45), note(96, 48, 33, 100, true), note(168, 24, 40), note(240, 72, 36, 110, true), note(384, 96, 31), note(528, 48, 43, 100, true), note(624, 96, 33)] }],
        clips: [{ bar: 1, patternId: 'A' }],
        automation: [{ param: 'cutoff', points: [{ bar: 1, value: -6 }, { bar: 3, value: 18 }], curve: 'linear' }],
        inserts: { eq: { lowGain: 2, lowFreq: 120, midGain: -3, midFreq: 800, midQ: 1, highGain: -6, highFreq: 5000 }, duck: { source: 'drums', amount: 8, release: 0.12 } },
      },
    ],
  } as unknown as MusicDocument;
}
