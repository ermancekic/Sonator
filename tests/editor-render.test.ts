import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PATCH_PARAMS, makePatch } from '../src/patch.js';
import { DEFAULT_MASTER, INSTRUMENTS } from '../src/presets.js';
import type { Master, Patch } from '../src/types.js';
import { I18nContext, type Language } from '../web/i18n.js';
import { MasterControls } from '../web/MasterControls.js';
import { PatchEditor } from '../web/PatchEditor.js';

const nothing = () => undefined;
const html = (element: ReactElement, language: Language = 'en') => renderToStaticMarkup(createElement(I18nContext.Provider, { value: language }, element));
const patchEditor = (patch: Patch, language: Language = 'en') => html(createElement(PatchEditor, { patch, onPreview: nothing, onCommit: nothing }), language);
const masterControls = (master: Master, language: Language = 'en') => html(createElement(MasterControls, { master, disabled: false, onPreview: nothing, onCommit: nothing }), language);
const instrument = (name: string) => INSTRUMENTS.find(entry => entry.name === name)!.patch;
/** The text of every label in the markup, in order. */
const labels = (markup: string) => [...markup.matchAll(/<label[^>]*><span>([^<]*)<\/span>/g)].map(match => match[1]);
const selected = (markup: string) => [...markup.matchAll(/<option value="[^"]*" selected="">([^<]*)<\/option>/g)].map(match => match[1]);

describe('patch editor', () => {
  it('shows the groups in signal order and folds unison and the body while they are off', () => {
    const markup = patchEditor(makePatch());
    const groups = [...markup.matchAll(/<summary>([^<]*)/g)].map(match => match[1]);
    expect(groups).toEqual(['Oscillator 1', 'Oscillator 2', 'Unison', 'Volume', 'Pitch', 'LFO', 'Filter', 'Resonating body', 'Effects', 'Macros', 'Variation', 'Output']);
    // Off: only the control that switches the stage on is there.
    expect(labels(markup)).toContain('Voices');
    expect(labels(markup)).toContain('Mix');
    expect(labels(markup)).not.toContain('Material');
    expect(labels(markup)).not.toContain('Ring time');
    expect(labels(markup)).toEqual(expect.arrayContaining(['Drive type', 'Tone filter', 'Start phase']));
    // The tone filter is off at 20 kHz and says so.
    expect(markup).toMatch(/Tone filter<\/span><input[^>]*aria-valuetext="–"/);
  });
  it('opens the controls of a stage that is on and names its choices', () => {
    const kalimba = patchEditor(instrument('kalimba'));
    expect(labels(kalimba)).toEqual(expect.arrayContaining(['Material', 'Mix', 'Ring time', 'Overtones', 'Velocity tone']));
    expect(selected(kalimba)).toContain('Wood');
    for (const material of ['Wood', 'Metal', 'Glass', 'Skin', 'Tube', 'String']) expect(kalimba, material).toContain(`>${material}</option>`);
    const hoover = patchEditor(instrument('hoover'));
    expect(labels(hoover)).toEqual(expect.arrayContaining(['Voices', 'Detune']));
    expect(selected(hoover)).toContain('Tube');
    expect(hoover).toMatch(/Tone filter<\/span><input[^>]*aria-valuetext="9 kHz"/);
  });
  it('has a control for every parameter of a patch with everything switched on', () => {
    const full = makePatch({ osc1: { wave: 'table', table: [1, -1] }, osc2: { wave: 'sample', level: 0.5 }, filter: { type: 'lp' }, unison: { voices: 3 }, body: { mix: 0.5 } });
    // All but the sample of the oscillator that plays a table and the table of the one that plays a sample.
    expect(labels(patchEditor(full))).toHaveLength(PATCH_PARAMS.length - 2);
  });
  it('speaks German as well', () => {
    const markup = patchEditor(instrument('kalimba'), 'de');
    expect(markup).toContain('<summary>Resonanzkörper');
    expect(markup).toContain('<summary>Unisono');
    expect(selected(markup)).toContain('Holz');
    expect(labels(markup)).toEqual(expect.arrayContaining(['Verzerrungsart', 'Nachfilter', 'Ausklang', 'Obertöne', 'Anschlagsdynamik']));
  });
});

describe('master controls', () => {
  it('offers level, reverb with its type and pre-delay, echo, clipper and limiter', () => {
    const markup = masterControls(structuredClone(DEFAULT_MASTER));
    expect(labels(markup)).toEqual(['Gain', 'Reverb: type', 'Reverb: size', 'Reverb: damping', 'Reverb: level', 'Reverb: pre-delay', 'Echo: time', 'Echo: feedback', 'Echo: level', 'Clipper', 'Limiter']);
    expect(selected(markup)).toEqual(['Hall']);
    expect(markup).toContain('>Classic</option>');
    // The clipper is off at 0 dB and shows a dash; a pre-delay reads in milliseconds.
    expect(markup).toMatch(/Clipper<\/span><input[^>]*aria-valuetext="–"/);
    const loud = masterControls({ ...structuredClone(DEFAULT_MASTER), clip: 6, reverb: { ...DEFAULT_MASTER.reverb, type: 'classic', predelay: 0.02 } });
    expect(selected(loud)).toEqual(['Classic']);
    expect(loud).toMatch(/Clipper<\/span><input[^>]*aria-valuetext="6 dB"/);
    expect(loud).toMatch(/Reverb: pre-delay<\/span><input[^>]*aria-valuetext="20 ms"/);
  });
  it('speaks German as well', () => {
    const markup = masterControls(structuredClone(DEFAULT_MASTER), 'de');
    expect(labels(markup)).toEqual(expect.arrayContaining(['Hall: Art', 'Hall: Vorverzögerung', 'Clipper', 'Limiter']));
    expect(selected(markup)).toEqual(['Saal']);
  });
});
