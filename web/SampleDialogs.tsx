// The sample dialogs: importing a WAV file with its root note and provenance, and the list of a project's samples
// with their settings. Samples belong to the project; patches play them through oscillators with wave "sample".
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { makePatch } from '../src/patch';
import type { Project, SampleInfo } from '../src/types';
import { api, readFileBase64 } from './api';
import { localeOf, useLanguage, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { auditionDocument } from './playback-helpers';
import { player } from './player';
import { fileStem, parseRoot, rootText, sampleChanges, sampleDraft, sampleSeconds, type SampleDraft } from './sample-helpers';
import { formatDuration } from './view-helpers';
import './samples.css';

/** The server takes 96 MB per request; base64 makes a file a third larger. */
const MAX_FILE_BYTES = 70 * 1024 * 1024;

interface SampleImportDialogProps {
  projectId: string;
  onImported(sample: SampleInfo): void;
  onClose(): void;
}

/** Reads a WAV file and stores it as a sample of the project; source and license are required. */
export function SampleImportDialog({ projectId, onImported, onClose }: SampleImportDialogProps) {
  const t = useT();
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [root, setRoot] = useState('C4');
  const [source, setSource] = useState('');
  const [license, setLicense] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const rootValue = parseRoot(root);
  const ready = !!file && !!name.trim() && rootValue !== null && !!source.trim() && !!license.trim();
  const choose = (next: File | undefined) => {
    setFile(next ?? null);
    setError(next && next.size > MAX_FILE_BYTES ? t('Die Datei ist größer als {size} MB.', { size: 70 }) : '');
    if (next && !name.trim()) setName(fileStem(next.name).slice(0, 160));
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy || !file || rootValue === null) return;
    if (file.size > MAX_FILE_BYTES) { setError(t('Die Datei ist größer als {size} MB.', { size: 70 })); return; }
    setBusy(true);
    setError('');
    try {
      const data = await readFileBase64(file);
      onImported(await api<SampleInfo>(`/projects/${projectId}/samples`, { name: name.trim(), root: rootValue, source: source.trim(), license: license.trim(), data }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return <>
    <div className="modal-heading">
      <span className="document-icon"><Icon name="wave" size={22}/></span>
      <IconButton icon="close" label={t('Dialog schließen')} disabled={busy} onClick={onClose}/>
    </div>
    <h2 id="sample-import-title">{t('Sample importieren')}</h2>
    <p>{t('Eine WAV-Datei für Oszillatoren mit der Wellenform „Sample“. Herkunft und Lizenz bleiben beim Sample, damit später klar ist, ob es ins Spiel darf.')}</p>
    <form onSubmit={event => void submit(event)}>
      <label>
        {t('WAV-Datei')}
        <input type="file" accept="audio/wav,audio/x-wav,audio/wave,.wav" required disabled={busy} onChange={event => choose(event.target.files?.[0])}/>
      </label>
      <label>
        {t('Name')}
        <input value={name} maxLength={160} required disabled={busy} onChange={event => setName(event.target.value)}/>
      </label>
      <label>
        {t('Grundton')}
        <input value={root} placeholder="C4" required disabled={busy} aria-invalid={rootValue === null} onChange={event => setRoot(event.target.value)}/>
      </label>
      <p className="form-hint-muted">{t('Die Note, in der die Aufnahme klingt, als Name (C4) oder MIDI-Nummer (60). Gespielte Noten verschieben das Sample von dort aus.')}</p>
      <label>
        {t('Herkunft')}
        <input value={source} maxLength={500} required disabled={busy} placeholder={t('z. B. eigene Aufnahme oder freesound.org/s/12345')} onChange={event => setSource(event.target.value)}/>
      </label>
      <label>
        {t('Lizenz')}
        <input value={license} maxLength={200} required disabled={busy} placeholder={t('z. B. CC0, CC BY 4.0 oder eigene')} onChange={event => setLicense(event.target.value)}/>
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="button" type="button" onClick={onClose} disabled={busy}>{t('Abbrechen')}</button>
        <button className="button primary" type="submit" disabled={!ready || busy}>
          <Icon name="import" size={16}/>{busy ? t('Wird importiert …') : t('Importieren')}
        </button>
      </div>
    </form>
  </>;
}

interface SamplesDialogProps {
  project: Project;
  samples: SampleInfo[];
  onImport(): void;
  /** A sample was changed or deleted; the shell reloads the list. */
  onChanged(): void;
  onClose(): void;
}

/** The samples of a project: listen, change their settings, delete them, import more. */
export function SamplesDialog({ project, samples, onImport, onChanged, onClose }: SamplesDialogProps) {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  return <div className="samples-dialog">
    <div className="shortcuts-heading">
      <div><h2 id="samples-title">{t('Samples')}</h2><p className="export-subtitle">{project.name}</p></div>
      <IconButton type="button" icon="close" label={t('Schließen')} onClick={onClose}/>
    </div>
    {samples.length
      ? <ul className="sample-list">
        {samples.map(sample => <SampleRow
          key={sample.id} sample={sample} sampleRate={project.profile.sampleRate} open={open === sample.id}
          onToggle={() => setOpen(current => current === sample.id ? null : sample.id)} onChanged={onChanged}
        />)}
      </ul>
      : <p className="form-hint-muted">{t('Noch keine Samples. Importiere eine WAV-Datei; danach wählt sie jeder Oszillator mit der Wellenform „Sample“.')}</p>}
    <div className="modal-actions">
      <button className="button" type="button" onClick={onImport}><Icon name="import" size={16}/> {t('Sample importieren …')}</button>
      <button className="button primary" type="button" autoFocus onClick={onClose}>{t('Schließen')}</button>
    </div>
  </div>;
}

/** One sample: a summary line that opens its settings. Edits are settings only; the stored audio never changes. */
function SampleRow({ sample, sampleRate, open, onToggle, onChanged }: {
  sample: SampleInfo; sampleRate: number; open: boolean; onToggle(): void; onChanged(): void;
}) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const [draft, setDraft] = useState<SampleDraft>(() => sampleDraft(sample));
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  // A change from elsewhere (an agent, another window) replaces the form.
  const signature = JSON.stringify(sample);
  useEffect(() => { setDraft(sampleDraft(sample)); setError(''); }, [signature]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (changes: Partial<SampleDraft>) => setDraft(current => ({ ...current, ...changes }));
  const result = sampleChanges(sample, draft);
  const dirty = 'error' in result || Object.keys(result.changes).length > 0;

  const audition = () => {
    const patch = makePatch({ osc1: { wave: 'sample', sample: sample.id, level: 1 }, amp: { attack: 0, decay: 0.1, sustain: 1, release: 0.05 }, gain: 0 });
    const sound = auditionDocument(patch, sample.root, { length: Math.min(8, Math.max(0.05, sampleSeconds(sample))) });
    void player.unlock(sampleRate).then(ok => { if (ok) void player.playSound(sound, sampleRate); });
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if ('error' in result) { setError(t(result.error, result.params)); return; }
    if (!Object.keys(result.changes).length || busy) return;
    setBusy(true);
    setError('');
    try {
      await api<SampleInfo>(`/samples/${sample.id}`, result.changes, 'PATCH');
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setError('');
    try {
      await api(`/samples/${sample.id}`, undefined, 'DELETE');
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const field = (key: Exclude<keyof SampleDraft, 'loop'>, label: string, props: { wide?: boolean; unit?: string; numeric?: boolean; disabled?: boolean } = {}) =>
    <label className={`sample-field${props.wide ? ' wide' : ''}`}>
      <span>{label}{props.unit && <small> ({props.unit})</small>}</span>
      <input
        value={draft[key]} disabled={busy || props.disabled} inputMode={props.numeric ? 'decimal' : undefined}
        maxLength={key === 'source' ? 500 : key === 'license' ? 200 : 160} onChange={event => set({ [key]: event.target.value })}
      />
    </label>;

  return <li className={`sample-row${open ? ' open' : ''}`}>
    <div className="sample-head">
      <IconButton type="button" icon="play" label={t('{name} anhören', { name: sample.name })} onClick={audition}/>
      <button type="button" className="sample-title" aria-expanded={open} onClick={onToggle}>
        <strong>{sample.name}</strong>
        <small>
          {formatDuration(sampleSeconds(sample), locale)} · {rootText(sample.root)} · {sample.sampleRate / 1000} kHz{sample.loop ? ` · ${t('Schleife')}` : ''} · {sample.license}
        </small>
      </button>
      {confirming
        ? <span className="sample-confirm">
          <button type="button" className="link-button danger-link" disabled={busy} onClick={() => void remove()}>{t('Löschen')}</button>
          <button type="button" className="link-button" disabled={busy} onClick={() => setConfirming(false)}>{t('Abbrechen')}</button>
        </span>
        : <IconButton type="button" icon="trash" label={t('{name} löschen', { name: sample.name })} disabled={busy} onClick={() => setConfirming(true)}/>}
    </div>
    {confirming && <p className="sample-warning">{t('Oszillatoren, die „{name}“ spielen, bleiben danach stumm.', { name: sample.name })}</p>}
    {open && <form className="sample-form" onSubmit={event => void save(event)}>
      {field('name', t('Name'), { wide: true })}
      {field('root', t('Grundton'))}
      {field('gain', t('Pegel'), { unit: 'dB', numeric: true })}
      {field('trimStart', t('Anfang'), { unit: 's', numeric: true })}
      {field('trimEnd', t('Ende'), { unit: 's', numeric: true })}
      {field('fadeIn', t('Einblenden'), { unit: 's', numeric: true })}
      {field('fadeOut', t('Ausblenden'), { unit: 's', numeric: true })}
      <label className="sample-field wide inline-check sample-loop">
        <input type="checkbox" checked={draft.loop} disabled={busy} onChange={event => set({ loop: event.target.checked })}/>
        <span>{t('Schleife, solange die Note gehalten wird')}</span>
      </label>
      {field('loopStart', t('Schleife ab'), { unit: 's', numeric: true, disabled: !draft.loop })}
      {field('loopEnd', t('Schleife bis'), { unit: 's', numeric: true, disabled: !draft.loop })}
      {field('source', t('Herkunft'), { wide: true })}
      {field('license', t('Lizenz'), { wide: true })}
      <p className="form-hint-muted wide">
        {t('Zeiten in Sekunden; die Schleife zählt ab dem Anfang des Ausschnitts. Die Datei hat {seconds} bei {rate} kHz.', { seconds: formatDuration(sample.frames / sample.sampleRate, locale), rate: sample.sampleRate / 1000 })}
      </p>
      {error && <p className="form-error wide" role="alert">{error}</p>}
      <div className="sample-form-actions wide">
        <button type="button" className="button small" disabled={busy || !dirty} onClick={() => { setDraft(sampleDraft(sample)); setError(''); }}>{t('Zurücksetzen')}</button>
        <button type="submit" className="button small primary" disabled={busy || !dirty}>{busy ? t('Wird gespeichert …') : t('Speichern')}</button>
      </div>
    </form>}
  </li>;
}
