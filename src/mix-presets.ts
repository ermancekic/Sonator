// Browser-safe. Mix presets per style: send levels, insert effects and master effects by track role. They are a
// starting point that balance_mix then levels; every value stays editable afterwards.
import type { CompInsert, EqInsert, Master, MusicDocument, Operation, TrackRole } from './types.js';

interface RoleMix { reverb?: number; delay?: number; eq?: Partial<EqInsert>; comp?: Partial<CompInsert>; duck?: { amount: number; release: number } }
export interface MixPreset {
  description: string;
  /** Master effects; delay.time may be a fraction of a beat (beats) instead of seconds. clip (dB) is 0 unless the style is clipped loud. */
  master: { reverb?: Partial<Master['reverb']>; delay?: { beats?: number; feedback?: number; level?: number }; clip?: number };
  roles: Partial<Record<TrackRole, RoleMix>>;
  /** Cut lows on everything but bass and drums so they own the low end (dB at the frequency). */
  lowCut?: { gain: number; freq: number };
  /**
   * Balance against the drum track instead of the melody: it keeps its volume and everything else is placed against
   * it. Ducking follows the level of its source, so a style whose mix hangs on the kick must not turn the kick down.
   */
  anchor?: 'drums';
  /** Levels by role in dB against the anchor, where the style departs from the general balance table. */
  balance?: Partial<Record<TrackRole, number>>;
}

const lofiTop: Partial<EqInsert> = { highGain: -8, highFreq: 6000 };
export const MIX_PRESETS: Record<string, MixPreset> = {
  chiptune: {
    description: 'Dry and direct like a console: almost no reverb, no delay, a gentle low cut on the leads.',
    master: { reverb: { size: 0.3, damp: 0.6, level: 0.2, type: 'hall', predelay: 0 }, delay: { level: 0 } },
    roles: { melody: { reverb: 0.05 }, counter: { reverb: 0.05 }, arp: { reverb: 0.03 } },
    lowCut: { gain: -6, freq: 150 },
  },
  synthwave: {
    description: 'Wide and glossy: big reverb on pads and lead, a dotted-eighth delay, bass and pads ducking under the kick.',
    master: { reverb: { size: 0.75, damp: 0.4, level: 0.4, type: 'hall', predelay: 0.02 }, delay: { beats: 0.75, feedback: 0.4, level: 0.3 } },
    roles: {
      melody: { reverb: 0.3, delay: 0.25 }, counter: { reverb: 0.25, delay: 0.15 }, pad: { reverb: 0.45, duck: { amount: 8, release: 0.18 } },
      harmony: { reverb: 0.3, duck: { amount: 5, release: 0.15 } }, arp: { reverb: 0.2, delay: 0.2 }, bass: { duck: { amount: 6, release: 0.12 } }, drums: { reverb: 0.12 },
    },
    lowCut: { gain: -12, freq: 180 },
  },
  lofi: {
    description: 'Warm and dusty: darkened highs, a small room, keys and pads breathing with the kick, gently compressed drums.',
    master: { reverb: { size: 0.35, damp: 0.7, level: 0.3, type: 'hall', predelay: 0.01 }, delay: { beats: 0.5, feedback: 0.3, level: 0.15 } },
    roles: {
      melody: { reverb: 0.2, eq: lofiTop }, counter: { reverb: 0.2, eq: lofiTop }, harmony: { reverb: 0.2, eq: lofiTop, duck: { amount: 4, release: 0.2 } },
      pad: { reverb: 0.3, eq: lofiTop, duck: { amount: 4, release: 0.2 } }, arp: { reverb: 0.15, eq: lofiTop }, bass: { eq: { highGain: -6, highFreq: 3000 } },
      drums: { eq: { highGain: -6, highFreq: 7000 }, comp: { threshold: -18, ratio: 3, attack: 0.008, release: 0.12 } }, texture: { reverb: 0.2 },
    },
    lowCut: { gain: -9, freq: 160 },
  },
  orchestral: {
    description: 'A large hall: long reverb, strong sends on pads and melody, little on the bass, no ducking.',
    master: { reverb: { size: 0.85, damp: 0.35, level: 0.45, type: 'hall', predelay: 0.03 }, delay: { level: 0 } },
    roles: { melody: { reverb: 0.35 }, counter: { reverb: 0.35 }, harmony: { reverb: 0.4 }, pad: { reverb: 0.5 }, arp: { reverb: 0.3 }, bass: { reverb: 0.15 }, drums: { reverb: 0.2 }, percussion: { reverb: 0.25 } },
    lowCut: { gain: -9, freq: 120 },
  },
  rock: {
    description: 'Punchy and present: compressed drums and bass, a short room, little delay.',
    master: { reverb: { size: 0.4, damp: 0.5, level: 0.25, type: 'hall', predelay: 0.01 }, delay: { beats: 0.5, feedback: 0.2, level: 0.1 } },
    roles: {
      drums: { reverb: 0.15, comp: { threshold: -20, ratio: 4, attack: 0.005, release: 0.1, makeup: 2 } }, bass: { comp: { threshold: -18, ratio: 3, attack: 0.01, release: 0.15 } },
      melody: { reverb: 0.2, delay: 0.1 }, harmony: { reverb: 0.15 }, counter: { reverb: 0.15 },
    },
    lowCut: { gain: -9, freq: 150 },
  },
  edm: {
    description: 'Club pump: bass, pads and arpeggios ducking hard under the kick, compressed drums, a dotted-eighth delay.',
    master: { reverb: { size: 0.6, damp: 0.45, level: 0.35, type: 'hall', predelay: 0.015 }, delay: { beats: 0.75, feedback: 0.35, level: 0.25 } },
    roles: {
      bass: { duck: { amount: 8, release: 0.12 } }, pad: { reverb: 0.35, duck: { amount: 10, release: 0.15 } }, arp: { reverb: 0.2, delay: 0.2, duck: { amount: 6, release: 0.12 } },
      harmony: { reverb: 0.25, duck: { amount: 6, release: 0.14 } }, melody: { reverb: 0.25, delay: 0.2 }, drums: { comp: { threshold: -16, ratio: 4, attack: 0.004, release: 0.08, makeup: 2 } },
    },
    lowCut: { gain: -12, freq: 200 },
  },
  techno: {
    description: 'Hard techno and rave: the kick keeps its level and everything else is balanced against it and ducks deep under it, the bass stays dry and low, stabs and leads get a short dark room and a quick echo, and the master is pushed 6 dB into the clipper. Put the kick on a drum track of its own with the role drums and hats and percussion on a second one with the role percussion.',
    master: { reverb: { size: 0.35, damp: 0.6, level: 0.3, type: 'hall', predelay: 0.008 }, delay: { beats: 0.75, feedback: 0.3, level: 0.2 }, clip: 6 },
    roles: {
      bass: { duck: { amount: 14, release: 0.1 }, eq: { highGain: -6, highFreq: 2500 } },
      melody: { reverb: 0.2, delay: 0.18, duck: { amount: 5, release: 0.1 } }, counter: { reverb: 0.2, delay: 0.15, duck: { amount: 5, release: 0.1 } },
      harmony: { reverb: 0.25, duck: { amount: 7, release: 0.12 } }, pad: { reverb: 0.35, duck: { amount: 10, release: 0.14 } },
      arp: { reverb: 0.15, delay: 0.2, duck: { amount: 6, release: 0.1 } }, texture: { reverb: 0.3, duck: { amount: 8, release: 0.14 } }, fx: { reverb: 0.35, delay: 0.2 },
      // No compressor on the kick: it is clipped flat already, and a compressor would only let its click through and turn its body down.
      drums: { reverb: 0.04 }, percussion: { reverb: 0.12, duck: { amount: 4, release: 0.08 } },
    },
    lowCut: { gain: -12, freq: 220 },
    anchor: 'drums',
    // The bass is as loud as the kick before it ducks; in the mix the kick pushes it down by up to 14 dB.
    balance: { drums: 0, bass: 0, melody: -4, counter: -6, percussion: -7, arp: -7, harmony: -8, pad: -9, fx: -8, texture: -12 },
  },
  ambient: {
    description: 'Floating: very long reverb and echoes, soft dynamics, nothing ducks.',
    master: { reverb: { size: 0.95, damp: 0.3, level: 0.5, type: 'hall', predelay: 0.04 }, delay: { beats: 1.5, feedback: 0.5, level: 0.35 } },
    roles: { melody: { reverb: 0.5, delay: 0.35 }, counter: { reverb: 0.5, delay: 0.3 }, pad: { reverb: 0.6, delay: 0.2 }, harmony: { reverb: 0.5 }, arp: { reverb: 0.45, delay: 0.4 }, bass: { reverb: 0.2 }, texture: { reverb: 0.5 } },
    lowCut: { gain: -6, freq: 120 },
  },
};
export const MIX_PRESET_NAMES = Object.keys(MIX_PRESETS);

/** The track the others duck under: the first audible one with the role drums, else the first drum track. */
export const drumTrack = (doc: MusicDocument, roles: Map<string, TrackRole>) =>
  doc.tracks.find(track => !track.muted && roles.get(track.id) === 'drums') ?? doc.tracks.find(track => !track.muted && track.kind === 'drums');

/**
 * How balance_mix should level a song for a preset: the track that keeps its volume (undefined: the melody) and the
 * offsets of single tracks against it.
 */
export function mixPresetBalance(doc: MusicDocument, name: string, roles: Map<string, TrackRole>): { reference?: string; targets: Record<string, number> } {
  const preset = MIX_PRESETS[name];
  const targets: Record<string, number> = {};
  for (const track of doc.tracks) {
    const offset = preset?.balance?.[roles.get(track.id) ?? 'counter'];
    if (offset !== undefined) targets[track.id] = offset;
  }
  return { ...(preset?.anchor === 'drums' && drumTrack(doc, roles) ? { reference: drumTrack(doc, roles)!.id } : {}), targets };
}

/** The operations that apply a mix preset to a song whose tracks have the given roles. */
export function mixPresetOperations(doc: MusicDocument, name: string, roles: Map<string, TrackRole>): Operation[] {
  const preset = MIX_PRESETS[name];
  if (!preset) throw new Error(`UNKNOWN_PRESET: There is no mix preset ${name}. Presets: ${MIX_PRESET_NAMES.join(', ')}.`);
  const operations: Operation[] = [];
  const drums = drumTrack(doc, roles);
  const beat = 60 / doc.bpm;
  const delay = preset.master.delay;
  operations.push({
    op: 'set_master',
    ...(preset.master.reverb ? { reverb: preset.master.reverb } : {}),
    ...(delay ? { delay: { ...(delay.beats ? { time: Math.min(2, Math.max(0.01, Math.round(delay.beats * beat * 1000) / 1000)) } : {}), ...(delay.feedback !== undefined ? { feedback: delay.feedback } : {}), ...(delay.level !== undefined ? { level: delay.level } : {}) } } : {}),
    clip: preset.master.clip ?? 0,
  });
  for (const track of doc.tracks) {
    const role = roles.get(track.id);
    if (!role) continue;
    const mix = preset.roles[role] ?? {};
    operations.push({ op: 'update_track', trackId: track.id, sends: { reverb: mix.reverb ?? 0, delay: mix.delay ?? 0 } });
    const lowCut = preset.lowCut && !['bass', 'drums', 'percussion'].includes(role) ? { lowGain: preset.lowCut.gain, lowFreq: preset.lowCut.freq } : {};
    const eq = { ...lowCut, ...(mix.eq ?? {}) };
    const duck = mix.duck && drums && drums.id !== track.id ? { source: drums.id, ...mix.duck } : null;
    operations.push({ op: 'set_inserts', trackId: track.id, eq: Object.keys(eq).length ? eq : null, comp: mix.comp ?? null, duck });
  }
  return operations;
}
