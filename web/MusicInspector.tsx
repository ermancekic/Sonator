import { useEffect, useRef, useState } from 'react';
import { SCALE_NAMES } from '../src/theory';
import type { DrumLane, MusicDocument, Operation, Patch, PatchValue, PresetInfo, Track } from '../src/types';
import { lastUsedBar } from './arrangement-helpers';
import { useT } from './i18n';
import { Icon, IconButton } from './icons';
import { MASTER_LABELS, MASTER_SLIDERS, TRACK_SLIDERS, masterOperation, masterValue, slider, trackOperation, type MasterPath } from './mix-helpers';
import { ParamSlider, PatchEditor } from './PatchEditor';
import { player } from './player';
import { useSongPlaying } from './use-playhead';
import { formatPan } from './view-helpers';

type Commit = (operations: Operation[], label: string) => void;
type Preview = (operations: Operation[] | null) => void;

const TONICS = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'];
const METERS: [number, number][] = [[4, 4], [3, 4], [2, 4], [5, 4], [6, 8], [7, 8], [12, 8]];
const POLYPHONY = slider('polyphony', 1, 16, 8, '', '', { integer: true });
const SWING = slider('swing', 0, 0.6, 0, '', '');

/** A text field that commits on Enter or when it loses focus. */
function NameField({ value, disabled, onCommit }: { value: string; disabled: boolean; onCommit(name: string): void }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  return <label className="param-row"><span>{t('Name')}</span>
    <input
      type="text" maxLength={160} disabled={disabled} value={draft ?? value}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => { const name = draft?.trim(); setDraft(null); if (name && name !== value) onCommit(name); }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); } }}
    />
  </label>;
}

/** Name, instrument or kit of the selected track. */
export function TrackProperties({ track, editable, instruments, kits, commit, preview, auditionLane, saveInstrument }: {
  track: Track; editable: boolean; instruments: PresetInfo[] | undefined; kits: PresetInfo[] | undefined;
  commit: Commit; preview: Preview; auditionLane(lane: DrumLane): void; saveInstrument(name: string, patch: Patch): Promise<boolean>;
}) {
  const t = useT();
  const disabled = !editable || track.locked;
  const patchPreview = (laneId?: string) => (params: Record<string, PatchValue> | null) =>
    preview(params ? [{ op: 'patch_params', trackId: track.id, ...(laneId ? { laneId } : {}), params }] : null);
  return <>
    <div className="param-group">
      <NameField value={track.name} disabled={disabled} onCommit={name => commit([{ op: 'update_track', trackId: track.id, name }], t('Spur umbenannt'))}/>
      <label className="param-row inline-check" title={t('Eine gesperrte Spur kann nicht verändert werden.')}>
        <span>{t('Gesperrt')}</span>
        <input type="checkbox" role="switch" checked={track.locked} disabled={!editable}
          onChange={event => commit([{ op: 'update_track', trackId: track.id, locked: event.target.checked }], event.target.checked ? t('Spur gesperrt') : t('Spur entsperrt'))}/>
      </label>
      {track.kind === 'synth' && <ParamSlider spec={POLYPHONY} value={track.polyphony} label={t('Stimmen')} format={String} disabled={disabled}
        onPreview={() => undefined} onCommit={values => commit([{ op: 'update_track', trackId: track.id, polyphony: values.polyphony as number }], t('Stimmenzahl geändert'))}/>}
      {track.kind === 'drums' && <label className="param-row"><span>{t('Drum-Kit')}</span>
        <select value="" disabled={disabled} onChange={event => { if (event.target.value) commit([{ op: 'set_instrument', trackId: track.id, kit: event.target.value }], t('Drum-Kit {name} geladen', { name: event.target.value })); }}>
          <option value="">{t('Kit laden …')}</option>
          {kits?.map(kit => <option key={kit.name} value={kit.name} title={kit.description}>{kit.name}</option>)}
        </select>
      </label>}
    </div>
    {track.kind === 'synth'
      ? <PatchEditor
        patch={track.patch} disabled={disabled} presets={instruments} onSave={name => saveInstrument(name, track.patch)}
        onPreview={patchPreview()}
        onCommit={params => commit([{ op: 'patch_params', trackId: track.id, params }], t('Klang geändert'))}
        onPreset={name => commit([{ op: 'set_instrument', trackId: track.id, preset: name }], t('Instrument {name} geladen', { name }))}
      />
      : track.kit.lanes.map(lane => <details key={lane.id} className="compact-details param-group drum-lane">
        <summary>
          <span>{lane.name}</span>
          <IconButton icon="play" label={t('{name} anhören', { name: lane.name })} onClick={event => { event.preventDefault(); auditionLane(lane); }}/>
        </summary>
        <PatchEditor
          patch={lane.patch} disabled={disabled} presets={instruments} open={['amp']} onSave={name => saveInstrument(name, lane.patch)}
          onPreview={patchPreview(lane.id)}
          onCommit={params => commit([{ op: 'patch_params', trackId: track.id, laneId: lane.id, params }], t('Klang geändert'))}
          onPreset={name => commit([{ op: 'set_instrument', trackId: track.id, laneId: lane.id, preset: name }], t('Instrument {name} geladen', { name }))}
        />
      </details>)}
  </>;
}

/** Tempo is in the transport; everything else that belongs to the whole song is here. */
export function SongSettings({ doc, editable, commit }: { doc: MusicDocument; editable: boolean; commit: Commit }) {
  const t = useT();
  const [bars, setBars] = useState<string | null>(null);
  const minimum = Math.max(1, lastUsedBar(doc));
  const setSong = (change: Omit<Extract<Operation, { op: 'song_settings' }>, 'op'>, label: string) => commit([{ op: 'song_settings', ...change }], label);
  const commitBars = () => {
    const value = Number(bars);
    setBars(null);
    if (bars === null || !Number.isInteger(value) || value === doc.bars) return;
    setSong({ bars: Math.min(256, Math.max(minimum, value)) }, t('Songlänge geändert'));
  };
  return <details className="compact-details param-group" open>
    <summary>{t('Song')}</summary>
    <label className="param-row" title={t('Kürzer als der letzte belegte Takt geht nicht.')}><span>{t('Takte')}</span>
      <input type="number" min={minimum} max={256} disabled={!editable} value={bars ?? String(doc.bars)}
        onChange={event => setBars(event.target.value)} onBlur={commitBars}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
    </label>
    <label className="param-row"><span>{t('Taktart')}</span>
      <select disabled={!editable} value={doc.timeSignature.join('/')}
        onChange={event => setSong({ timeSignature: event.target.value.split('/').map(Number) as [number, number] }, t('Taktart geändert'))}>
        {METERS.some(meter => meter.join('/') === doc.timeSignature.join('/')) ? null : <option>{doc.timeSignature.join('/')}</option>}
        {METERS.map(meter => <option key={meter.join('/')} value={meter.join('/')}>{meter.join('/')}</option>)}
      </select>
    </label>
    <label className="param-row"><span>{t('Grundton')}</span>
      <select disabled={!editable} value={doc.key.tonic} onChange={event => setSong({ key: { ...doc.key, tonic: event.target.value } }, t('Tonart geändert'))}>
        {TONICS.map(tonic => <option key={tonic} value={tonic}>{tonic}</option>)}
      </select>
    </label>
    <label className="param-row"><span>{t('Tonleiter')}</span>
      <select disabled={!editable} value={doc.key.scale} onChange={event => setSong({ key: { ...doc.key, scale: event.target.value } }, t('Tonart geändert'))}>
        {SCALE_NAMES.map(scale => <option key={scale} value={scale}>{scale}</option>)}
      </select>
    </label>
    <ParamSlider spec={{ ...SWING, description: t('Verzögert jede zweite Sechzehntel: ein lockerer, swingender Groove.') }} value={doc.swing} label={t('Swing')}
      format={value => `${Math.round(value * 100)} %`} disabled={!editable}
      onPreview={() => undefined} onCommit={values => setSong({ swing: values.swing as number }, t('Swing geändert'))}/>
    <div className="param-row loop-row"><span>{t('Loop')}</span>
      {doc.loop
        ? <span className="loop-value">{t('Takt {from} bis {to}', { from: doc.loop.from, to: doc.loop.to })}
          <button className="link-button" disabled={!editable} onClick={() => setSong({ loop: null }, t('Loop-Bereich entfernt'))}>{t('Entfernen')}</button></span>
        : <span className="loop-value muted">{t('Ganzer Song')}
          <button className="link-button" disabled={!editable} onClick={() => setSong({ loop: { from: 1, to: doc.bars } }, t('Loop-Bereich gesetzt'))}>{t('Setzen')}</button></span>}
    </div>
  </details>;
}

/** Output level of the editor, read from the analyser while something plays. */
function OutputMeter() {
  const t = useT();
  const bar = useRef<HTMLSpanElement>(null);
  const playing = useSongPlaying();
  useEffect(() => {
    const element = bar.current;
    if (!element) return;
    if (!playing || !player.analyser) { element.style.setProperty('--level', '0%'); return; }
    const analyser = player.analyser;
    const data = new Float32Array(analyser.fftSize);
    let frame = 0, held = 0;
    const loop = () => {
      analyser.getFloatTimeDomainData(data);
      let peak = 0;
      for (const value of data) peak = Math.max(peak, Math.abs(value));
      // Fall back slowly so short peaks stay readable.
      held = Math.max(peak, held * 0.92);
      const db = held > 1e-5 ? 20 * Math.log10(held) : -90;
      element.style.setProperty('--level', `${Math.max(0, Math.min(100, (db + 60) / 60 * 100))}%`);
      element.classList.toggle('hot', db > -6);
      element.classList.toggle('clip', held >= 0.999);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  return <label className="param-row"><span>{t('Ausgang')}</span><span className="meter output-meter" ref={bar}><i/></span></label>;
}

/** Level, pan and sends of every track, and the master bus. */
export function Mixer({ doc, editable, solo, commit, preview, onSolo }: {
  doc: MusicDocument; editable: boolean; solo: ReadonlySet<string>; commit: Commit; preview: Preview; onSolo(track: Track): void;
}) {
  const t = useT();
  const labels = { volume: t('Lautstärke'), pan: t('Panorama'), reverb: t('Hall'), delay: t('Echo') };
  return <>
    <details className="compact-details param-group mixer" open>
      <summary>{t('Mixer')}</summary>
      {doc.tracks.map(track => <div key={track.id} className={`mixer-track${track.muted ? ' muted' : ''}`}>
        <div className="mixer-head">
          <Icon name={track.kind === 'drums' ? 'drum' : 'piano'} size={13}/>
          <span>{track.name}</span>
          <button className={`mini${track.muted ? ' on' : ''}`} aria-pressed={track.muted} disabled={!editable || track.locked}
            title={track.muted ? t('{name} einschalten', { name: track.name }) : t('{name} stummschalten', { name: track.name })}
            onClick={() => commit([{ op: 'update_track', trackId: track.id, muted: !track.muted }], track.muted ? t('Stummschaltung aufgehoben') : t('Spur stummgeschaltet'))}>M</button>
          <button className={`mini solo${solo.has(track.id) ? ' on' : ''}`} aria-pressed={solo.has(track.id)} title={t('Nur {name} hören', { name: track.name })} onClick={() => onSolo(track)}>S</button>
        </div>
        {(Object.keys(TRACK_SLIDERS) as (keyof typeof TRACK_SLIDERS)[]).map(key => {
          const value = key === 'reverb' || key === 'delay' ? track.sends[key] : track[key];
          return <ParamSlider key={key} spec={{ ...TRACK_SLIDERS[key], description: t(TRACK_SLIDERS[key].description) }} value={value} label={labels[key]}
            format={key === 'pan' ? formatPan : undefined} disabled={!editable || track.locked}
            onPreview={values => preview(values ? [trackOperation(track.id, values)] : null)}
            onCommit={values => commit([trackOperation(track.id, values)], t('Mix geändert'))}/>;
        })}
      </div>)}
      {!doc.tracks.length && <p className="empty-small">{t('Dieser Song hat noch keine Spuren.')}</p>}
    </details>
    <details className="compact-details param-group">
      <summary>{t('Master')}</summary>
      <OutputMeter/>
      {(Object.keys(MASTER_SLIDERS) as MasterPath[]).map(path => <ParamSlider
        key={path} spec={{ ...MASTER_SLIDERS[path], description: t(MASTER_SLIDERS[path].description) }} value={masterValue(doc.master, path)}
        label={t(MASTER_LABELS[path])} disabled={!editable}
        onPreview={values => preview(values ? [masterOperation(values)] : null)}
        onCommit={values => commit([masterOperation(values)], t('Master geändert'))}
      />)}
      <label className="param-row inline-check" title={t('Fängt Pegelspitzen ab, damit nichts übersteuert.')}>
        <span>{t('Limiter')}</span>
        <input type="checkbox" role="switch" checked={doc.master.limiter} disabled={!editable}
          onChange={event => commit([{ op: 'set_master', limiter: event.target.checked }], t('Master geändert'))}/>
      </label>
    </details>
  </>;
}
