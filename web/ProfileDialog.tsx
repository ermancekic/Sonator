import { useState } from 'react';
import { SCALE_NAMES } from '../src/theory';
import type { PresetCatalog, ProfilePreset, Project, SoundProfile, Wave } from '../src/types';
import { useT } from './i18n';
import { SCALE_LABELS } from './song-helpers';
import { Icon, IconButton } from './icons';
import { OPTION_LABELS } from './patch-helpers';
import './profile.css';

const WAVES: Wave[] = ['sine', 'triangle', 'saw', 'square', 'noise', 'pink', 'lfsr'];
const TONICS = ['C', 'C#', 'Db', 'D', 'D#', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'G#', 'Ab', 'A', 'A#', 'Bb', 'B'];
const METERS = ['4/4', '3/4', '2/4', '5/4', '6/8', '7/8', '12/8'];
const PRESETS: ProfilePreset[] = ['chiptune-8bit', 'chiptune-16bit', 'synthwave', 'lofi', 'techno', 'custom'];

interface ProfileDialogProps {
  project: Project;
  presets: PresetCatalog | null;
  busy: boolean;
  /** Saves name and profile; resolves to an error message, or null on success. */
  onSave(changes: { name: string; profile: SoundProfile }): Promise<string | null>;
  onClose(): void;
}

/** Edits what a project asks of its assets: sample rate, levels, song defaults, allowed sounds and the instrument bank. */
export function ProfileDialog({ project, presets, busy, onSave, onClose }: ProfileDialogProps) {
  const t = useT();
  const [name, setName] = useState(project.name);
  const [profile, setProfile] = useState<SoundProfile>(() => structuredClone(project.profile));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const update = (changes: Partial<SoundProfile>) => setProfile(current => ({ ...current, ...changes }));
  const loadPreset = (preset: ProfilePreset) => {
    const source = presets?.profiles[preset];
    // A preset brings its rules and defaults; the project's own instruments and direction stay unless it has one.
    if (source) setProfile(current => ({ ...structuredClone(source), bank: current.bank, direction: source.direction || current.direction }));
  };
  const allowed = profile.constraints.allowedWaves;
  const toggleWave = (wave: Wave, on: boolean) => {
    const next = new Set(allowed ?? WAVES);
    if (on) next.add(wave); else next.delete(wave);
    const list = WAVES.filter(item => next.has(item));
    update({ constraints: { ...profile.constraints, allowedWaves: list.length === WAVES.length ? undefined : list } });
  };
  const number = (text: string, min: number, max: number, fallback: number) => {
    const value = Number(text);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  };
  const save = async () => {
    if (!name.trim()) { setError(t('Bitte gib einen Namen ein.')); return; }
    if (allowed && !allowed.length) { setError(t('Erlaube mindestens eine Wellenform.')); return; }
    setSaving(true);
    const problem = await onSave({ name: name.trim(), profile });
    setSaving(false);
    if (problem) setError(problem); else onClose();
  };

  return <form className="profile-dialog" onSubmit={event => { event.preventDefault(); if (!saving && !busy) void save(); }}>
    <div className="shortcuts-heading">
      <div><h2 id="profile-title">{t('Klangprofil')}</h2><p className="export-subtitle">{t('Vorgaben des Projekts für alle Assets.')}</p></div>
      <IconButton type="button" icon="close" label={t('Schließen')} onClick={onClose}/>
    </div>
    <div className="profile-grid">
      <label className="profile-row"><span>{t('Projektname')}</span>
        <input value={name} maxLength={160} onChange={event => setName(event.target.value)}/>
      </label>
      <label className="profile-row"><span>{t('Vorlage')}</span>
        <select value={profile.preset} onChange={event => loadPreset(event.target.value as ProfilePreset)}>
          {PRESETS.map(preset => <option key={preset} value={preset}>{preset}</option>)}
        </select>
      </label>
      <fieldset>
        <legend>{t('Ausgabe')}</legend>
        <label className="profile-row"><span>{t('Abtastrate')}</span>
          <select value={profile.sampleRate} onChange={event => update({ sampleRate: Number(event.target.value) as 44100 | 48000 })}>
            <option value={44100}>44.1 kHz</option><option value={48000}>48 kHz</option>
          </select>
        </label>
        <label className="profile-row"><span>{t('Musik-Lautheit (LUFS)')}</span>
          <input type="number" min={-40} max={-6} step={0.5} value={profile.loudness.musicLufs}
            onChange={event => update({ loudness: { ...profile.loudness, musicLufs: number(event.target.value, -40, -6, profile.loudness.musicLufs) } })}/>
        </label>
        <label className="profile-row"><span>{t('SFX-Spitzenpegel (dB)')}</span>
          <input type="number" min={-30} max={0} step={0.5} value={profile.loudness.sfxPeakDb}
            onChange={event => update({ loudness: { ...profile.loudness, sfxPeakDb: number(event.target.value, -30, 0, profile.loudness.sfxPeakDb) } })}/>
        </label>
      </fieldset>
      <fieldset>
        <legend>{t('Neue Songs')}</legend>
        <label className="profile-row"><span>{t('Tempo (BPM)')}</span>
          <input type="number" min={20} max={300} value={profile.defaults.bpm}
            onChange={event => update({ defaults: { ...profile.defaults, bpm: number(event.target.value, 20, 300, profile.defaults.bpm) } })}/>
        </label>
        <label className="profile-row"><span>{t('Tonart')}</span>
          <span className="form-pair">
            <select value={profile.defaults.key.tonic} onChange={event => update({ defaults: { ...profile.defaults, key: { ...profile.defaults.key, tonic: event.target.value } } })}>
              {TONICS.map(tonic => <option key={tonic}>{tonic}</option>)}
            </select>
            <select value={profile.defaults.key.scale} onChange={event => update({ defaults: { ...profile.defaults, key: { ...profile.defaults.key, scale: event.target.value } } })}>
              {SCALE_NAMES.map(scale => <option key={scale} value={scale}>{t(SCALE_LABELS[scale] ?? scale)}</option>)}
            </select>
          </span>
        </label>
        <label className="profile-row"><span>{t('Taktart')}</span>
          <select value={profile.defaults.timeSignature.join('/')}
            onChange={event => update({ defaults: { ...profile.defaults, timeSignature: event.target.value.split('/').map(Number) as [number, number] } })}>
            {(METERS.includes(profile.defaults.timeSignature.join('/')) ? METERS : [profile.defaults.timeSignature.join('/'), ...METERS]).map(meter => <option key={meter}>{meter}</option>)}
          </select>
        </label>
      </fieldset>
      <fieldset className="profile-wide">
        <legend>{t('Regeln')}</legend>
        <div className="profile-row"><span>{t('Wellenformen')}</span>
          <span className="wave-checks">
            {WAVES.map(wave => <label key={wave} className="inline-check">
              <input type="checkbox" checked={!allowed || allowed.includes(wave)} onChange={event => toggleWave(wave, event.target.checked)}/>
              {t(OPTION_LABELS[wave])}
            </label>)}
          </span>
        </div>
        <label className="profile-row"><span>{t('Höchstens Spuren')}</span>
          <input type="number" min={1} max={16} placeholder={t('beliebig')} value={profile.constraints.maxTracks ?? ''}
            onChange={event => update({ constraints: { ...profile.constraints, maxTracks: event.target.value ? number(event.target.value, 1, 16, 4) : undefined } })}/>
        </label>
        <label className="profile-row inline-check" title={t('Verbindliche Regeln lehnen Änderungen ab, die sie verletzen; sonst gibt es nur Hinweise.')}>
          <span>{t('Verbindlich')}</span>
          <input type="checkbox" role="switch" checked={profile.constraints.locked} onChange={event => update({ constraints: { ...profile.constraints, locked: event.target.checked } })}/>
        </label>
      </fieldset>
      <label className="profile-row profile-wide"><span>{t('Klangrichtung')}</span>
        <textarea rows={3} maxLength={2000} placeholder={t('Stimmung, Vorbilder, was das Spiel braucht – Agenten lesen das vor jeder Aufgabe.')}
          value={profile.direction} onChange={event => update({ direction: event.target.value })}/>
      </label>
      <fieldset className="profile-wide">
        <legend>{t('Instrumentenbank')}</legend>
        {profile.bank.length
          ? <ul className="bank-list">
            {profile.bank.map(entry => <li key={entry.name}>
              <Icon name="sliders" size={13}/><span>{entry.name}</span>
              <IconButton type="button" icon="trash" label={t('{name} entfernen', { name: entry.name })}
                onClick={() => update({ bank: profile.bank.filter(item => item.name !== entry.name) })}/>
            </li>)}
          </ul>
          : <p className="form-hint">{t('Noch keine eigenen Instrumente. Speichere einen Klang im Instrument-Editor mit „Im Projekt speichern“.')}</p>}
      </fieldset>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="modal-actions">
      <button className="button" type="button" onClick={onClose}>{t('Abbrechen')}</button>
      <button className="button primary" type="submit" disabled={saving || busy}>{saving ? t('Wird gespeichert …') : t('Speichern')}</button>
    </div>
  </form>;
}
