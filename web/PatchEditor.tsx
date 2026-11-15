import { useState } from 'react';
import { PATCH_PARAMS, getPatchParam, type ParamSpec } from '../src/patch';
import type { Adsr, Patch, PatchValue, PresetInfo } from '../src/types';
import { localeOf, useLanguage, useT } from './i18n';
import { NUMBER_PARAMS, OPTION_LABELS, PARAM_GROUPS, PARAM_LABELS, envelopePoints, formatParam, fromSlider, parseSteps, toSlider } from './patch-helpers';

export interface PatchEditorProps {
  patch: Patch;
  disabled?: boolean;
  /** While a slider moves: the values under the cursor, for a live preview. null when the gesture is over. */
  onPreview(params: Record<string, PatchValue> | null): void;
  /** One finished change: becomes one revision. */
  onCommit(params: Record<string, PatchValue>): void;
  /** Instruments to choose from, with the handler that replaces the whole patch. */
  presets?: PresetInfo[];
  onPreset?(name: string): void;
  /** Groups that start open; the others are folded. */
  open?: ParamSpec['group'][];
  /** Keeps the patch in the project's instrument bank under a name. */
  onSave?(name: string): Promise<boolean> | void;
  /** The project's samples, for oscillators that play one. */
  samples?: { id: string; name: string }[];
}

/** Bank names are IDs: letters, digits, - and _. */
export const bankName = (text: string) => text.trim().replace(/\s+/g, '-').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100);

function SaveToBank({ disabled, onSave }: { disabled?: boolean; onSave(name: string): Promise<boolean> | void }) {
  const t = useT();
  const [name, setName] = useState<string | null>(null);
  if (name === null) {
    return <div className="param-row"><span/>
      <button type="button" className="link-button bank-open" disabled={disabled} onClick={() => setName('')}>{t('Im Projekt speichern …')}</button>
    </div>;
  }
  const clean = bankName(name);
  const save = () => { if (clean) void Promise.resolve(onSave(clean)).then(() => setName(null)); };
  return <label className="param-row"><span>{t('Name')}</span>
    <span className="bank-save">
      <input type="text" autoFocus value={name} placeholder={t('z. B. held-lead')} onChange={event => setName(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); save(); } if (event.key === 'Escape') setName(null); }}/>
      <button type="button" className="button small" disabled={!clean} onClick={save}>{t('Speichern')}</button>
    </span>
  </label>;
}

const SLIDER_STEPS = 1000;

/** The curve of an ADSR envelope; the dashed line marks where the note is released. */
export function EnvelopeGraph({ adsr, label }: { adsr: Adsr; label: string }) {
  const points = envelopePoints(adsr);
  const width = 220, height = 48;
  const path = points.map(([x, y], index) => `${index ? 'L' : 'M'}${(x * width).toFixed(1)} ${((1 - y) * (height - 4) + 2).toFixed(1)}`).join(' ');
  const held = Math.max(adsr.attack + adsr.decay * 1.2, 0.05);
  const release = held / (held + adsr.release) * width;
  return <svg className="envelope-graph" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} preserveAspectRatio="none">
    <path d={`${path} L${width} ${height} L0 ${height} Z`} className="envelope-fill"/>
    <path d={path} className="envelope-line"/>
    <line x1={release} x2={release} y1={0} y2={height} className="envelope-release"/>
  </svg>;
}

/** What a slider needs to know about its value; every patch parameter has one, other controls describe theirs the same way. */
export type SliderSpec = Pick<ParamSpec, 'path' | 'min' | 'max' | 'scale' | 'integer' | 'unit' | 'default' | 'description' | 'off'>;

/**
 * One labelled slider. It previews while it moves and commits once when the gesture ends; a double-click restores
 * the default. path names the value in the records passed to onPreview and onCommit.
 */
export function ParamSlider({ spec, value, label, format, disabled, onPreview, onCommit }: {
  spec: SliderSpec; value: number; label?: string; format?(value: number): string; disabled?: boolean;
} & Pick<PatchEditorProps, 'onPreview' | 'onCommit'>) {
  const t = useT();
  const locale = localeOf(useLanguage());
  // While dragging, the slider shows its own value: the document only changes when the gesture is committed.
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  const commit = () => {
    if (draft === null) return;
    const next = draft;
    setDraft(null);
    onPreview(null);
    if (next !== value) onCommit({ [spec.path]: next });
  };
  const text = label ?? t(PARAM_LABELS[spec.path] ?? spec.path);
  const shownText = format ? format(shown) : formatParam(spec as ParamSpec, shown, locale);
  return <label className="param-row" title={spec.description}>
    <span>{text}</span>
    <input
      type="range" min={0} max={SLIDER_STEPS} step={1} disabled={disabled}
      value={Math.round(toSlider(spec as ParamSpec, shown) * SLIDER_STEPS)}
      aria-valuetext={shownText}
      onChange={event => {
        const next = fromSlider(spec as ParamSpec, Number(event.target.value) / SLIDER_STEPS);
        setDraft(next);
        onPreview({ [spec.path]: next });
      }}
      onPointerUp={commit} onKeyUp={commit} onBlur={commit}
      onDoubleClick={() => { if (!disabled && spec.default !== value) onCommit({ [spec.path]: spec.default }); }}
    />
    <output className="param-value">{shownText}</output>
  </label>;
}

/** Sliders, switches and choices for every parameter of a patch, grouped in signal order. */
export function PatchEditor({ patch, disabled, onPreview, onCommit, presets, onPreset, open = ['osc1', 'amp'], onSave, samples }: PatchEditorProps) {
  const t = useT();
  // Text being typed into a list field, per parameter, until it is committed.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const control = (spec: ParamSpec) => {
    const value = getPatchParam(patch, spec.path);
    const label = t(PARAM_LABELS[spec.path] ?? spec.path);
    if (spec.kind === 'number') return <ParamSlider key={spec.path} spec={spec} value={value as number} disabled={disabled} onPreview={onPreview} onCommit={onCommit}/>;
    if (spec.kind === 'text') {
      return <label className="param-row" key={spec.path} title={spec.description}>
        <span>{label}</span>
        <select value={value as string} disabled={disabled} onChange={event => onCommit({ [spec.path]: event.target.value })}>
          <option value="">{t('Kein Sample')}</option>
          {(samples ?? []).map(sample => <option key={sample.id} value={sample.id}>{sample.name}</option>)}
          {value && !(samples ?? []).some(sample => sample.id === value) && <option value={value as string}>{value as string}</option>}
        </select>
      </label>;
    }
    if (spec.kind === 'enum') {
      return <label className="param-row" key={spec.path} title={spec.description}>
        <span>{label}</span>
        <select value={value as string} disabled={disabled} onChange={event => onCommit({ [spec.path]: event.target.value })}>
          {spec.options!.map(option => <option key={option} value={option}>{t(OPTION_LABELS[option] ?? option)}</option>)}
        </select>
      </label>;
    }
    if (spec.kind === 'boolean') {
      return <label className="param-row inline-check" key={spec.path} title={spec.description}>
        <span>{label}</span>
        <input type="checkbox" role="switch" checked={value as boolean} disabled={disabled} onChange={event => onCommit({ [spec.path]: event.target.checked })}/>
      </label>;
    }
    const current = (value as number[]).join(', ');
    const draft = drafts[spec.path];
    const invalid = draft !== undefined && parseSteps(draft, spec) === null;
    const clear = () => setDrafts(previous => { const next = { ...previous }; delete next[spec.path]; return next; });
    const commitSteps = () => {
      const parsed = draft === undefined ? null : parseSteps(draft, spec);
      clear();
      if (parsed && parsed.join() !== (value as number[]).join()) onCommit({ [spec.path]: parsed });
    };
    return <label className="param-row" key={spec.path} title={spec.description}>
      <span>{label}</span>
      <input
        type="text" className={invalid ? 'invalid' : ''} disabled={disabled} placeholder={spec.path === 'arp.steps' ? t('z. B. 0, 7, 12') : `${spec.min} … ${spec.max}`} value={draft ?? current}
        aria-invalid={invalid}
        onChange={event => { const text = event.target.value; setDrafts(previous => ({ ...previous, [spec.path]: text })); }} onBlur={commitSteps}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { clear(); event.currentTarget.blur(); } }}
      />
    </label>;
  };
  // Table and sample settings matter only for an oscillator that plays them.
  const relevant = (spec: ParamSpec) => {
    const osc = spec.path.startsWith('osc1.') ? patch.osc1 : spec.path.startsWith('osc2.') ? patch.osc2 : null;
    if (osc && spec.path.endsWith('.table')) return osc.wave === 'table';
    if (osc && spec.path.endsWith('.sample')) return osc.wave === 'sample';
    return true;
  };

  return <div className="patch-editor">
    {presets && onPreset && <label className="param-row">
      <span>{t('Instrument')}</span>
      <select value="" disabled={disabled} onChange={event => { if (event.target.value) onPreset(event.target.value); }}>
        <option value="">{t('Vorlage laden …')}</option>
        {[...new Set(presets.map(preset => preset.group))].map(group => <optgroup key={group} label={group}>
          {presets.filter(preset => preset.group === group).map(preset => <option key={preset.name} value={preset.name} title={preset.description}>{preset.name}</option>)}
        </optgroup>)}
      </select>
    </label>}
    {onSave && <SaveToBank disabled={disabled} onSave={onSave}/>}
    {PARAM_GROUPS.map(group => {
      const specs = PATCH_PARAMS.filter(spec => spec.group === group.id);
      // An oscillator that is switched off, a filter set to "off", a single unison voice or a silent body folds away its remaining controls.
      const off = (group.id === 'osc2' && patch.osc2.level === 0 && patch.fm === 0) || (group.id === 'filter' && patch.filter.type === 'off')
        || (group.id === 'unison' && patch.unison.voices === 1) || (group.id === 'body' && patch.body.mix === 0);
      const envelope = group.id === 'amp' ? patch.amp : group.id === 'filter' && !off ? patch.filter.env : null;
      return <details className="compact-details param-group" key={group.id} open={open.includes(group.id) || undefined}>
        <summary>{t(group.label)}{off && <small> · {t('Aus')}</small>}</summary>
        {envelope && <EnvelopeGraph adsr={envelope} label={t('Hüllkurve')}/>}
        {specs.filter(spec => relevant(spec) && (!off || ['osc2.level', 'fm', 'osc2.wave', 'filter.type', 'unison.voices', 'body.mix'].includes(spec.path))).map(control)}
      </details>;
    })}
  </div>;
}

export { NUMBER_PARAMS };
