import { useState } from 'react';
import type { MusicDocument } from '../src/types';
import type { EditorProps } from './editor-types';
import { useT } from './i18n';
import { Icon, IconButton } from './icons';
import { Inspector } from './Inspector';
import { ResizablePanel } from './ResizablePanel';
import { formatDb, formatPan } from './view-helpers';

/**
 * Placeholder of the music editor: the layout with every slot of the shell in place and a read-only summary of the
 * song, its tracks and, in the bottom panel, the patterns of the selected track.
 */
export function MusicEditor(props: EditorProps<MusicDocument>) {
  const { document, undo, redo, canUndo, canRedo, settings, slots } = props;
  const t = useT();
  // The selection lives here, so the stage, the bottom panel and the inspector show the same track.
  const [trackId, setTrackId] = useState('');
  const track = document.tracks.find(item => item.id === trackId) ?? document.tracks[0];
  const bars = (count: number) => t(count === 1 ? '1 Takt' : '{count} Takte', { count });

  return <>
    <section className="editor" aria-label={t('Musik-Editor')}>
      {slots.heading}
      <div className="editor-toolbar">
        <div className="toolbar-history">
          <IconButton icon="undo" label={t('Rückgängig (Strg+Z)')} onClick={undo} disabled={!canUndo}/>
          <IconButton icon="redo" label={t('Wiederholen (Strg+Umschalt+Z)')} onClick={redo} disabled={!canRedo}/>
        </div>
        <span className="toolbar-divider"/>
        <span className="toolbar-label">{t('Arrangement')}</span>
        <span className="toolbar-spacer"/>
      </div>
      {slots.alerts}
      <div className="editor-workspace">
        <div className="stage" tabIndex={0} role="region" aria-label={t('Arbeitsfläche')}>
          <div className="stage-summary">
            <div className="stage-chips">
              <span className="chip">{document.bpm} BPM</span>
              <span className="chip">{document.key.tonic} {document.key.scale}</span>
              <span className="chip">{document.timeSignature.join('/')}</span>
              <span className="chip">{bars(document.bars)}</span>
              {document.loop && <span className="chip">
                <Icon name="loop" size={11}/><span>{document.loop.from}–{document.loop.to}</span>
              </span>}
            </div>
            <h2>{t('Spuren')}</h2>
            <div className="row-list">
              {document.tracks.map(item => <div
                key={item.id}
                className={`list-row${item.id === track?.id ? ' selected' : ''}${item.muted ? ' muted-row' : ''}`}
              >
                <button
                  className="row-select"
                  aria-pressed={item.id === track?.id}
                  aria-label={t('Spur {name} wählen', { name: item.name })}
                  onClick={() => setTrackId(item.id)}
                >
                  <span className="row-thumb"><Icon name={item.kind === 'drums' ? 'drum' : 'piano'} size={14}/></span><span>{item.name}</span>
                </button>
                <span className="row-facts">
                  {t(item.patterns.length === 1 ? '1 Pattern' : '{count} Patterns', { count: item.patterns.length })}
                  {' · '}
                  {t(item.clips.length === 1 ? '1 Clip' : '{count} Clips', { count: item.clips.length })}
                </span>
                {item.muted && <Icon name="speaker-off" size={13}/>}
                {item.locked && <Icon name="lock" size={13}/>}
              </div>)}
            </div>
          </div>
        </div>
      </div>
      <div className="status-bar">
        <span>{slots.statusLeft}</span>
        <span>
          {t(document.tracks.length === 1 ? '1 Spur' : '{count} Spuren', { count: document.tracks.length })}
          <i/>{bars(document.bars)}
          <i/>{document.bpm} BPM
        </span>
      </div>
      {settings.showEditorPanel && <ResizablePanel
        id="editor-panel"
        label={t('Unteres Panel')}
        className="editor-panel"
        edge="top"
        minSize={105}
        flexiblePanel=".editor-workspace"
      >
        <div className="panel-bar">
          <span className="panel-title">
            <Icon name={track?.kind === 'drums' ? 'drum' : 'piano'} size={14}/> {track?.name} <span className="muted">{t('PATTERNS')}</span>
          </span>
        </div>
        <div className="row-list">
          {track?.patterns.map(pattern => <div key={pattern.id} className="list-row">
            <span className="row-select"><span className="row-thumb"><Icon name="note" size={14}/></span><span>{pattern.name}</span></span>
            <span className="row-facts">
              {bars(pattern.bars)} · {t(pattern.notes.length === 1 ? '1 Note' : '{count} Noten', { count: pattern.notes.length })}
            </span>
          </div>)}
          {!track?.patterns.length && <p className="empty-small">
            {track ? t('Diese Spur hat noch keine Patterns.') : t('Dieser Song hat noch keine Spuren.')}
          </p>}
        </div>
      </ResizablePanel>}
    </section>
    {settings.showInspector && <Inspector slots={slots}>
      {track
        ? <dl className="facts">
          <div><dt>{t('Spur')}</dt><dd>{track.name}</dd></div>
          <div><dt>{t('Art')}</dt><dd>{track.kind === 'drums' ? t('Schlagzeug') : t('Synthesizer')}</dd></div>
          <div><dt>{t('Lautstärke')}</dt><dd>{formatDb(track.volume)}</dd></div>
          <div><dt>{t('Panorama')}</dt><dd>{formatPan(track.pan)}</dd></div>
          {track.kind === 'synth'
            ? <div><dt>{t('Stimmen')}</dt><dd>{track.polyphony}</dd></div>
            : <div><dt>{t('Drum-Sounds')}</dt><dd>{track.kit.lanes.length}</dd></div>}
          <div><dt>{t('Patterns')}</dt><dd>{track.patterns.length}</dd></div>
          <div><dt>{t('Clips')}</dt><dd>{track.clips.length}</dd></div>
        </dl>
        : <p className="empty-small">{t('Dieser Song hat noch keine Spuren.')}</p>}
    </Inspector>}
  </>;
}
