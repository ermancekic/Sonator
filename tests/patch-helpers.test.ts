import { describe, expect, it } from 'vitest';
import { PATCH_PARAMS, paramSpec, type ParamSpec } from '../src/patch.js';
import { NUMBER_PARAMS, OPTION_LABELS, PARAM_GROUPS, PARAM_LABELS, envelopePoints, formatParam, fromSlider, parseSteps, roundParam, toSlider } from '../web/patch-helpers.js';

const spec = (path: string) => paramSpec(path)!;

describe('patch editor helpers', () => {
  it('labels every parameter, group and option', () => {
    for (const parameter of PATCH_PARAMS) expect(PARAM_LABELS[parameter.path], parameter.path).toBeTruthy();
    expect(new Set(PARAM_GROUPS.map(group => group.id))).toEqual(new Set(PATCH_PARAMS.map(parameter => parameter.group)));
    for (const parameter of PATCH_PARAMS.filter(entry => entry.kind === 'enum')) {
      for (const option of parameter.options!) expect(OPTION_LABELS[option], `${parameter.path}=${option}`).toBeTruthy();
    }
    expect(NUMBER_PARAMS.get('amp.decay')).toBe(spec('amp.decay'));
  });
  it('maps every number parameter onto its slider and back', () => {
    for (const parameter of PATCH_PARAMS.filter(entry => entry.kind === 'number')) {
      expect(fromSlider(parameter, 0), parameter.path).toBe(parameter.min);
      expect(fromSlider(parameter, 1), parameter.path).toBe(parameter.max);
      expect(toSlider(parameter, parameter.min!), parameter.path).toBe(0);
      expect(toSlider(parameter, parameter.max!), parameter.path).toBeCloseTo(1, 6);
      // A round trip lands close to where it started (sliders have 1000 steps).
      const value = parameter.default as number;
      expect(Math.abs(toSlider(parameter, fromSlider(parameter, toSlider(parameter, value))) - toSlider(parameter, value)), parameter.path).toBeLessThan(0.01);
      for (let position = 0; position <= 1; position += 0.05) {
        const mapped = fromSlider(parameter, position);
        expect(mapped >= parameter.min! && mapped <= parameter.max!, `${parameter.path} at ${position}`).toBe(true);
        if (parameter.integer) expect(Number.isInteger(mapped)).toBe(true);
      }
    }
  });
  it('spreads times and frequencies logarithmically and keeps an exact zero reachable', () => {
    const cutoff = spec('filter.cutoff');
    expect(fromSlider(cutoff, 0.5)).toBeGreaterThan(500);
    expect(fromSlider(cutoff, 0.5)).toBeLessThan(1000);
    const attack = spec('amp.attack');
    expect(fromSlider(attack, 0.01)).toBe(0);
    expect(fromSlider(attack, 0.5)).toBeLessThan(0.2);
    expect(toSlider(attack, 0)).toBe(0);
    // Linear parameters stay linear.
    expect(fromSlider(spec('osc1.level'), 0.5)).toBe(0.5);
  });
  it('rounds to a sensible precision', () => {
    expect(roundParam(spec('fx.bits'), 7.6)).toBe(8);
    expect(roundParam(spec('amp.decay'), 0.123456)).toBe(0.123);
    expect(roundParam(spec('osc1.level'), 0.4567)).toBe(0.46);
    expect(roundParam(spec('osc1.detune'), -12.34)).toBe(-12);
    expect(roundParam({ ...spec('gain'), min: -60, max: 12 } as ParamSpec, -6.04)).toBe(-6);
  });
  it('formats values with their units', () => {
    expect(formatParam(spec('amp.decay'), 0.12)).toBe('120 ms');
    expect(formatParam(spec('amp.release'), 1.5)).toBe('1.5 s');
    expect(formatParam(spec('amp.attack'), 0.002)).toBe('2 ms');
    expect(formatParam(spec('filter.cutoff'), 1800)).toBe('1.8 kHz');
    expect(formatParam(spec('filter.cutoff'), 440)).toBe('440 Hz');
    expect(formatParam(spec('osc1.semi'), 7)).toBe('+7 st');
    expect(formatParam(spec('osc1.detune'), -5)).toBe('-5 ct');
    expect(formatParam(spec('gain'), -6)).toBe('-6 dB');
    expect(formatParam(spec('fx.bits'), 16)).toBe('–');
    expect(formatParam(spec('fx.bits'), 6)).toBe('6 bit');
    expect(formatParam(spec('fx.downsample'), 4)).toBe('÷4');
    expect(formatParam(spec('osc1.level'), 0.5, 'de-DE')).toBe('0,5');
  });
  it('draws an envelope that rises, holds and releases to silence', () => {
    const points = envelopePoints({ attack: 0.1, decay: 0.2, sustain: 0.5, release: 0.3 });
    expect(points[0]).toEqual([0, 0]);
    expect(Math.max(...points.map(([, y]) => y))).toBeGreaterThan(0.9);
    expect(points.at(-1)![0]).toBe(1);
    expect(points.at(-1)![1]).toBeLessThan(0.01);
    expect(points.every(([x, y]) => x >= 0 && x <= 1 && y >= 0 && y <= 1)).toBe(true);
  });
  it('reads arpeggio steps from text', () => {
    expect(parseSteps('0, 7, 12')).toEqual([0, 7, 12]);
    expect(parseSteps('0 4 7;12')).toEqual([0, 4, 7, 12]);
    expect(parseSteps('')).toEqual([]);
    expect(parseSteps('0, 99')).toBeNull();
    expect(parseSteps('a, b')).toBeNull();
    expect(parseSteps('1 2 3 4 5 6 7 8 9')).toBeNull();
  });
});
