import { describe, expect, it } from 'vitest';
import { analyzeAudio } from '../src/dsp/analyze.js';
import { createSfxRenderer, renderAll } from '../src/dsp/render.js';
import { validateDocument } from '../src/engine.js';
import { patchProblems } from '../src/patch.js';
import { DEFAULT_MASTER, DRUM_KITS, generateSfx, INSTRUMENTS, SFX_CATEGORIES } from '../src/presets.js';
import type { Patch, SfxCategory, SfxDocument, SfxLayer } from '../src/types.js';

const RATE = 44100;
const SEEDS = [1, 2, 3, 4, 5];

/**
 * Intended length in seconds: the audible part (to -60 dBFS) is at least the first number, the whole render at most
 * the second. The classic categories follow the Sound Guide's reference ranges, the new ones their design.
 */
const LENGTH: Record<SfxCategory, [number, number]> = {
  click: [0.01, 0.06], blip: [0.04, 0.12], coin: [0.15, 0.5], jump: [0.12, 0.3], laser: [0.08, 0.35], hit: [0.05, 0.2],
  explosion: [0.6, 2.5], powerup: [0.4, 1.2], alarm: [0.5, 1.5],
  footstep: [0.055, 0.18], confirm: [0.08, 0.25], cancel: [0.08, 0.25], whoosh: [0.25, 0.8], creature: [0.18, 0.7],
  glitch: [0.1, 0.5], jingle: [0.6, 1.5], magic: [0.5, 1.4], impact: [0.04, 1.3], random: [0.01, 3.5],
};

interface Measured { report: ReturnType<typeof analyzeAudio>; doc: SfxDocument; onsetMs: number; window: (from: number, to: number) => number; peakIn: (from: number, to: number) => number }
/** Renders a document with the default master and measures it like inspect_asset does. */
function measure(doc: SfxDocument): Measured {
  const renderer = createSfxRenderer(doc, RATE);
  const { left, right } = renderAll(renderer);
  const report = analyzeAudio(left, right, RATE, { kind: 'sfx', limiterReductionDb: renderer.limiterReductionDb });
  let peak = 0;
  for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  // When the sound first reaches a quarter of its peak (-12 dB): how fast it hits.
  let onset = 0;
  while (onset < left.length && Math.max(Math.abs(left[onset]), Math.abs(right[onset])) < peak / 4) onset++;
  /** RMS of the left channel between two times in milliseconds, in dB. */
  const window = (from: number, to: number) => {
    let sum = 0;
    const a = Math.round(from / 1000 * RATE), b = Math.round(to / 1000 * RATE);
    for (let i = a; i < b; i++) sum += left[i] * left[i];
    return 10 * Math.log10(sum / Math.max(1, b - a) + 1e-12);
  };
  /** Peak of the left channel between two times in milliseconds, in dB. */
  const peakIn = (from: number, to: number) => {
    let top = 0;
    for (let i = Math.round(from / 1000 * RATE); i < Math.round(to / 1000 * RATE); i++) top = Math.max(top, Math.abs(left[i]));
    return 20 * Math.log10(top + 1e-12);
  };
  return { report, doc, onsetMs: onset / RATE * 1000, window, peakIn };
}
const sound = (layers: SfxLayer[], seed = 1): SfxDocument => ({ kind: 'sfx', schemaVersion: 1, seed, layers, master: structuredClone(DEFAULT_MASTER) });
/** One note of a patch as a sound effect, the way a track or drum lane would play it. */
const note = (patch: Patch, pitch: number, length: number, gain = 0, velocity = 100) => measure(sound([{
  id: 'note', name: 'Note', muted: false, locked: false, patch, pitch, start: 0, length, velocity, gain, pan: 0, sends: { reverb: 0, delay: 0 },
}]));
const generated = new Map<string, Measured>();
const generate = (category: SfxCategory, seed: number) => {
  const key = `${category}/${seed}`;
  if (!generated.has(key)) generated.set(key, measure(sound(generateSfx(category, seed), seed)));
  return generated.get(key)!;
};
const voiced = (report: Measured['report']) => report.sfx!.pitch.contourHz.filter((hz): hz is number => hz !== null);

describe('sound-effect generators', () => {
  it('offer every category with a description, random last', () => {
    expect(SFX_CATEGORIES.map(category => category.id).sort()).toEqual(Object.keys(LENGTH).sort());
    expect(SFX_CATEGORIES.at(-1)!.id).toBe('random');
    for (const category of SFX_CATEGORIES) expect(category.description.length, category.id).toBeGreaterThan(10);
  });

  it.each(Object.keys(LENGTH) as SfxCategory[])('%s validates, renders audibly, starts at once and keeps its length', category => {
    for (const seed of SEEDS) {
      const { report, doc, onsetMs } = generate(category, seed);
      const where = `${category} seed ${seed}`;
      expect(validateDocument(doc).valid, where).toBe(true);
      expect(doc.layers.length, where).toBeGreaterThanOrEqual(1);
      expect(doc.layers.length, where).toBeLessThanOrEqual(3);
      expect(report.issues.filter(issue => issue.severity === 'error'), where).toEqual([]);
      expect(report.level.peakDb, where).toBeGreaterThan(-30);
      expect(report.level.peakDb, where).toBeLessThanOrEqual(0);
      expect(report.level.clippedSamples, where).toBe(0);
      if (category === 'whoosh') {
        // A swell: it fades in instead of hitting.
        expect(report.silence.leadMs, where).toBeLessThan(30);
        expect(report.sfx!.attackMs, where).toBeGreaterThanOrEqual(30);
      } else {
        expect(report.silence.leadMs, where).toBeLessThanOrEqual(10);
        // random can come from a swell too; every other category hits within 10 ms.
        if (category !== 'random') expect(onsetMs, where).toBeLessThanOrEqual(10);
      }
      const [shortest, longest] = LENGTH[category];
      expect(report.durationSec - report.silence.tailMs / 1000, where).toBeGreaterThanOrEqual(shortest);
      expect(report.durationSec, where).toBeLessThanOrEqual(longest);
    }
  });

  it('is deterministic per seed and varies between seeds', () => {
    for (const category of ['footstep', 'confirm', 'cancel', 'whoosh', 'creature', 'glitch', 'jingle', 'magic'] as const) {
      expect(generateSfx(category, 3), category).toEqual(generateSfx(category, 3));
      expect(generateSfx(category, 3), category).not.toEqual(generateSfx(category, 4));
    }
  });

  it('shapes each new category as designed', () => {
    for (const seed of SEEDS) {
      const confirm = generate('confirm', seed).report, cancel = generate('cancel', seed).report;
      // Accept rises by a third or a fifth; back or deny falls or repeats and is darker.
      expect(confirm.sfx!.pitch.endHz! / confirm.sfx!.pitch.startHz!, `confirm ${seed}`).toBeGreaterThan(1.2);
      expect(confirm.sfx!.noisiness, `confirm ${seed}`).toBeLessThan(0.2);
      expect(cancel.sfx!.pitch.endHz! / cancel.sfx!.pitch.startHz!, `cancel ${seed}`).toBeLessThan(1.02);
      expect(cancel.spectrum.centroidHz, `cancel ${seed}`).toBeLessThan(confirm.spectrum.centroidHz);
      // The thud under the scuff is a low tone (65-100 Hz), and the pitch reading hears it, so a step is noise and tone.
      expect(generate('footstep', seed).report.sfx!.noisiness, `footstep ${seed}`).toBeGreaterThan(0.15);
      expect(generate('whoosh', seed).report.sfx!.noisiness, `whoosh ${seed}`).toBeGreaterThan(0.4);
      // A creature is a voice (rough for a growl, but tonal), and its pitch macro rises, then falls below the peak.
      const creature = generate('creature', seed);
      expect(creature.report.sfx!.noisiness, `creature ${seed}`).toBeLessThan(0.6);
      const contour = creature.doc.layers[0].patch.seq.pitch;
      expect(Math.max(...contour), `creature ${seed} contour`).toBeGreaterThan(contour[0] + 1.5);
      expect(contour.at(-1)!, `creature ${seed} contour`).toBeLessThan(Math.max(...contour) - 2);
      const jingle = generate('jingle', seed).report;
      expect(Math.max(...voiced(jingle)) / jingle.sfx!.pitch.startHz!, `jingle ${seed}`).toBeGreaterThan(1.4);
      expect(generate('magic', seed).report.spectrum.centroidHz, `magic ${seed}`).toBeGreaterThan(1000);
    }
    // The seed picks the surface of a step and the size of a creature.
    const surfaces = new Set(Array.from({ length: 12 }, (_, i) => generateSfx('footstep', i + 1).map(layer => layer.id).join('+')));
    expect(surfaces.size).toBeGreaterThanOrEqual(3);
    const pitches = Array.from({ length: 12 }, (_, i) => generateSfx('creature', i + 1)[0].pitch);
    expect(Math.max(...pitches) - Math.min(...pitches)).toBeGreaterThan(24);
  });

  it('uses the new synth features where they carry the sound', () => {
    const layers = (category: SfxCategory) => Array.from({ length: 12 }, (_, i) => generateSfx(category, i + 1)).flat();
    expect(layers('creature').every(layer => layer.id !== 'voice' || (layer.patch.seq.pitch.length >= 8 && layer.patch.lfo.pitch > 0))).toBe(true);
    expect(layers('glitch').some(layer => layer.patch.pitchEnv.repeat > 0)).toBe(true);
    expect(layers('glitch').some(layer => layer.patch.osc1.wave === 'table' && layer.patch.osc1.table.length >= 8)).toBe(true);
    expect(layers('jingle').some(layer => layer.patch.seq.volume.length > 0 && layer.patch.seq.pitch.length > 0)).toBe(true);
    expect(layers('magic').some(layer => layer.patch.fx.phaser > 0)).toBe(true);
    expect(layers('magic').every(layer => layer.id !== 'sparkle' || layer.patch.pitchEnv.target > 0)).toBe(true);
    expect(layers('whoosh').some(layer => layer.patch.filter.keyTrack === 1 && layer.patch.pitchEnv.curve === 1)).toBe(true);
  });
});

describe('drum kits', () => {
  const electro = DRUM_KITS.find(kit => kit.name === 'electro')!.kit;
  it('add 808, acoustic and lofi with the same lanes, keys, order and choke', () => {
    for (const name of ['808', 'acoustic', 'lofi']) {
      const kit = DRUM_KITS.find(entry => entry.name === name);
      expect(kit, name).toBeDefined();
      expect(kit!.description.length).toBeGreaterThan(20);
      expect(kit!.kit.lanes.map(lane => [lane.id, lane.midi, lane.choke ?? null])).toEqual(electro.lanes.map(lane => [lane.id, lane.midi, lane.choke ?? null]));
    }
  });
  it('pass patchProblems and sound on every lane', () => {
    for (const { name, kit } of DRUM_KITS) {
      for (const lane of kit.lanes) {
        const where = `${name}/${lane.id}`;
        expect(patchProblems(lane.patch), where).toEqual([]);
        const { report } = note(lane.patch, lane.pitch, lane.length, lane.gain);
        expect(report.issues.filter(issue => issue.severity === 'error'), where).toEqual([]);
        expect(report.level.peakDb, where).toBeGreaterThan(-30);
        expect(report.level.clippedSamples, where).toBe(0);
        expect(report.silence.leadMs, where).toBeLessThanOrEqual(10);
      }
    }
  });
  it('give each kit its character', () => {
    const lane = (kit: string, id: string) => DRUM_KITS.find(entry => entry.name === kit)!.kit.lanes.find(entry => entry.id === id)!;
    const play = (kit: string, id: string) => { const sound = lane(kit, id); return note(sound.patch, sound.pitch, sound.length, sound.gain); };
    // 808: a long, deep kick with a pitch drop, and a clap of three bursts 20 ms apart.
    const kick808 = play('808', 'kick');
    expect(kick808.report.durationSec).toBeGreaterThan(0.5);
    expect(kick808.report.spectrum.centroidHz).toBeLessThan(150);
    expect(lane('808', 'kick').patch.pitchEnv.amount).toBeGreaterThan(12);
    const clap = play('808', 'clap');
    for (const gap of [12, 32]) expect(clap.window(gap, gap + 6), `gap at ${gap} ms`).toBeLessThan(Math.min(clap.window(0, 8), clap.window(21, 29)) - 10);
    expect(lane('808', 'hat').patch.osc1.wave).toBe('square');
    // Lo-fi: every lane is crushed or downsampled and starts softly; its hats are darker than the acoustic ones.
    for (const sound of DRUM_KITS.find(entry => entry.name === 'lofi')!.kit.lanes) {
      expect(sound.patch.fx.bits < 16 || sound.patch.fx.downsample > 1, sound.id).toBe(true);
      expect(sound.patch.amp.attack, sound.id).toBeGreaterThan(0);
    }
    expect(play('lofi', 'hat').report.spectrum.centroidHz).toBeLessThan(play('acoustic', 'hat').report.spectrum.centroidHz);
    // Acoustic: the snare is mostly wire noise, the kick mostly its round tone.
    expect(play('acoustic', 'snare').report.sfx!.noisiness).toBeGreaterThan(0.5);
    expect(play('acoustic', 'kick').report.spectrum.centroidHz).toBeLessThan(200);
  });
});

describe('instruments', () => {
  const find = (name: string) => INSTRUMENTS.find(entry => entry.name === name)!;
  it('add the five showcase instruments with group and description', () => {
    for (const [name, group] of [['chip-wave', 'chip'], ['nes-pulse-macro', 'chip'], ['acid-glide', 'bass'], ['phaser-pad', 'pad'], ['chip-vibrato-lead', 'chip']]) {
      expect(find(name), name).toBeDefined();
      expect(find(name).group, name).toBe(group);
      expect(find(name).description.length, name).toBeGreaterThan(30);
    }
    expect(new Set(INSTRUMENTS.map(entry => entry.name)).size).toBe(INSTRUMENTS.length);
  });
  it('keep the features they show off', () => {
    const wave = find('chip-wave').patch;
    expect(wave.osc1.wave).toBe('table');
    expect(wave.osc1.table).toHaveLength(32);
    // 4-bit levels: every step is one of sixteen values.
    expect(wave.osc1.table.every(value => Math.abs(Math.round((value + 1) * 7.5) - (value + 1) * 7.5) < 0.01)).toBe(true);
    const nes = find('nes-pulse-macro').patch;
    expect(nes.seq.duty.slice(0, 3)).toEqual([0.125, 0.125, 0.25]);
    expect(nes.seq.duty.at(-1)).toBe(0.5);
    expect(nes.seq.volume[0]).toBe(1);
    expect(nes.seq.volume.at(-1)).toBeLessThan(0.6);
    expect(nes.seq.rate).toBe(60);
    const acid = find('acid-glide').patch;
    expect(acid.glide).toBe(0.06);
    expect(acid.osc1.wave).toBe('saw');
    expect(acid.filter.resonance).toBeGreaterThanOrEqual(0.7);
    expect(acid.filter.envAmount).toBeGreaterThan(24);
    const pad = find('phaser-pad').patch;
    expect(pad.fx.phaser).toBeGreaterThan(0.5);
    expect(pad.amp.attack).toBeGreaterThan(0.3);
    const vibrato = find('chip-vibrato-lead').patch;
    expect(vibrato.osc1.wave).toBe('square');
    expect(vibrato.seq.pitch[0]).toBeLessThan(0);
    expect(vibrato.seq.pitch.at(-1)).toBe(0);
    expect(vibrato.lfo.delay).toBeGreaterThan(0.1);
    expect(vibrato.lfo.pitch).toBeGreaterThan(0);
  });
  it('pass patchProblems and sound at a typical pitch', () => {
    for (const instrument of INSTRUMENTS) {
      expect(patchProblems(instrument.patch), instrument.name).toEqual([]);
      const pitch = instrument.group === 'bass' ? 40 : instrument.group === 'pad' || instrument.group === 'fx' ? 60 : 72;
      // Held long enough for slow attacks to open.
      const { report } = note(instrument.patch, pitch, Math.max(0.5, instrument.patch.amp.attack + 0.5));
      expect(report.issues.filter(issue => issue.severity === 'error'), instrument.name).toEqual([]);
      expect(report.level.peakDb, instrument.name).toBeGreaterThan(-30);
      expect(report.level.clippedSamples, instrument.name).toBe(0);
    }
  });
  it('slide and scoop audibly', () => {
    // The vibrato lead starts below the note and arrives on it.
    const scoop = note(find('chip-vibrato-lead').patch, 72, 0.5).report.sfx!.pitch.contourHz;
    expect(scoop[0]!).toBeLessThan(scoop[2]! * 0.98);
    // The NES macro lead starts as a full-volume 12.5% pulse (tall, narrow peaks) and settles at 8/15 on a 50% pulse.
    const nes = note(find('nes-pulse-macro').patch, 72, 0.6);
    expect(nes.peakIn(0, 30)).toBeGreaterThan(nes.peakIn(300, 400) + 6);
  });
});
