import { useEffect, useRef, useState } from 'react';
import { SCALE_NAMES } from '../src/theory';
import type { DrumLane, MusicDocument, Operation, Patch, PatchValue, PresetInfo, Track } from '../src/types';
import { lastUsedBar } from './arrangement-helpers';
import { useT } from './i18n';
import { Icon, IconButton } from './icons';
import { MASTER_LABELS, MASTER_SLIDERS, TRACK_SLIDERS, masterOperation, masterValue, slider, trackOperation, type MasterPath } from './mix-helpers';
import { ParamSlider, PatchEditor } from './PatchEditor';
import { player } from './player';
import { chordsOperation, chordText, cleanChordText, SCALE_LABELS } from './song-helpers';
import { AutomationLanes, InsertEffects, type Commit, type Preview } from './TrackProduction';
import { useSongPlaying } from './use-playhead';
import { formatPan } from './view-helpers';

/** The intensity layers of adaptive music. */
const INTENSITIES = [1, 2, 3, 4];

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

/** Name, intensity, insert effects, automation and the instrument or kit of the selected track. */
export function TrackProperties({ track, doc, editable, instruments, kits, samples, commit, preview, auditionLane, saveInstrument }: {
  track: Track; doc: MusicDocument; editable: boolean; instruments: PresetInfo[] | undefined; kits: PresetInfo[] | undefined;
  samples: { id: string; name: string }[];
  commit: Commit; preview: Preview; auditionLane(lane: DrumLane): void; saveInstrument(name: string, patch: Patch): Promise<boolean>;
}) {
  const t = useT();
  const disabled = !editable || track.locked;
  const patchPreview = (laneId?: string) => (params: Record<string, PatchValue> | null) =>
    preview(params ? [{ op: 'patch_params', trackId: track.id, ...(laneId ? { laneId } : {}), params }] : null);
  return <>
    <div className="param-group">
      <NameField value={track.name} disabled={disabled} onCommit={name => void commit([{ op: 'update_track', trackId: track.id, name }], t('Spur umbenannt'))}/>
      <label className="param-row inline-check" title={t('Eine gesperrte Spur kann nicht verändert werden.')}>
        <span>{t('Gesperrt')}</span>
        <input type="checkbox" role="switch" checked={track.locked} disabled={!editable}
          onChange={event => void commit([{ op: 'update_track', trackId: track.id, locked: event.target.checked }], event.target.checked ? t('Spur gesperrt') : t('Spur entsperrt'))}/>
      </label>
      {track.kind === 'synth' && <ParamSlider spec={POLYPHONY} value={track.polyphony} label={t('Stimmen')} format={String} disabled={disabled}
        onPreview={() => undefined} onCommit={values => void commit([{ op: 'update_track', trackId: track.id, polyphony: values.polyphony as number }], t('Stimmenzahl geändert'))}/>}
      {track.kind === 'drums' && <label className="param-row"><span>{t('Drum-Kit')}</span>
        <select value="" disabled={disabled} onChange={event => { if (event.target.value) void commit([{ op: 'set_instrument', trackId: track.id, kit: event.target.value }], t('Drum-Kit {name} geladen', { name: event.target.value })); }}>
          <option value="">{t('Kit laden …')}</option>
          {kits?.map(kit => <option key={kit.name} value={kit.name} title={kit.description}>{kit.name}</option>)}
        </select>
      </label>}
      <label className="param-row" title={t('Adaptive Musik: die Intensitätsstufe, ab der die Spur klingt. Ohne Stufe gehört sie zu Stufe 1.')}>
        <span>{t('Intensität')}</span>
        <select value={track.intensity ?? ''} disabled={disabled}
          onChange={event => void commit([{ op: 'update_track', trackId: track.id, intensity: event.target.value ? Number(event.target.value) : null }], t('Intensität geändert'))}>
          <option value="">–</option>
          {INTENSITIES.map(level => <option key={level} value={level}>{level}</option>)}
        </select>
      </label>
    </div>
    <InsertEffects track={track} doc={doc} disabled={disabled} commit={commit} preview={preview}/>
    <AutomationLanes track={track} bars={doc.bars} disabled={disabled} commit={commit}/>
    {track.kind === 'synth'
      ? <PatchEditor
        patch={track.patch} disabled={disabled} presets={instruments} samples={samples} onSave={name => saveInstrument(name, track.patch)}
        onPreview={patchPreview()}
        onCommit={params => void commit([{ op: 'patch_params', trackId: track.id, params }], t('Klang geändert'))}
        onPreset={name => void commit([{ op: 'set_instrument', trackId: track.id, preset: name }], t('Instrument {name} geladen', { name }))}
      />
      : track.kit.lanes.map(lane => <details key={lane.id} className="compact-details param-group drum-lane">
        <summary>
          <span>{lane.name}</span>
          <IconButton icon="play" label={t('{name} anhören', { name: lane.name })} onClick={event => { event.preventDefault(); auditionLane(lane); }}/>
        </summary>
        <PatchEditor
          patch={lane.patch} disabled={disabled} presets={instruments} samples={samples} open={['amp']} onSave={name => saveInstrument(name, lane.patch)}
          onPreview={patchPreview(lane.id)}
          onCommit={params => void commit([{ op: 'patch_params', trackId: track.id, laneId: lane.id, params }], t('Klang geändert'))}
          onPreset={name => void commit([{ op: 'set_instrument', trackId: track.id, laneId: lane.id, preset: name }], t('Instrument {name} geladen', { name }))}
        />
      </details>)}
  </>;
}

/** The chord track as text, committed on Enter or blur; an empty field removes the chord track. */
function ChordField({ doc, editable, commit }: { doc: MusicDocument; editable: boolean; commit: Commit }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  // Escape blurs the field too; the blur must then not save what Escape threw away.
  const cancelled = useRef(false);
  const text = chordText(doc);
  const save = async () => {
    if (cancelled.current) { cancelled.current = false; setDraft(null); return; }
    if (draft === null) return;
    if (cleanChordText(draft) === text) { setDraft(null); return; }
    // A rejected progression stays in the field, so it can be corrected.
    const saved = await commit([chordsOperation(draft)], cleanChordText(draft) ? t('Akkorde geändert') : t('Akkordspur entfernt'));
    if (saved !== false) setDraft(null);
  };
  return <label className="param-row chords-row"
    title={t('Ein Takt pro |; mehrere Akkorde teilen sich den Takt, _ hält, . ist kein Akkord. Stufen wie I, vi oder V7 gehen auch. Patterns mit „Folgt“ spielen mit.')}>
    <span>{t('Akkorde')}</span>
    <textarea
      id="song-chords" rows={2} spellCheck={false} disabled={!editable} value={draft ?? text} placeholder="Am | F | C G | E7"
      onChange={event => setDraft(event.target.value)} onBlur={() => void save()}
      onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.blur(); }
        if (event.key === 'Escape') { cancelled.current = true; event.currentTarget.blur(); }
      }}
    />
  </label>;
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
        {SCALE_NAMES.map(scale => <option key={scale} value={scale}>{t(SCALE_LABELS[scale] ?? scale)}</option>)}
      </select>
    </label>
    <ChordField doc={doc} editable={editable} commit={commit}/>
    <ParamSlider spec={{ ...SWING, description: t('Verzögert die Off-Beats im Swing-Raster: ein lockerer, swingender Groove.') }} value={doc.swing} label={t('Swing')}
      format={value => `${Math.round(value * 100)} %`} disabled={!editable}
      onPreview={() => undefined} onCommit={values => setSong({ swing: values.swing as number }, t('Swing geändert'))}/>
    <label className="param-row" title={t('Welche Noten der Swing verzögert: Sechzehntel für Funk, Hip-Hop und Lo-Fi, Achtel für Jazz, Blues und Shuffle.')}><span>{t('Swing-Raster')}</span>
      <select disabled={!editable} value={doc.swingUnit ?? 16} onChange={event => setSong({ swingUnit: Number(event.target.value) === 8 ? 8 : 16 }, t('Swing geändert'))}>
        <option value={16}>{t('Sechzehntel')}</option>
        <option value={8}>{t('Achtel')}</option>
      </select>
    </label>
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
export function Mixer({ doc, editable, solo, loudness, commit, preview, onSolo, onLevels }: {
  doc: MusicDocument; editable: boolean; solo: ReadonlySet<string>;
  /** The project's loudness target in LUFS. */
  loudness: number;
  commit: Commit; preview: Preview; onSolo(track: Track): void;
  /** Lets the server measure the song and set the master (normalize) or the track volumes and the master (balance). */
  onLevels(action: 'normalize' | 'balance'): void;
}) {
  const t = useT();
  const labels = { volume: t('Lautstärke'), pan: t('Panorama'), reverb: t('Hall'), delay: t('Echo') };
  const audible = doc.tracks.some(track => !track.muted && track.clips.length);
  return <>
    <details className="compact-details param-group mixer" open>
      <summary>{t('Mixer')}</summary>
      <div className="level-actions">
        <button className="button small" disabled={!editable || !audible} onClick={() => onLevels('normalize')}
          title={t('Misst den Song und stellt den Master so, dass er die Lautheit des Klangprofils ({target} LUFS) erreicht.', { target: loudness })}>
          {t('Lautheit angleichen')}
        </button>
        <button className="button small" disabled={!editable || !audible} onClick={() => onLevels('balance')}
          title={t('Stellt die Spuren nach ihren Rollen ein (Melodie, Bass und Schlagzeug vorn, Begleitung dahinter) und gleicht danach die Lautheit an.')}>
          {t('Mix ausbalancieren')}
        </button>
      </div>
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
