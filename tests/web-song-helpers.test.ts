import { describe, expect, it } from 'vitest';
import { applyOperations, createDocument, fullScope } from '../src/engine.js';
import type { AnalysisReport, MusicDocument, Operation } from '../src/types.js';
import { duplicateClip, moveClip } from '../web/arrangement-helpers.js';
import {
  chordBlocks, chordsOperation, chordText, cleanChordText, clipLabel, criticItems, duckSource, firstBar, FOLLOW_OPTIONS, formatPoints, INSERT_LABELS,
  INSERT_SLIDERS, insertOperation, insertValue, newLanePoints, parsePoints, planBands, tonicSymbol,
} from '../web/song-helpers.js';

/** An 8-bar song in 4/4 with a lead and drums. */
function song(operations: Operation[] = []): MusicDocument {
  const doc = createDocument({ kind: 'music', bars: 8, tracks: [{ id: 'lead' }, { id: 'drums', kind: 'drums' }] }) as MusicDocument;
  return operations.length ? applyOperations(doc, operations, fullScope()).document as MusicDocument : doc;
}

describe('chord track helpers', () => {
  it('turns the chord track into blocks measured in bars, with gaps for no chord', () => {
    const doc = song([{ op: 'set_chords', progression: 'Am | F | C G | . | E7' }]);
    expect(chordBlocks(doc)).toEqual([
      { symbol: 'Am', bar: 1, beat: 1, start: 0, length: 1 },
      { symbol: 'F', bar: 2, beat: 1, start: 1, length: 1 },
      { symbol: 'C', bar: 3, beat: 1, start: 2, length: 0.5 },
      { symbol: 'G', bar: 3, beat: 3, start: 2.5, length: 0.5 },
      // The last chord lasts until the end of the song.
      { symbol: 'E7', bar: 5, beat: 1, start: 4, length: 4 },
    ]);
    expect(chordBlocks(song())).toEqual([]);
  });

  it('cuts blocks at the end of a song that became shorter than its chords', () => {
    const doc = { ...song([{ op: 'set_chords', progression: 'C | F | G | C' }]), bars: 3 };
    expect(chordBlocks(doc).map(block => [block.symbol, block.start, block.length])).toEqual([['C', 0, 1], ['F', 1, 1], ['G', 2, 1]]);
  });

  it('writes the chord track as text without the empty bars after the last chord, and reads it back unchanged', () => {
    const doc = song([{ op: 'set_chords', progression: 'Am | F | C G | E7' }]);
    expect(chordText(doc)).toBe('Am | F | C G | E7');
    expect(chordText(song())).toBe('');
    const again = applyOperations(doc, [chordsOperation(chordText(doc))], fullScope()).document as MusicDocument;
    expect(again.chords).toEqual(doc.chords);
    // Held bars inside the progression stay.
    expect(chordText(song([{ op: 'set_chords', progression: '_ | Am | _ | F' }]))).toBe('_ | Am | _ | F');
  });

  it('clears the chord track with an empty text and tidies the spacing of what is typed', () => {
    const doc = song([{ op: 'set_chords', progression: 'Am | F' }]);
    expect(chordsOperation('   ')).toEqual({ op: 'set_chords', progression: '_' });
    expect((applyOperations(doc, [chordsOperation('')], fullScope()).document as MusicDocument).chords).toBeUndefined();
    expect(cleanChordText('  Am  |\nF   G ')).toBe('Am | F G');
    expect(chordsOperation(' Am |  F ')).toEqual({ op: 'set_chords', progression: 'Am | F' });
  });

  it('names the tonic chord a following pattern refers to', () => {
    expect(tonicSymbol({ tonic: 'C', scale: 'major' })).toBe('C');
    expect(tonicSymbol({ tonic: 'A', scale: 'minor' })).toBe('Am');
    expect(tonicSymbol({ tonic: 'D', scale: 'dorian' })).toBe('Dm');
    expect(FOLLOW_OPTIONS.map(option => option.value)).toEqual(['off', 'chord', 'scale', 'root']);
  });
});

describe('plan and arrangement helpers', () => {
  it('places planned sections as bands and keeps them inside the song', () => {
    const doc = song([{ op: 'set_plan', sections: [{ name: 'Intro', from: 1, to: 2, energy: 2 }, { name: 'Hit', from: 5, to: 5, kind: 'stinger' }, { name: 'Main', from: 3, to: 8 }] }]);
    expect(planBands(doc)).toEqual([
      { name: 'Intro', start: 0, length: 2, energy: 2, kind: 'section' },
      { name: 'Main', start: 2, length: 6, kind: 'section' },
      { name: 'Hit', start: 4, length: 1, kind: 'stinger' },
    ]);
    expect(planBands({ ...doc, bars: 4 }).map(band => [band.name, band.length])).toEqual([['Intro', 2], ['Main', 2]]);
    expect(planBands(song())).toEqual([]);
  });

  it('labels clips with their transposition', () => {
    expect(clipLabel({ bar: 1, patternId: 'A' })).toBe('A');
    expect(clipLabel({ bar: 1, patternId: 'A', transpose: 5 })).toBe('A+5');
    expect(clipLabel({ bar: 1, patternId: 'verse', transpose: -12 })).toBe('verse-12');
    expect(clipLabel({ bar: 1, patternId: 'A', transpose: 0 })).toBe('A');
  });

  it('keeps the transposition of a clip that is moved or duplicated', () => {
    const doc = song([{ op: 'add_pattern', trackId: 'lead', id: 'A' }, { op: 'arrange', trackId: 'lead', sequence: 'A+5 . . .' }]);
    const lead = doc.tracks[0];
    expect(duplicateClip(lead, 1, doc.bars)?.clips).toEqual([{ bar: 1, patternId: 'A', transpose: 5 }, { bar: 2, patternId: 'A', transpose: 5 }]);
    expect(moveClip(lead, 1, 3, doc.bars)).toEqual([{ bar: 3, patternId: 'A', transpose: 5 }]);
  });
});

describe('automation helpers', () => {
  it('reads points the way set_automation does and writes them back', () => {
    expect(parsePoints('1:0 5:-6, 8.5:0', 'volume', 8)).toEqual({ points: [{ bar: 1, value: 0 }, { bar: 5, value: -6 }, { bar: 8.5, value: 0 }] });
    expect(parsePoints('5:-6 1:+3', 'volume', 8)).toEqual({ points: [{ bar: 1, value: 3 }, { bar: 5, value: -6 }] });
    expect(formatPoints([{ bar: 1, value: 0 }, { bar: 2.5, value: -0.3333333 }])).toBe('1:0 2.5:-0.333');
    const text = '1:-12 3:0 9:4.5';
    const parsed = parsePoints(text, 'pitch', 8);
    expect('points' in parsed && formatPoints(parsed.points)).toBe(text);
  });

  it('rejects points that are malformed, outside the song or outside the range of the parameter', () => {
    expect(parsePoints('', 'volume', 8)).toMatchObject({ error: expect.any(String) });
    expect(parsePoints('1=0', 'volume', 8)).toMatchObject({ params: { token: '1=0' } });
    expect(parsePoints('0:0', 'volume', 8)).toMatchObject({ params: { bar: 0, last: 9 } });
    expect(parsePoints('10:0', 'volume', 8)).toMatchObject({ params: { bar: 10 } });
    expect(parsePoints('9:0', 'volume', 8)).toHaveProperty('points');
    expect(parsePoints('1:2', 'pan', 8)).toMatchObject({ params: { value: 2, min: -1, max: 1 } });
    expect(parsePoints('1:13', 'volume', 8)).toMatchObject({ params: { max: 12 } });
  });

  it('agrees with the engine on what it accepts', () => {
    const doc = song();
    for (const [text, param] of [['1:0 5:-6 9:0', 'volume'], ['1:-1 9:1', 'pan'], ['1:0 2.25:24', 'cutoff'], ['3:0.5', 'reverb']] as const) {
      const parsed = parsePoints(text, param, doc.bars);
      if (!('points' in parsed)) throw new Error(parsed.error);
      const result = applyOperations(doc, [{ op: 'set_automation', trackId: 'lead', param, points: parsed.points }], fullScope());
      const fromText = applyOperations(doc, [{ op: 'set_automation', trackId: 'lead', param, points: text }], fullScope());
      expect(result.document).toEqual(fromText.document);
    }
  });

  it('starts a new lane at the value the track has now', () => {
    const track = { pan: -0.4, sends: { reverb: 0.3, delay: 0.1 } };
    expect(newLanePoints(track, 'pan')).toEqual([{ bar: 1, value: -0.4 }]);
    expect(newLanePoints(track, 'reverb')).toEqual([{ bar: 1, value: 0.3 }]);
    expect(newLanePoints(track, 'volume')).toEqual([{ bar: 1, value: 0 }]);
    expect(newLanePoints(track, 'cutoff')).toEqual([{ bar: 1, value: 0 }]);
  });
});

describe('insert effect helpers', () => {
  it('turns slider values into set_inserts and reads values with defaults while an effect is off', () => {
    expect(insertOperation('lead', { 'eq.lowGain': -3, 'eq.midFreq': 800 })).toEqual({ op: 'set_inserts', trackId: 'lead', eq: { lowGain: -3, midFreq: 800 } });
    expect(insertOperation('lead', { 'duck.amount': 9 })).toEqual({ op: 'set_inserts', trackId: 'lead', duck: { amount: 9 } });
    expect(insertValue(undefined, 'eq.midFreq')).toBe(1000);
    expect(insertValue({ comp: { threshold: -24, ratio: 3, attack: 0.01, release: 0.2, makeup: 2 } }, 'comp.ratio')).toBe(3);
    expect(insertValue({}, 'duck.amount')).toBe(6);
  });

  it('labels every slider, stays inside the ranges the engine accepts and starts at its defaults', () => {
    const doc = song();
    for (const specs of Object.values(INSERT_SLIDERS)) {
      for (const spec of specs) {
        expect(INSERT_LABELS[spec.path], spec.path).toBeTruthy();
        expect(insertValue(undefined, spec.path), spec.path).toBe(spec.default);
        for (const value of [spec.min!, spec.max!]) {
          const operations: Operation[] = spec.path.startsWith('duck.') ? [{ op: 'set_inserts', trackId: 'lead', duck: { source: 'drums' } }] : [];
          expect(() => applyOperations(doc, [...operations, insertOperation('lead', { [spec.path]: value })], fullScope()), `${spec.path}=${value}`).not.toThrow();
        }
      }
    }
  });

  it('ducks against a drum track first, or any other track', () => {
    const doc = song();
    expect(duckSource(doc, 'lead')).toBe('drums');
    expect(duckSource(doc, 'drums')).toBe('lead');
    expect(duckSource({ tracks: doc.tracks.slice(0, 1) }, 'lead')).toBeUndefined();
  });
});

describe('critic helpers', () => {
  it('lists the findings, then the planned chords the notes do not play', () => {
    const report = {
      music: {
        chords: [], energyDb: [], inKeyPct: 100, outOfKey: [], clashes: [], tracks: [], loopSeam: null,
        critic: { metrics: {}, findings: [{ code: 'MELODY_STATIC', trackId: 'lead', bars: '3, 7', message: 'Move the melody.' }] },
        plan: { chords: [{ bar: 2, beat: 1, planned: 'F', heard: 'Dm' }], sections: [], registers: [] },
      },
    } as unknown as AnalysisReport;
    expect(criticItems(report)).toEqual([
      { kind: 'finding', code: 'MELODY_STATIC', trackId: 'lead', bars: '3, 7', message: 'Move the melody.' },
      { kind: 'chord', bar: 2, beat: 1, planned: 'F', heard: 'Dm' },
    ]);
    expect(criticItems(null)).toEqual([]);
    expect(criticItems({ music: undefined })).toEqual([]);
  });

  it('finds the first bar of a bar list', () => {
    expect(firstBar('3, 7, 12 …')).toBe(3);
    expect(firstBar('5-8')).toBe(5);
    expect(firstBar(undefined)).toBeNull();
    expect(firstBar('')).toBeNull();
  });
});
