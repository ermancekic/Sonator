import { describe, expect, it } from 'vitest';
import { analyzeAudio } from '../src/dsp/analyze.js';
import { createSfxRenderer, renderAll } from '../src/dsp/render.js';
import { applyOperations, createDocument, describeDocument, validateDocument } from '../src/engine.js';
import { findIdioms, IDIOMS, type Idiom, type IdiomKind } from '../src/idioms.js';
import { parseDrums, parseLines, parseProgression } from '../src/notation.js';
import { paramProblem, paramSpec, withPatchParams } from '../src/patch.js';
import { DEFAULT_MASTER, DRUM_KITS, defaultLayer } from '../src/presets.js';
import { SCALES, degreePitch, followPitch, heptatonic, noteName, parseChord, pitchClass, tonicChord, voiceChord } from '../src/theory.js';
import type { MusicDocument, Operation, SfxDocument, SongKey } from '../src/types.js';

const RATE = 44100;
const PPQ = 96;
const LANES = DRUM_KITS[0].kit.lanes.map(lane => lane.id);
const KINDS: IdiomKind[] = ['groove', 'bass', 'arp', 'comping', 'melody', 'fill', 'transition', 'progression', 'sfx'];
const meter = (idiom: Idiom): [number, number] => idiom.timeSignature ?? [4, 4];
/** The reference key numbers are read against: A with the idiom's scale, natural minor unless it names one. */
const keyOf = (idiom: Idiom, tonic = 'A'): SongKey => ({ tonic, scale: idiom.scale ?? 'minor' });
const byKind = (kind: IdiomKind) => IDIOMS.filter(idiom => idiom.kind === kind);

/** parseLines with a degree callback on degreePitch and a chord callback on parseChord + voiceChord, as write_notes does. */
function parse(idiom: Idiom, key = keyOf(idiom)) {
  const reference = tonicChord(key);
  return parseLines(idiom.lines!, {
    grid: idiom.grid, timeSignature: meter(idiom),
    ...(idiom.relativeTo ? { degree: (degree: number, accidental: number) => degreePitch(degree, accidental, idiom.octave ?? 4, idiom.relativeTo!, key, reference) } : {}),
    chord: (symbol, previous) => { const chord = parseChord(symbol, key); return chord ? voiceChord(chord, previous) : null; },
  });
}

describe('idiom library', () => {
  it('holds about seventy unique, well-formed entries of every kind', () => {
    expect(IDIOMS.length).toBeGreaterThanOrEqual(65);
    expect(new Set(IDIOMS.map(idiom => idiom.id)).size).toBe(IDIOMS.length);
    const minimum: Record<IdiomKind, number> = { groove: 14, fill: 4, transition: 4, bass: 10, arp: 8, comping: 6, melody: 6, progression: 12, sfx: 6 };
    for (const kind of KINDS) expect(byKind(kind).length, kind).toBeGreaterThanOrEqual(minimum[kind]);
    for (const idiom of IDIOMS) {
      const where = idiom.id;
      expect(idiom.id, where).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(KINDS, where).toContain(idiom.kind);
      expect(idiom.name.length, where).toBeGreaterThan(3);
      expect(idiom.description.length, where).toBeGreaterThan(40);
      expect(idiom.description.length, where).toBeLessThan(420);
      expect(idiom.tags.length, where).toBeGreaterThanOrEqual(3);
      for (const tag of idiom.tags) expect(tag, where).toMatch(/^[a-z0-9-]+$/);
      expect(new Set(idiom.tags).size, where).toBe(idiom.tags.length);
      // Exactly one payload, the one its kind needs.
      const payloads = [idiom.drums, idiom.lines, idiom.progression, idiom.layers].filter(payload => payload !== undefined);
      expect(payloads, where).toHaveLength(1);
      if (idiom.kind === 'groove' || idiom.kind === 'fill') expect(idiom.drums, where).toBeDefined();
      if (['bass', 'arp', 'comping', 'melody'].includes(idiom.kind)) expect(idiom.lines, where).toBeDefined();
      if (idiom.kind === 'progression') expect(idiom.progression, where).toBeDefined();
      if (idiom.kind === 'sfx') { expect(idiom.layers, where).toBeDefined(); expect(idiom.bars, where).toBe(0); } else expect(idiom.bars, where).toBeGreaterThanOrEqual(1);
      if (idiom.bpm) { expect(idiom.bpm[0], where).toBeGreaterThanOrEqual(40); expect(idiom.bpm[1], where).toBeGreaterThan(idiom.bpm[0]); expect(idiom.bpm[1], where).toBeLessThanOrEqual(240); }
      if (idiom.timeSignature) expect([2, 4, 8, 16], where).toContain(idiom.timeSignature[1]);
      if (idiom.scale) expect(Object.keys(SCALES), where).toContain(idiom.scale);
      if (idiom.relativeTo) expect(idiom.octave, where).toBeDefined();
      // Chord tones are meant to play along with the chord track; melodies keep their notes and need their scale.
      if (idiom.relativeTo === 'chord') expect(idiom.follow, where).toBe('chord');
      if (idiom.kind === 'melody') { expect(idiom.relativeTo, where).toBe('scale'); expect(idiom.follow, where).toBeUndefined(); expect(idiom.scale, where).toBeDefined(); }
    }
  });

  it('writes drum patterns the real parser reads, on the lanes every kit shares, over their bars', () => {
    for (const idiom of IDIOMS.filter(entry => entry.drums)) {
      for (const lane of Object.keys(idiom.drums!)) expect(LANES, `${idiom.id} lane ${lane}`).toContain(lane);
      const parsed = parseDrums(idiom.drums!, { grid: idiom.grid, timeSignature: meter(idiom) });
      expect(parsed.bars, idiom.id).toBe(idiom.bars);
      // Every lane plays (lanes of chance hits may happen to stay quiet).
      for (const [lane, text] of Object.entries(idiom.drums!)) if (!text.includes('?')) expect(parsed.hits.some(hit => hit.lane === lane), `${idiom.id} lane ${lane}`).toBe(true);
    }
  });

  it('writes lines the real parser reads with degrees and chord symbols, over their bars', () => {
    for (const idiom of IDIOMS.filter(entry => entry.lines)) {
      const parsed = parse(idiom);
      expect(parsed.bars, idiom.id).toBe(idiom.bars);
      expect(parsed.notes.length, idiom.id).toBeGreaterThan(0);
      for (const note of parsed.notes) { expect(note.pitch, idiom.id).toBeGreaterThanOrEqual(12); expect(note.pitch, idiom.id).toBeLessThanOrEqual(108); }
      // Melodies breathe.
      if (idiom.kind === 'melody') expect(idiom.lines!.some(line => /(^|\s|\|)r:\d/.test(line)), idiom.id).toBe(true);
    }
    // Scale degrees read the key: the triumphant fanfare in C major climbs G4 to G5.
    const fanfare = parse(IDIOMS.find(idiom => idiom.id === 'melody-triumphant')!, { tonic: 'C', scale: 'major' });
    expect([noteName(fanfare.notes[0].pitch), noteName(fanfare.notes.at(-1)!.pitch)]).toEqual(['G4', 'G5']);
  });

  it('lets chord-tone patterns follow a progression onto the chord of every bar', () => {
    const progressions: [SongKey, string][] = [[{ tonic: 'A', scale: 'minor' }, 'i | VI | III | VII'], [{ tonic: 'C', scale: 'major' }, 'I | V | vi | IV'], [{ tonic: 'D', scale: 'dorian' }, 'i | IV | i | IV']];
    for (const idiom of IDIOMS.filter(entry => entry.follow === 'chord')) {
      for (const [key, text] of progressions) {
        const barTicks = PPQ * 4 * meter(idiom)[0] / meter(idiom)[1];
        const reference = tonicChord(key);
        const notes = parse(idiom, key).notes;
        const slots = parseProgression(text, meter(idiom), symbol => parseChord(symbol, key) !== null).slots;
        const scale = heptatonic(key.scale).map(step => (pitchClass(key.tonic)! + step) % 12);
        let low = 127, high = 0;
        for (let bar = 1; bar <= 4; bar++) {
          const chord = parseChord(slots.find(slot => slot.bar === bar)!.symbol, key)!;
          // Chord tones, plus the diatonic seventh and ninth a seventh or ninth voicing adds.
          const index = scale.indexOf(chord.root);
          const allowed = new Set([...chord.intervals.map(interval => (chord.root + interval) % 12), ...(index >= 0 ? [scale[(index + 6) % 7], scale[(index + 1) % 7]] : [])]);
          for (const note of notes) {
            const start = (bar - 1) * barTicks;
            const local = note.start - ((bar - 1) % idiom.bars) * barTicks;
            if (local < 0 || local >= barTicks) continue;
            const pitch = followPitch(note.pitch, reference, chord, 'chord', key);
            low = Math.min(low, pitch); high = Math.max(high, pitch);
            if (local === 0) expect(allowed.has(pitch % 12), `${idiom.id} in ${key.tonic} ${key.scale}, bar ${bar} at ${start}: ${noteName(pitch)} over ${chord.name}`).toBe(true);
          }
        }
        // Registers in the reference key: basses stay low, arpeggios and comping in the middle.
        if (key.tonic === 'A') {
          if (idiom.kind === 'bass') { expect(low, idiom.id).toBeGreaterThanOrEqual(24); expect(high, idiom.id).toBeLessThanOrEqual(60); }
          else { expect(low, idiom.id).toBeGreaterThanOrEqual(36); expect(high, idiom.id).toBeLessThanOrEqual(96); }
        }
      }
    }
  });

  it('writes progressions as Roman numerals of their scale that parse on any tonic', () => {
    const roman = /^[b#]?(VII|VI|IV|V|III|II|I|vii|vi|iv|v|iii|ii|i)/;
    for (const idiom of byKind('progression')) {
      expect(idiom.scale, idiom.id).toBeDefined();
      for (const token of idiom.progression!.split(/[\s|]+/).filter(Boolean)) if (!['_', '.', '%'].includes(token)) expect(token, idiom.id).toMatch(roman);
      for (const tonic of ['C', 'A', 'F#']) {
        const key = keyOf(idiom, tonic);
        const parsed = parseProgression(idiom.progression!, meter(idiom), symbol => parseChord(symbol, key) !== null);
        expect(parsed.bars, `${idiom.id} in ${tonic}`).toBe(idiom.bars);
        expect(parsed.slots.length, idiom.id).toBeGreaterThanOrEqual(idiom.bars);
      }
    }
    // Numerals count the key's own steps: in minor VI is the flat six, the Andalusian V is major.
    const chords = (id: string, key: SongKey) => parseProgression(IDIOMS.find(idiom => idiom.id === id)!.progression!, [4, 4], symbol => parseChord(symbol, key) !== null).slots.map(slot => parseChord(slot.symbol, key)!.name);
    expect(chords('minor-epic-loop', { tonic: 'A', scale: 'minor' })).toEqual(['Am', 'F', 'C', 'G']);
    expect(chords('andalusian', { tonic: 'A', scale: 'minor' })).toEqual(['Am', 'G', 'F', 'E']);
    expect(chords('mixolydian-rock', { tonic: 'G', scale: 'mixolydian' })).toEqual(['G', 'F', 'C', 'G']);
  });

  it('gives sound-effect recipes valid patch_params that sound when applied to fresh layers', () => {
    for (const idiom of byKind('sfx')) {
      const layers = idiom.layers!;
      expect(new Set(layers.map(layer => layer.id)).size, idiom.id).toBe(layers.length);
      expect(layers.length, idiom.id).toBeLessThanOrEqual(4);
      for (const layer of layers) {
        expect(layer.id, idiom.id).toMatch(/^[a-zA-Z0-9_-]+$/);
        expect(layer.pitch, idiom.id).toBeGreaterThanOrEqual(0); expect(layer.pitch, idiom.id).toBeLessThanOrEqual(127);
        expect(layer.length, idiom.id).toBeGreaterThan(0);
        for (const [path, value] of Object.entries(layer.params)) {
          const spec = paramSpec(path);
          expect(spec, `${idiom.id}/${layer.id}: ${path}`).toBeDefined();
          expect(paramProblem(spec!, value), `${idiom.id}/${layer.id}`).toBeNull();
        }
      }
      // What find_idioms tells an agent to do: create the layers, then patch_params and update_layer on each.
      const doc: SfxDocument = {
        kind: 'sfx', schemaVersion: 1, seed: 1, master: structuredClone(DEFAULT_MASTER),
        layers: layers.map(spec => {
          const fresh = defaultLayer(spec.id, spec.name);
          return { ...fresh, patch: withPatchParams(fresh.patch, spec.params), pitch: spec.pitch, start: spec.start ?? 0, length: spec.length, gain: spec.gain ?? fresh.gain };
        }),
      };
      expect(validateDocument(doc).valid, idiom.id).toBe(true);
      const renderer = createSfxRenderer(doc, RATE);
      const { left, right } = renderAll(renderer);
      const report = analyzeAudio(left, right, RATE, { kind: 'sfx', limiterReductionDb: renderer.limiterReductionDb });
      expect(report.issues.filter(issue => issue.severity === 'error'), idiom.id).toEqual([]);
      expect(report.level.peakDb, idiom.id).toBeGreaterThan(-30);
      expect(report.level.clippedSamples, idiom.id).toBe(0);
      expect(report.level.limiterReductionDb, idiom.id).toBeLessThan(3);
      expect(report.silence.leadMs, idiom.id).toBeLessThanOrEqual(10);
      expect(report.durationSec, idiom.id).toBeLessThan(3);
    }
  });

  it('pastes every pattern and progression into a song through the engine', () => {
    for (const idiom of IDIOMS.filter(entry => entry.kind !== 'sfx')) {
      const key = keyOf(idiom);
      const minorish = ['minor', 'harmonic-minor', 'phrygian', 'dorian'].includes(key.scale);
      const doc = createDocument({
        kind: 'music', bpm: idiom.bpm?.[0] ?? 120, key, timeSignature: meter(idiom), bars: Math.max(4, idiom.bars),
        tracks: idiom.progression ? [] : [idiom.drums ? { id: 'part', kind: 'drums', kit: 'electro' } : { id: 'part', preset: 'pluck' }],
      }) as MusicDocument;
      const operations: Operation[] = idiom.progression ? [{ op: 'set_chords', progression: idiom.progression }] : [
        { op: 'add_pattern', trackId: 'part', id: 'A', bars: idiom.bars, ...(idiom.follow ? { follow: idiom.follow } : {}) },
        idiom.drums
          ? { op: 'write_drums', trackId: 'part', patternId: 'A', lanes: idiom.drums, ...(idiom.grid ? { grid: idiom.grid } : {}) }
          : { op: 'write_notes', trackId: 'part', patternId: 'A', lines: idiom.lines!, ...(idiom.grid ? { grid: idiom.grid } : {}), ...(idiom.relativeTo ? { relativeTo: idiom.relativeTo, octave: idiom.octave } : {}) },
        { op: 'arrange', trackId: 'part', sequence: ['A', ...Array<string>(idiom.bars - 1).fill('_')].join(' ') },
        ...(idiom.follow ? [{ op: 'set_chords', progression: minorish ? 'i | VI | III | VII' : 'I | V | vi | IV' } as Operation] : []),
      ];
      const { document, validation } = applyOperations(doc, operations);
      expect(validation.valid, idiom.id).toBe(true);
      if (idiom.progression) expect((document as MusicDocument).chords?.length, idiom.id).toBeGreaterThanOrEqual(idiom.bars);
      else expect(describeDocument(document).notes, idiom.id).toBeGreaterThan(0);
    }
  });
});

describe('findIdioms', () => {
  it('returns the whole library in order without a query and filters by kind', () => {
    expect(findIdioms({})).toEqual(IDIOMS);
    for (const kind of KINDS) {
      const found = findIdioms({ kind });
      expect(found.length, kind).toBe(byKind(kind).length);
      expect(found.every(idiom => idiom.kind === kind), kind).toBe(true);
    }
  });
  it('needs every tag, ignoring case', () => {
    const chiptune = findIdioms({ tags: ['chiptune'] });
    expect(chiptune.length).toBeGreaterThan(5);
    expect(chiptune.every(idiom => idiom.tags.includes('chiptune'))).toBe(true);
    const both = findIdioms({ tags: ['LoFi', 'JAZZ'] });
    expect(both.length).toBeGreaterThan(1);
    expect(both).toEqual(findIdioms({ tags: ['lofi', 'jazz'] }));
    expect(both.every(idiom => idiom.tags.includes('lofi') && idiom.tags.includes('jazz'))).toBe(true);
    const boss = findIdioms({ kind: 'progression', tags: ['boss'] });
    expect(boss.length).toBeGreaterThan(1);
    expect(boss.every(idiom => idiom.kind === 'progression' && idiom.tags.includes('boss'))).toBe(true);
    expect(findIdioms({ tags: ['chiptune', 'no-such-tag'] })).toEqual([]);
  });
  it('ranks text matches by how many words match', () => {
    expect(findIdioms({ text: 'trap hat rolls' })[0].id).toBe('trap-rolls');
    expect(findIdioms({ text: 'sad piano ballad', kind: 'arp' })[0].id).toBe('arp-broken-chord');
    expect(findIdioms({ text: 'Waltz' }).map(idiom => idiom.id)).toEqual(expect.arrayContaining(['waltz', 'bass-waltz', 'comp-waltz-oom-pah']));
    // Words match whole, in the plural or as the start of a longer word.
    expect(findIdioms({ text: 'arpeggios', kind: 'arp' }).length).toBeGreaterThanOrEqual(5);
    expect(findIdioms({ text: 'grooves' }).length).toBeGreaterThanOrEqual(byKind('groove').length);
    const words = ['cozy', 'town', 'jazz'];
    const found = findIdioms({ text: words.join(' ') });
    const matches = found.map(idiom => words.filter(word => `${idiom.id} ${idiom.kind} ${idiom.name} ${idiom.description} ${idiom.tags.join(' ')}`.toLowerCase().includes(word)).length);
    expect(matches[0]).toBe(3);
    expect(matches.every(count => count >= 1)).toBe(true);
    for (let i = 1; i < matches.length; i++) expect(matches[i], found[i].id).toBeLessThanOrEqual(matches[i - 1]);
    expect(findIdioms({ text: 'xylophonezz quux' })).toEqual([]);
  });
  it('caps the result with limit', () => {
    expect(findIdioms({ kind: 'bass', limit: 3 })).toEqual(byKind('bass').slice(0, 3));
    expect(findIdioms({ text: 'battle', limit: 2 })).toHaveLength(2);
    expect(findIdioms({ limit: 0 })).toEqual([]);
  });
});
