// Production controls of a song track in the inspector: insert effects (EQ, compressor, ducking) and automation lanes.
import { useRef, useState } from 'react';
import { AUTOMATION_RANGES } from '../src/music';
import type { AutomationParam, Automation, MusicDocument, Operation, Track } from '../src/types';
import { localeOf, msg, useLanguage, useT } from './i18n';
import { IconButton } from './icons';
import { ParamSlider } from './PatchEditor';
import {
  AUTOMATION_HINTS, AUTOMATION_LABELS, AUTOMATION_PARAMS, duckSource, formatPoints, INSERT_KINDS, INSERT_LABELS, INSERT_NAMES, INSERT_SLIDERS,
  insertOperation, insertValue, newLanePoints, parsePoints, type InsertKind,
} from './song-helpers';

/** Saves operations as one revision; resolves to false when the server refused them. */
export type Commit = (operations: Operation[], label: string) => Promise<boolean> | void;
export type Preview = (operations: Operation[] | null) => void;

const INSERT_DESCRIPTIONS: Record<InsertKind, string> = {
  eq: msg('Drei Bänder: Tiefen und Höhen als Kuhschwanz, die Mitten als Glocke.'),
  comp: msg('Regelt Spitzen herunter, damit die Spur gleichmäßiger klingt.'),
  duck: msg('Macht die Spur leiser, solange eine andere laut ist, zum Beispiel den Bass unter der Bassdrum.'),
};

/** EQ, compressor and ducking of a track; switching one on starts it at neutral settings. */
export function InsertEffects({ track, doc, disabled, commit, preview }: {
  track: Track; doc: MusicDocument; disabled: boolean; commit: Commit; preview: Preview;
}) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const inserts = track.inserts ?? {};
  const active = INSERT_KINDS.filter(kind => inserts[kind]);
  const others = doc.tracks.filter(other => other.id !== track.id);
  const setInserts = (change: Partial<Record<InsertKind, object | null>>) => ({ op: 'set_inserts', trackId: track.id, ...change }) as Operation;
  const toggle = (kind: InsertKind, on: boolean) => {
    const name = t(INSERT_NAMES[kind]);
    if (!on) { void commit([setInserts({ [kind]: null })], t('{name} ausgeschaltet', { name })); return; }
    const source = duckSource(doc, track.id);
    if (kind === 'duck' && !source) return;
    void commit([setInserts({ [kind]: kind === 'duck' ? { source } : {} })], t('{name} eingeschaltet', { name }));
  };
  return <details className="compact-details param-group" open={active.length > 0 || undefined}>
    <summary>{t('Insert-Effekte')}{active.length > 0 && <small> · {active.map(kind => t(INSERT_NAMES[kind])).join(', ')}</small>}</summary>
    {INSERT_KINDS.map(kind => {
      const on = !!inserts[kind];
      const unavailable = kind === 'duck' && !others.length;
      return <div key={kind} className={`insert-block${on ? ' on' : ''}`}>
        <label className="param-row inline-check" title={unavailable ? t('Ducking braucht eine zweite Spur als Quelle.') : t(INSERT_DESCRIPTIONS[kind])}>
          <span>{t(INSERT_NAMES[kind])}</span>
          <input type="checkbox" role="switch" checked={on} disabled={disabled || unavailable} onChange={event => toggle(kind, event.target.checked)}/>
        </label>
        {on && kind === 'duck' && <label className="param-row" title={t('Die Spur, unter der diese leiser wird.')}><span>{t('Quelle')}</span>
          <select value={inserts.duck!.source} disabled={disabled}
            onChange={event => void commit([setInserts({ duck: { source: event.target.value } })], t('Insert-Effekt geändert'))}>
            {others.map(other => <option key={other.id} value={other.id}>{other.name}</option>)}
          </select>
        </label>}
        {on && INSERT_SLIDERS[kind].map(spec => <ParamSlider
          key={spec.path} spec={{ ...spec, description: t(spec.description) }} value={insertValue(inserts, spec.path)} label={t(INSERT_LABELS[spec.path])}
          format={spec.path === 'comp.ratio' ? value => `${value.toLocaleString(locale, { maximumFractionDigits: 1 })}:1` : undefined} disabled={disabled}
          onPreview={values => preview(values ? [insertOperation(track.id, values)] : null)}
          onCommit={values => void commit([insertOperation(track.id, values)], t('Insert-Effekt geändert'))}
        />)}
      </div>;
    })}
  </details>;
}

/** The automation lanes of a track, each as bar:value points, and a choice to add a lane for a free parameter. */
export function AutomationLanes({ track, bars, disabled, commit }: { track: Track; bars: number; disabled: boolean; commit: Commit }) {
  const t = useT();
  // The engine appends a lane it rewrites; a fixed order keeps the lanes where they are while editing.
  const lanes = [...track.automation ?? []].sort((a, b) => AUTOMATION_PARAMS.indexOf(a.param) - AUTOMATION_PARAMS.indexOf(b.param));
  const free = AUTOMATION_PARAMS.filter(param => !lanes.some(lane => lane.param === param));
  const add = (param: AutomationParam) => void commit(
    [{ op: 'set_automation', trackId: track.id, param, points: newLanePoints(track, param), curve: 'linear' }],
    t('Automation für {name} hinzugefügt', { name: t(AUTOMATION_LABELS[param]) }),
  );
  return <details className="compact-details param-group" open={lanes.length > 0 || undefined}>
    <summary>{t('Automation')}{lanes.length > 0 && <small> · {lanes.map(lane => t(AUTOMATION_LABELS[lane.param])).join(', ')}</small>}</summary>
    {!lanes.length && <p>{t('Lässt Lautstärke, Panorama, Filter, Tonhöhe oder Effektanteile über den Song wandern: Punkte als Takt:Wert, dazwischen gleitend oder in Stufen.')}</p>}
    {lanes.map(lane => <AutomationLane key={`${track.id}:${lane.param}`} trackId={track.id} lane={lane} bars={bars} disabled={disabled} commit={commit}/>)}
    {free.length > 0 && <label className="param-row"><span>{t('Hinzufügen')}</span>
      <select value="" disabled={disabled} onChange={event => { if (event.target.value) add(event.target.value as AutomationParam); }}>
        <option value="">{t('Parameter wählen …')}</option>
        {free.map(param => <option key={param} value={param}>{t(AUTOMATION_LABELS[param])}</option>)}
      </select>
    </label>}
  </details>;
}

/** One lane: its points as text (committed on Enter or blur when valid), the curve and a remove button. */
function AutomationLane({ trackId, lane, bars, disabled, commit }: { trackId: string; lane: Automation; bars: number; disabled: boolean; commit: Commit }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  // Escape blurs the field too; the blur must then not save what Escape threw away.
  const cancelled = useRef(false);
  const text = formatPoints(lane.points);
  const parsed = draft === null ? null : parsePoints(draft, lane.param, bars);
  const problem = parsed && 'error' in parsed ? t(parsed.error, parsed.params) : '';
  const [min, max] = AUTOMATION_RANGES[lane.param];
  const hint = t(AUTOMATION_HINTS[lane.param], { min, max });
  const name = t(AUTOMATION_LABELS[lane.param]);
  const save = async () => {
    if (cancelled.current) { cancelled.current = false; setDraft(null); return; }
    // An invalid text stays in the field with its problem until it is fixed or Escape restores the lane.
    if (!parsed || 'error' in parsed) return;
    if (formatPoints(parsed.points) === text) { setDraft(null); return; }
    const saved = await commit([{ op: 'set_automation', trackId, param: lane.param, points: parsed.points }], t('Automation für {name} geändert', { name }));
    if (saved !== false) setDraft(null);
  };
  return <div className="automation-lane">
    <div className="automation-head">
      <strong>{name}</strong>
      <select value={lane.curve} disabled={disabled} aria-label={t('Kurve')} title={t('Linear gleitet zwischen den Punkten, Stufen springt an jedem Punkt.')}
        onChange={event => void commit([{ op: 'set_automation', trackId, param: lane.param, points: lane.points, curve: event.target.value as Automation['curve'] }], t('Automation für {name} geändert', { name }))}>
        <option value="linear">{t('Linear')}</option>
        <option value="step">{t('Stufen')}</option>
      </select>
      <IconButton icon="trash" label={t('Automation für {name} entfernen', { name })} disabled={disabled}
        onClick={() => void commit([{ op: 'set_automation', trackId, param: lane.param, clear: true }], t('Automation für {name} entfernt', { name }))}/>
    </div>
    <input
      type="text" className={problem ? 'invalid' : ''} aria-invalid={!!problem} aria-label={t('Punkte für {name}', { name })} spellCheck={false}
      disabled={disabled} value={draft ?? text} placeholder="1:0 5:-6 9:0" title={problem || hint}
      onChange={event => setDraft(event.target.value)} onBlur={() => void save()}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { cancelled.current = true; event.currentTarget.blur(); } }}
    />
    <small className={`automation-hint${problem ? ' invalid' : ''}`}>{problem || hint}</small>
  </div>;
}
