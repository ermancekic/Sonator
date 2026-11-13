import { useEffect, useState } from 'react';
import type { SfxDocument, SfxLayer } from '../src/types';
import type { EditorProps } from './editor-types';
import { localeOf, useLanguage, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { Inspector } from './Inspector';
import { formatDb, formatDuration, formatPan, noteName } from './view-helpers';

/**
 * Placeholder of the sound-effect editor: the layout with every slot of the shell in place, a read-only summary of
 * the layers, and one real edit (muting a layer) that runs through apply, undo and the history.
 */
export function SfxEditor(props: EditorProps<SfxDocument>) {
  const { document, editable, apply, undo, redo, canUndo, canRedo, settings, setMenus, slots } = props;
  const t = useT();
  const locale = localeOf(useLanguage());
  // The selection lives here, so the stage and the inspector show the same layer.
  const [selectedId, setSelectedId] = useState('');
  const selected = document.layers.find(layer => layer.id === selectedId) ?? document.layers[0];
  const muted = document.layers.filter(layer => layer.muted);
  const seconds = (value: number) => formatDuration(value, locale);

  const toggleMute = (layer: SfxLayer) => void apply(
    [{ op: 'update_layer', layerId: layer.id, muted: !layer.muted }],
    layer.muted ? t('Stummschaltung aufgehoben') : t('Ebene stummgeschaltet'),
  );
  const unmuteAll = () => void apply(
    muted.map(layer => ({ op: 'update_layer' as const, layerId: layer.id, muted: false })),
    t('Stummschaltung aufgehoben'),
  );

  // An editor's own menu; the shell places it between Edit and View and keeps its action current.
  useEffect(() => {
    setMenus([{
      id: 'sound',
      label: t('Sound'),
      items: [{ label: t('Alle Ebenen einschalten'), disabled: !editable || !muted.length, action: unmuteAll }],
    }]);
  });

  return <>
    <section className="editor" aria-label={t('Soundeffekt-Editor')}>
      {slots.heading}
      <div className="editor-toolbar">
        <div className="toolbar-history">
          <IconButton icon="undo" label={t('Rückgängig (Strg+Z)')} onClick={undo} disabled={!canUndo}/>
          <IconButton icon="redo" label={t('Wiederholen (Strg+Umschalt+Z)')} onClick={redo} disabled={!canRedo}/>
        </div>
        <span className="toolbar-divider"/>
        <span className="toolbar-label">{t('Ebenen')}</span>
        <span className="toolbar-spacer"/>
      </div>
      {slots.alerts}
      <div className="editor-workspace">
        <div className="stage" tabIndex={0} role="region" aria-label={t('Arbeitsfläche')}>
          <div className="stage-summary">
            <h2>{t('Ebenen')}</h2>
            <div className="row-list">
              {document.layers.map(layer => <div
                key={layer.id}
                className={`list-row${layer.id === selected?.id ? ' selected' : ''}${layer.muted ? ' muted-row' : ''}`}
              >
                <IconButton
                  icon={layer.muted ? 'speaker-off' : 'speaker'}
                  label={layer.muted ? t('{name} einschalten', { name: layer.name }) : t('{name} stummschalten', { name: layer.name })}
                  disabled={!editable}
                  onClick={() => toggleMute(layer)}
                />
                <button
                  className="row-select"
                  aria-pressed={layer.id === selected?.id}
                  aria-label={t('Ebene {name} wählen', { name: layer.name })}
                  onClick={() => setSelectedId(layer.id)}
                >
                  <span className="row-thumb"><Icon name="wave" size={14}/></span><span>{layer.name}</span>
                </button>
                <span className="row-facts">{noteName(layer.pitch)} · {seconds(layer.start)} · {seconds(layer.length)}</span>
                {layer.locked && <Icon name="lock" size={13}/>}
              </div>)}
            </div>
          </div>
        </div>
      </div>
      <div className="status-bar">
        <span>{slots.statusLeft}</span>
        <span>
          {t(document.layers.length === 1 ? '1 Ebene' : '{count} Ebenen', { count: document.layers.length })}
          <i/>Seed {document.seed}
        </span>
      </div>
    </section>
    {settings.showInspector && <Inspector slots={slots}>
      {selected
        ? <dl className="facts">
          <div><dt>{t('Ebene')}</dt><dd>{selected.name}</dd></div>
          <div><dt>{t('Tonhöhe')}</dt><dd>{noteName(selected.pitch)}</dd></div>
          <div><dt>{t('Start')}</dt><dd>{seconds(selected.start)}</dd></div>
          <div><dt>{t('Länge')}</dt><dd>{seconds(selected.length)}</dd></div>
          <div><dt>{t('Anschlag')}</dt><dd>{selected.velocity}</dd></div>
          <div><dt>{t('Pegel')}</dt><dd>{formatDb(selected.gain)}</dd></div>
          <div><dt>{t('Panorama')}</dt><dd>{formatPan(selected.pan)}</dd></div>
          <div><dt>{t('Wellenform')}</dt><dd>{selected.patch.osc1.wave}</dd></div>
        </dl>
        : <p className="empty-small">{t('Dieser Sound hat keine Ebenen.')}</p>}
    </Inspector>}
  </>;
}
