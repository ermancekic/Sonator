import { describe, expect, it } from 'vitest';
import { analyzeAudio } from '../src/dsp/analyze.js';
import { createRng } from '../src/dsp/math.js';
import { createSfxRenderer, renderAll, sfxSeconds, SFX_MAX_SECONDS } from '../src/dsp/render.js';
import { PATCH_PARAMS, defaultPatch, mutatePatch, patchProblems } from '../src/patch.js';
import { DEFAULT_MASTER, generateSfx, INSTRUMENTS, SFX_CATEGORIES } from '../src/presets.js';
import type { Patch, SfxCategory, SfxDocument } from '../src/types.js';
import { render, testLayer, testSound } from './helpers.js';

const RATE = 44100;
const sound = (category: SfxCategory, seed: number): SfxDocument => ({ kind: 'sfx', schemaVersion: 1, seed, layers: generateSfx(category, seed), master: structuredClone(DEFAULT_MASTER) });
/** Renders with the caller asking for the given chunk sizes in turn. */
function renderInChunks(doc: SfxDocument, sizes: number[]) {
  const renderer = createSfxRenderer(doc, RATE);
  const total = renderer.totalFrames!;
  const left = new Float32Array(total), right = new Float32Array(total);
  let done = 0, turn = 0;
  while (done < total) {
    const size = Math.min(sizes[turn++ % sizes.length], total - done);
    const l = new Float32Array(size), r = new Float32Array(size);
    const written = renderer.process(l, r, size);
    left.set(l.subarray(0, written), done); right.set(r.subarray(0, written), done);
    done += written;
    if (written === 0) break;
  }
  return { left, right };
}
const equal = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((value, index) => value === b[index]);

describe('rendering', () => {
  it('renders the same document to identical samples every time', () => {
    for (const category of ['coin', 'explosion', 'powerup'] as const) {
      const a = render(sound(category, 3)), b = render(sound(category, 3));
      expect(equal(a.left, b.left) && equal(a.right, b.right), category).toBe(true);
    }
  });
  it('does not depend on how the caller slices its requests', () => {
    // An explosion uses noise, filter envelope, drive, reverb and the limiter: every stateful stage.
    for (const category of ['explosion', 'laser', 'alarm'] as const) {
      const whole = render(sound(category, 9));
      for (const sizes of [[128], [1000], [1, 7, 333, 4096, 31, 32, 33]]) {
        const chunked = renderInChunks(sound(category, 9), sizes);
        expect(equal(whole.left, chunked.left) && equal(whole.right, chunked.right), `${category} in chunks of ${sizes}`).toBe(true);
      }
    }
  });
  it('reports the length it renders and ends in silence', () => {
    for (const { id } of SFX_CATEGORIES) {
      const doc = sound(id, 4);
      const { left } = render(doc);
      expect(Math.abs(left.length / RATE - sfxSeconds(doc)), id).toBeLessThan(0.001);
      expect(Math.abs(left[left.length - 1]), id).toBeLessThan(1e-3);
    }
  });
  it('stops at the length limit and skips muted layers', () => {
    const long = testSound([testLayer({ amp: { attack: 0, decay: 1, sustain: 1, release: 9 } }, { length: 9.5 })]);
    expect(sfxSeconds(long)).toBe(SFX_MAX_SECONDS);
    const muted = testSound([testLayer({}, { muted: true })]);
    expect(sfxSeconds(muted)).toBeLessThan(0.1);
    expect(render(muted).left.every(value => value === 0)).toBe(true);
    const renderer = createSfxRenderer(muted, RATE);
    expect(renderAll(renderer).left.length).toBe(renderer.totalFrames);
    expect(renderer.process(new Float32Array(16), new Float32Array(16), 16)).toBe(0);
  });
  it('places layers at their start time', () => {
    const doc = testSound([testLayer({}, { length: 0.05 }), testLayer({}, { id: 'b', start: 0.3, length: 0.05 })]);
    const { left } = render(doc);
    const level = (seconds: number) => Math.max(...left.subarray(Math.round(seconds * RATE), Math.round((seconds + 0.02) * RATE)).map(Math.abs));
    expect(level(0.01)).toBeGreaterThan(0.5);
    expect(level(0.2)).toBeLessThan(0.01);
    expect(level(0.31)).toBeGreaterThan(0.5);
  });
  it('works at 48 kHz with the same length in seconds', () => {
    const doc = sound('coin', 2);
    const a = render(doc, 44100), b = render(doc, 48000);
    expect(Math.abs(a.left.length / 44100 - b.left.length / 48000)).toBeLessThan(0.001);
    const pitch = (audio: typeof a, rate: number) => analyzeAudio(audio.left, audio.right, rate, { kind: 'sfx' }).sfx!.pitch.startHz!;
    expect(Math.abs(pitch(a, 44100) - pitch(b, 48000))).toBeLessThan(10);
  });
});

describe('patches', () => {
  it('builds a valid default patch and every instrument preset', () => {
    expect(patchProblems(defaultPatch())).toEqual([]);
    for (const instrument of INSTRUMENTS) expect(patchProblems(instrument.patch), instrument.name).toEqual([]);
    expect(new Set(INSTRUMENTS.map(instrument => instrument.name)).size).toBe(INSTRUMENTS.length);
  });
  it('survives 200 random valid patches without NaN, infinity or runaway levels', () => {
    const random = createRng(2026);
    for (let i = 0; i < 200; i++) {
      const patch = defaultPatch() as unknown as Record<string, Record<string, unknown>>;
      for (const spec of PATCH_PARAMS) {
        const keys = spec.path.split('.');
        let node = patch as Record<string, unknown>;
        for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
        const leaf = keys.at(-1)!;
        if (spec.kind === 'number') { const value = spec.min! + (spec.max! - spec.min!) * random(); node[leaf] = spec.integer ? Math.round(value) : value; }
        else if (spec.kind === 'enum') node[leaf] = spec.options![Math.floor(random() * spec.options!.length)];
        else if (spec.kind === 'boolean') node[leaf] = random() < 0.5;
        else if (spec.kind === 'text') node[leaf] = '';
        else node[leaf] = Array.from({ length: Math.floor(random() * Math.min(5, spec.maxLength! + 1)) }, () => spec.path === 'arp.steps' ? Math.round(random() * 48 - 24) : spec.min! + (spec.max! - spec.min!) * random());
      }
      const candidate = patch as unknown as Patch;
      // Keep the fuzz fast: long envelopes add time, not coverage.
      candidate.amp.attack = Math.min(candidate.amp.attack, 0.05); candidate.amp.release = Math.min(candidate.amp.release, 0.1);
      expect(patchProblems(candidate), `patch ${i}`).toEqual([]);
      const doc = testSound([testLayer({}, { length: 0.08, pitch: 24 + random() * 90, sends: { reverb: random(), delay: random() } })], { limiter: random() < 0.5 });
      doc.layers[0].patch = candidate;
      const renderer = createSfxRenderer(doc, RATE);
      const frames = Math.min(renderer.totalFrames!, RATE / 4);
      const left = new Float32Array(frames), right = new Float32Array(frames);
      renderer.process(left, right, frames);
      let worst = 0;
      for (let f = 0; f < frames; f++) { const value = Math.abs(left[f]) + Math.abs(right[f]); if (!(value <= 1e6)) { worst = Infinity; break; } if (value > worst) worst = value; }
      expect(Number.isFinite(worst), `patch ${i}: ${JSON.stringify(candidate)}`).toBe(true);
      expect(worst, `patch ${i}`).toBeLessThan(200);
    }
  });
  it('mutates deterministically and keeps the patch valid', () => {
    const base = INSTRUMENTS.find(instrument => instrument.name === 'saw-lead')!.patch;
    const a = mutatePatch(base, 0.3, createRng(1)), b = mutatePatch(base, 0.3, createRng(1)), c = mutatePatch(base, 0.3, createRng(2));
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
    expect(patchProblems(a)).toEqual([]);
    expect(a.osc1.wave).toBe(base.osc1.wave);
    expect(a.fm).toBe(0);
    expect(mutatePatch(base, 0, createRng(1))).toEqual(base);
  });
});

describe('sound-effect generators', () => {
  const measure = (category: SfxCategory, seed: number) => {
    const doc = sound(category, seed);
    const renderer = createSfxRenderer(doc, RATE);
    const audio = renderAll(renderer);
    return analyzeAudio(audio.left, audio.right, RATE, { kind: 'sfx', limiterReductionDb: renderer.limiterReductionDb });
  };
  const seeds = [1, 2, 3, 4, 5, 6];
  it('gives the same sound for the same category and seed', () => {
    expect(generateSfx('laser', 5)).toEqual(generateSfx('laser', 5));
    expect(generateSfx('laser', 5)).not.toEqual(generateSfx('laser', 6));
    expect(generateSfx('laser', 5)).not.toEqual(generateSfx('jump', 5));
  });
  it.each(SFX_CATEGORIES.map(category => category.id))('%s renders audibly, starts at once and stays within the level budget', category => {
    for (const seed of seeds) {
      const report = measure(category, seed);
      expect(report.issues.filter(issue => issue.severity === 'error'), `${category} ${seed}`).toEqual([]);
      expect(report.silence.leadMs, `${category} ${seed}`).toBeLessThan(15);
      expect(report.level.peakDb, `${category} ${seed}`).toBeGreaterThan(-14);
      expect(report.level.peakDb, `${category} ${seed}`).toBeLessThanOrEqual(-0.9);
      expect(report.durationSec, `${category} ${seed}`).toBeLessThan(3.5);
    }
  });
  // The ranges of the Sound Guide, checked on the real render.
  it('coin: two rising notes that ring', () => {
    for (const seed of seeds) {
      const { sfx, durationSec } = measure('coin', seed);
      expect(durationSec).toBeGreaterThan(0.15); expect(durationSec).toBeLessThan(0.6);
      expect(sfx!.pitch.startHz!).toBeGreaterThan(800);
      expect(sfx!.pitch.endHz! / sfx!.pitch.startHz!).toBeGreaterThan(1.25);
      expect(sfx!.noisiness).toBeLessThan(0.2);
      expect(sfx!.attackMs).toBeLessThan(10);
    }
  });
  it('laser: a fast fall', () => {
    for (const seed of seeds) {
      const { sfx, durationSec } = measure('laser', seed);
      expect(durationSec).toBeLessThan(0.45);
      // The first milliseconds fall too fast for a pitch reading, so the measured span is smaller than the real one.
      const voiced = sfx!.pitch.contourHz.filter((hz): hz is number => hz !== null);
      expect(Math.max(...voiced) / Math.min(...voiced), `seed ${seed}`).toBeGreaterThan(1.4);
      expect(sfx!.pitch.startHz!).toBeGreaterThan(sfx!.pitch.endHz!);
    }
  });
  it('explosion: long, dark and noisy', () => {
    for (const seed of seeds) {
      const { sfx, durationSec, spectrum } = measure('explosion', seed);
      expect(durationSec).toBeGreaterThan(0.5);
      expect(spectrum.centroidHz).toBeLessThan(1500);
      expect(sfx!.noisiness, `seed ${seed}`).toBeGreaterThan(0.3);
    }
  });
  it('jump rises, powerup ends higher than it starts', () => {
    for (const seed of seeds) {
      const jump = measure('jump', seed).sfx!.pitch;
      expect(jump.endHz! / jump.startHz!, `jump ${seed}`).toBeGreaterThan(1.3);
      const powerup = measure('powerup', seed).sfx!.pitch;
      expect(Math.max(...powerup.contourHz.filter((hz): hz is number => hz !== null)) / powerup.startHz!, `powerup ${seed}`).toBeGreaterThan(1.3);
    }
  });
  it('click and blip are short, hit is low', () => {
    for (const seed of seeds) {
      expect(measure('click', seed).durationSec).toBeLessThan(0.08);
      expect(measure('blip', seed).durationSec).toBeLessThan(0.16);
      expect(measure('hit', seed).spectrum.centroidHz).toBeLessThan(1200);
      expect(measure('hit', seed).durationSec).toBeLessThan(0.25);
    }
  });
});
