import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { previewOperations } from '../src/engine';
import type { Operation, PatchValue, SfxCategory, SfxDocument, SfxLayer } from '../src/types';
import type { EditorProps } from './editor-types';
import { localeOf, msg, useLanguage, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { Inspector } from './Inspector';
import { MASTER_LABELS, MASTER_SLIDERS, masterOperation, masterValue, slider, type MasterPath } from './mix-helpers';
import { ParamSlider, PatchEditor } from './PatchEditor';
import { player, type InspectedSound } from './player';
import { formatDb, formatDuration, formatPan, noteName } from './view-helpers';
import { WaveView } from './WaveView';
import './sfx.css';

const CATEGORIES: { id: SfxCategory; label: string }[] = [
  { id: 'coin', label: msg('Münze') }, { id: 'laser', label: msg('Laser') }, { id: 'explosion', label: msg('Explosion') },
  { id: 'powerup', label: msg('Power-up') }, { id: 'hit', label: msg('Treffer') }, { id: 'jump', label: msg('Sprung') },
  { id: 'blip', label: msg('Blip') }, { id: 'click', label: msg('Klick') }, { id: 'alarm', label: msg('Alarm') }, { id: 'random', label: msg('Zufall') },
];
const LAYER_SLIDERS = {
  pitch: slider('pitch', 0, 127, 69, '', msg('Tonhöhe als MIDI-Note; 69 ist das A über dem mittleren C.'), { integer: true }),
  start: slider('start', 0, 10, 0, 's', msg('Wann die Ebene einsetzt.'), { scale: 'log' }),
  length: slider('length', 0.001, 10, 0.2, 's', msg('Wie lange der Ton gehalten wird; danach klingt er mit dem Release aus.'), { scale: 'log' }),
  velocity: slider('velocity', 1, 127, 120, '', msg('Anschlagstärke.'), { integer: true }),
  gain: slider('gain', -60, 12, 0, 'dB', msg('Pegel der Ebene.')),
  pan: slider('pan', -1, 1, 0, '', msg('Position zwischen links und rechts.')),
  reverb: slider('reverb', 0, 1, 0, '', msg('Anteil, der in den Hall geht.')),
  delay: slider('delay', 0, 1, 0, '', msg('Anteil, der ins Echo geht.')),
};
const AUTOPLAY_KEY = 'sonator.sfx.autoplay';
const randomSeed = () => Math.floor(Math.random() * 0xffffffff);

/**
 * The sound-effect editor: generators on the left, the picture of the sound in the middle, layers below it, and the
 * properties of the selected layer with its patch on the right. Every finished gesture is one revision.
 */
export function SfxEditor(props: EditorProps<SfxDocument>) {
  const {
    project, presets, detail, document, revisionId, samples, editable, apply, adjustLevels, undo, redo, canUndo, canRedo, settings, externalChange,
    setMenus, setShortcuts, holdExternalChanges, saveInstrument, slots,
  } = props;
  const t = useT();
  const locale = localeOf(useLanguage());
  const sampleRate = project.profile.sampleRate;
  useSyncExternalStore(player.subscribe, player.getVersion);
  // Sample-based layers sound different once a sample or its settings change.
  const samplesSignature = useSyncExternalStore(player.subscribe, () => player.samplesSignature);

  const [selectedId, setSelectedId] = useState('');
  // A preview belongs to the document it was made on; once a new head arrives it no longer applies.
  const [preview, setPreview] = useState<{ base: SfxDocument; operations: Operation[] } | null>(null);
  const [inspected, setInspected] = useState<{ sound: InspectedSound; of: SfxDocument } | null>(null);
  const [autoPlay, setAutoPlay] = useState(() => localStorage.getItem(AUTOPLAY_KEY) !== 'off');
  const [renaming, setRenaming] = useState<string | null>(null);
  const wantPlay = useRef(false);
  const requestId = useRef(0);

  // What is shown and heard: the document, or the document with the change under the cursor.
  const shown = useMemo(() => {
    if (!preview || preview.base !== document) return document;
    try { return previewOperations(document, preview.operations, { profile: project.profile }) as SfxDocument; }
    catch { return document; }
  }, [document, preview, project.profile]);
  const selected = shown.layers.find(layer => layer.id === selectedId) ?? shown.layers[0];
  // The project's own instruments come first; the server resolves names in the same order.
  const instruments = useMemo(() => [
    ...project.profile.bank.map(entry => ({ name: entry.name, group: t('Projekt'), description: '' })),
    ...(presets?.instruments ?? []),
  ], [project.profile.bank, presets, t]);
  const sampleOptions = useMemo(() => samples.map(sample => ({ id: sample.id, name: sample.name })), [samples]);
  const layerTargets = useMemo(() => shown.layers.map(layer => ({ id: layer.id, name: layer.name })), [shown.layers]);
  const seconds = (value: number) => formatDuration(value, locale);

  // Render, analyse and draw off the main thread whenever the sound changes; older answers are dropped.
  useEffect(() => {
    const id = ++requestId.current;
    const timer = setTimeout(() => {
      player.inspect(shown, sampleRate, detail.asset.name).then(sound => {
        if (id !== requestId.current) return;
        setInspected({ sound, of: shown });
        if (wantPlay.current && !preview) { wantPlay.current = false; void player.playRendered(sound); }
      }).catch(() => undefined);
    }, preview ? 30 : 0);
    return () => clearTimeout(timer);
  }, [shown, sampleRate, detail.asset.name, preview, samplesSignature]);

  useEffect(() => { player.setVolume(settings.volume); }, [settings.volume]);
  useEffect(() => () => player.stop(), []);
  // An agent changed the sound: play it when the user asked for that.
  const seenExternal = useRef(externalChange);
  useEffect(() => {
    if (externalChange === seenExternal.current) return;
    seenExternal.current = externalChange;
    if (settings.autoPlayAgentChanges && !player.locked) wantPlay.current = true;
  }, [externalChange, settings.autoPlayAgentChanges]);

  const play = async () => {
    await player.unlock(sampleRate);
    if (inspected && inspected.of === shown) void player.playRendered(inspected.sound);
    else wantPlay.current = true;
  };
  const togglePlay = () => { if (player.playing === 'sound') player.stop(); else void play(); };
  const commit = async (operations: Operation[], label: string) => {
    holdExternalChanges(false);
    // Keep showing the change while it is saved; clearing the preview first would flash the old sound for a moment.
    setPreview({ base: document, operations });
    // Unlocking must happen inside the click or key handler, before the first await.
    if (autoPlay) void player.unlock(sampleRate);
    const saved = await apply(operations, label);
    setPreview(null);
    // Play only what was saved, once the new head arrives; a rejected edit plays nothing.
    if (saved && autoPlay) wantPlay.current = true;
    return saved;
  };
  const previewWith = (operations: Operation[] | null) => { holdExternalChanges(operations !== null); setPreview(operations ? { base: document, operations } : null); };

  const generate = (category: SfxCategory, label: string) => commit([{ op: 'sfx_generate', category, seed: randomSeed() }], t('{name} erzeugt', { name: t(label) }));
  const mutate = () => commit([{ op: 'sfx_mutate', amount: 0.15, seed: randomSeed() }], t('Sound mutiert'));
  const nextLayerId = () => { let n = shown.layers.length + 1; while (shown.layers.some(layer => layer.id === `layer-${n}`)) n++; return `layer-${n}`; };
  const addLayer = async () => { const id = nextLayerId(); if (await commit([{ op: 'add_layer', id, name: t('Ebene {count}', { count: shown.layers.length + 1 }) }], t('Ebene hinzugefügt'))) setSelectedId(id); };
  const duplicateLayer = async () => { if (!selected) return; const id = nextLayerId(); if (await commit([{ op: 'add_layer', id, copyFrom: selected.id }], t('Ebene dupliziert'))) setSelectedId(id); };
  const removeLayer = () => { if (selected && shown.layers.length > 1) void commit([{ op: 'remove_layer', layerId: selected.id }], t('Ebene gelöscht')); };
  const toggle = (layer: SfxLayer, key: 'muted' | 'locked') => void commit(
    [{ op: 'update_layer', layerId: layer.id, [key]: !layer[key] }],
    key === 'muted' ? (layer.muted ? t('Stummschaltung aufgehoben') : t('Ebene stummgeschaltet')) : (layer.locked ? t('Ebene entsperrt') : t('Ebene gesperrt')),
  );
  const layerOperation = (layer: SfxLayer, values: Record<string, PatchValue>): Operation => {
    const { reverb, delay, ...fields } = values as Record<string, number>;
    const sends = { ...(reverb !== undefined ? { reverb } : {}), ...(delay !== undefined ? { delay } : {}) };
    return { op: 'update_layer', layerId: layer.id, ...fields, ...(Object.keys(sends).length ? { sends } : {}) };
  };
  const canEdit = editable && !!selected && !selected.locked;

  useEffect(() => {
    setMenus([{
      id: 'sound', label: t('Sound'),
      items: [
        { label: player.playing === 'sound' ? t('Stoppen') : t('Abspielen'), shortcut: t('Leertaste'), action: togglePlay },
        'separator',
        ...CATEGORIES.map(category => ({ label: t('{name} erzeugen', { name: t(category.label) }), disabled: !editable, action: () => void generate(category.id, category.label) })),
        'separator',
        { label: t('Mutieren'), disabled: !editable, action: () => void mutate() },
        'separator',
        { label: t('Ebene hinzufügen'), disabled: !editable || shown.layers.length >= 8, action: () => void addLayer() },
        { label: t('Ebene duplizieren'), disabled: !editable || !selected || shown.layers.length >= 8, action: () => void duplicateLayer() },
        { label: t('Ebene löschen'), disabled: !canEdit || shown.layers.length < 2, action: removeLayer },
      ],
    }]);
    setShortcuts(action => {
      if (action === 'play-toggle') { togglePlay(); return true; }
      if (action === 'duplicate' && editable) { void duplicateLayer(); return true; }
      if (action === 'delete' && canEdit && shown.layers.length > 1) { removeLayer(); return true; }
      return false;
    });
  });

  const report = inspected?.sound.report;
  const stale = !inspected || inspected.of !== shown;
  const issues = report?.issues ?? [];
  const pitchText = (hz: number | null | undefined) => hz == null ? '–' : `${Math.round(hz)} Hz`;

  return <>
    <section className="editor" aria-label={t('Soundeffekt-Editor')}>
      {slots.heading}
      <div className="editor-toolbar">
        <div className="toolbar-history">
          <IconButton icon="undo" label={t('Rückgängig (Strg+Z)')} onClick={undo} disabled={!canUndo}/>
          <IconButton icon="redo" label={t('Wiederholen (Strg+Umschalt+Z)')} onClick={redo} disabled={!canRedo}/>
        </div>
        <span className="toolbar-divider"/>
        <div className="transport">
          <IconButton icon={player.playing === 'sound' ? 'stop' : 'play'} label={player.playing === 'sound' ? t('Stoppen (Leertaste)') : t('Abspielen (Leertaste)')} onClick={togglePlay} active={player.playing === 'sound'}/>
          <span className="transport-time">{report ? seconds(report.durationSec) : '–'}</span>
        </div>
        <label className="inline-check" title={t('Spielt den Sound nach jeder Änderung ab.')}>
          <input type="checkbox" role="switch" checked={autoPlay} onChange={event => { setAutoPlay(event.target.checked); localStorage.setItem(AUTOPLAY_KEY, event.target.checked ? 'on' : 'off'); }}/>
          {t('Bei Änderung abspielen')}
        </label>
        <span className="toolbar-spacer"/>
        {player.locked && <button className="chip amber" onClick={() => void player.unlock(sampleRate)}><Icon name="speaker-off" size={13}/> {t('Audio aktivieren')}</button>}
      </div>
      {slots.alerts}
      <div className="editor-workspace">
        <div className="rail generators" role="toolbar" aria-label={t('Generatoren')}>
          {CATEGORIES.map(category => <button key={category.id} disabled={!editable} title={t('{name} erzeugen', { name: t(category.label) })} onClick={() => void generate(category.id, category.label)}>
            {t(category.label)}
          </button>)}
          <span className="rail-divider"/>
          <button disabled={!editable} title={t('Verändert alle Regler ein wenig: eine Variation desselben Sounds.')} onClick={() => void mutate()}>
            <Icon name="mutate" size={14}/> {t('Mutieren')}
          </button>
        </div>
        <div className="stage sfx-stage" tabIndex={0} role="region" aria-label={t('Arbeitsfläche')}>
          <WaveView image={inspected?.sound.image ?? null} seconds={inspected?.sound.report.durationSec ?? 0} stale={stale}/>
          {report && <div className="analysis">
            <dl className="analysis-facts">
              <div><dt>{t('Länge')}</dt><dd>{seconds(report.durationSec)}</dd></div>
              <div><dt>{t('Spitze')}</dt><dd>{formatDb(report.level.peakDb)}</dd></div>
              <div><dt>{t('RMS')}</dt><dd>{formatDb(report.level.rmsDb)}</dd></div>
              <div><dt>{t('Attack')}</dt><dd>{report.sfx?.attackMs ?? 0} ms</dd></div>
              <div><dt>{t('Decay')}</dt><dd>{report.sfx?.decayMs ?? 0} ms</dd></div>
              <div><dt>{t('Tonhöhe')}</dt><dd>{pitchText(report.sfx?.pitch.startHz)} → {pitchText(report.sfx?.pitch.endHz)}</dd></div>
              <div><dt>{t('Helligkeit')}</dt><dd>{report.spectrum.centroidHz} Hz</dd></div>
              <div><dt>{t('Rauschanteil')}</dt><dd>{Math.round((report.sfx?.noisiness ?? 0) * 100)} %</dd></div>
            </dl>
            {issues.length > 0 && <ul className="issue-list">
              {issues.map(issue => <li key={issue.code} className={issue.severity}><b>{issue.code}</b> {issue.message}</li>)}
            </ul>}
          </div>}
          <div className="layer-strip">
            <div className="panel-bar">
              <span className="panel-title">{t('Ebenen')}</span>
              <span className="toolbar-spacer"/>
              <IconButton icon="plus" label={t('Ebene hinzufügen')} disabled={!editable || shown.layers.length >= 8} onClick={() => void addLayer()}/>
              <IconButton icon="duplicate" label={t('Ebene duplizieren')} disabled={!editable || !selected || shown.layers.length >= 8} onClick={() => void duplicateLayer()}/>
              <IconButton icon="trash" label={t('Ebene löschen')} disabled={!canEdit || shown.layers.length < 2} onClick={removeLayer}/>
            </div>
            <div className="row-list">
              {shown.layers.map(layer => {
                const total = Math.max(report?.durationSec ?? 0, layer.start + layer.length, 0.05);
                return <div key={layer.id} className={`list-row${layer.id === selected?.id ? ' selected' : ''}${layer.muted ? ' muted-row' : ''}`}>
                  <IconButton
                    icon={layer.muted ? 'speaker-off' : 'speaker'} disabled={!editable || layer.locked}
                    label={layer.muted ? t('{name} einschalten', { name: layer.name }) : t('{name} stummschalten', { name: layer.name })}
                    onClick={() => toggle(layer, 'muted')}
                  />
                  <button className="row-select" aria-pressed={layer.id === selected?.id} aria-label={t('Ebene {name} wählen', { name: layer.name })} onClick={() => setSelectedId(layer.id)}>
                    <span className="row-thumb"><Icon name="wave" size={14}/></span><span>{layer.name}</span>
                  </button>
                  {/* Where the layer sounds within the whole effect. */}
                  <span className="layer-span" aria-hidden="true"><i style={{ left: `${layer.start / total * 100}%`, width: `${Math.max(1.5, layer.length / total * 100)}%` }}/></span>
                  <span className="row-facts">{noteName(layer.pitch)} · {seconds(layer.length)}</span>
                  <IconButton icon={layer.locked ? 'lock' : 'unlock'} disabled={!editable} active={layer.locked}
                    label={layer.locked ? t('{name} entsperren', { name: layer.name }) : t('{name} sperren', { name: layer.name })} onClick={() => toggle(layer, 'locked')}/>
                </div>;
              })}
            </div>
          </div>
        </div>
      </div>
      <div className="status-bar">
        <span>{slots.statusLeft}</span>
        <span>
          {t(shown.layers.length === 1 ? '1 Ebene' : '{count} Ebenen', { count: shown.layers.length })}
          <i/>{sampleRate / 1000} kHz
          <i/>Seed {shown.seed}
        </span>
      </div>
    </section>
    {settings.showInspector && <Inspector slots={slots} feedback={{
      asset: detail.asset, revisionId, targets: layerTargets,
      // Seconds into the sound while it plays.
      position: () => { const time = player.soundTime(); return time >= 0 ? time : null; },
    }}>
      {selected ? <>
        <div className="param-group">
          <label className="param-row"><span>{t('Name')}</span>
            <input type="text" className="span-2" maxLength={160} disabled={!canEdit} value={renaming ?? selected.name}
              onChange={event => setRenaming(event.target.value)}
              onBlur={() => { const name = renaming?.trim(); setRenaming(null); if (name && name !== selected.name) void commit([{ op: 'update_layer', layerId: selected.id, name }], t('Ebene umbenannt')); }}
              onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setRenaming(null); event.currentTarget.blur(); } }}/>
          </label>
          {(Object.keys(LAYER_SLIDERS) as (keyof typeof LAYER_SLIDERS)[]).map(key => {
            const spec = LAYER_SLIDERS[key];
            const value = key === 'reverb' || key === 'delay' ? selected.sends[key] : selected[key];
            const labels = { pitch: t('Tonhöhe'), start: t('Start'), length: t('Länge'), velocity: t('Anschlag'), gain: t('Pegel'), pan: t('Panorama'), reverb: t('Hall'), delay: t('Echo') };
            return <ParamSlider key={key} spec={{ ...spec, description: t(spec.description) }} value={value} label={labels[key]} disabled={!canEdit}
              format={key === 'pitch' ? pitch => `${noteName(pitch)} · ${pitch}` : key === 'pan' ? formatPan : key === 'velocity' ? String : undefined}
              onPreview={values => previewWith(values ? [layerOperation(selected, values)] : null)}
              onCommit={values => void commit([layerOperation(selected, values)], t('Ebene geändert'))}/>;
          })}
        </div>
        <PatchEditor
          patch={selected.patch} disabled={!canEdit} presets={instruments} samples={sampleOptions} onSave={name => saveInstrument(name, selected.patch)}
          onPreview={params => previewWith(params ? [{ op: 'patch_params', layerId: selected.id, params }] : null)}
          onCommit={params => void commit([{ op: 'patch_params', layerId: selected.id, params }], t('Klang geändert'))}
          onPreset={name => void commit([{ op: 'set_instrument', layerId: selected.id, preset: name }], t('Instrument {name} geladen', { name }))}
        />
        <details className="compact-details param-group">
          <summary>{t('Master')}</summary>
          {(Object.keys(MASTER_SLIDERS) as MasterPath[]).map(path => {
            return <ParamSlider key={path} spec={{ ...MASTER_SLIDERS[path], description: t(MASTER_SLIDERS[path].description) }} value={masterValue(shown.master, path)} label={t(MASTER_LABELS[path])} disabled={!editable}
              onPreview={values => previewWith(values ? [masterOperation(values)] : null)}
              onCommit={values => void commit([masterOperation(values)], t('Master geändert'))}/>;
          })}
          <label className="param-row inline-check" title={t('Fängt Pegelspitzen ab, damit nichts übersteuert.')}>
            <span>{t('Limiter')}</span>
            <input type="checkbox" role="switch" checked={shown.master.limiter} disabled={!editable} onChange={event => void commit([{ op: 'set_master', limiter: event.target.checked }], t('Master geändert'))}/>
          </label>
          <div className="level-actions">
            <button className="button small" disabled={!editable} onClick={() => void adjustLevels('normalize')}
              title={t('Misst den Sound und stellt den Master so, dass die Spitze den Zielpegel des Klangprofils ({target} dB) erreicht.', { target: project.profile.loudness.sfxPeakDb })}>
              <Icon name="sliders" size={13}/> {t('Pegel angleichen')}
            </button>
          </div>
        </details>
      </> : <p className="empty-small">{t('Dieser Sound hat keine Ebenen.')}</p>}
    </Inspector>}
  </>;
}
