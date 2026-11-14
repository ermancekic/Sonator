import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Asset, AssetKind, AudioDocument } from '../src/types';
import { api, audioUrl, exportUrl, thumbnailUrl } from './api';
import { localeOf, msg, useLanguage, useT } from './i18n';
import type { Translate } from './i18n';
import { Icon, IconButton } from './icons';
import { sampleRateLabel } from './ProjectBrowser';
import { formatBytes, formatDuration, splitPath } from './view-helpers';

export type ExportFormat = 'wav' | 'ogg' | 'midi' | 'stems' | 'adaptive' | 'json';

interface FormatSpec {
  id: ExportFormat;
  icon: string;
  title: string;
  description: string;
  /** File name ending after the asset name, without the leading dot. */
  extension: string;
  /** Asset kinds the format exists for; omitted means every kind. */
  kinds?: AssetKind[];
  /** Shows the facts of the document above the audio preview. */
  summary?: boolean;
  /** Rendered audio, so sample rate, channels and the loop shape apply. */
  audio?: boolean;
  /** Many files: the server writes them into a folder on this computer instead of the browser downloading them. */
  folder?: boolean;
}

/** Every export format in the order of the list. A new format needs an entry here and its `format` value on the server. */
export const EXPORT_FORMATS: FormatSpec[] = [
  { id: 'wav', icon: 'wave', title: msg('WAV-Audio'), description: msg('Unkomprimiert, für jede Engine und jedes Schnittprogramm'), extension: 'wav', audio: true },
  { id: 'ogg', icon: 'speaker', title: msg('Ogg Vorbis'), description: msg('Komprimiert für kleine Spiel-Builds, Loops bleiben nahtlos'), extension: 'ogg', audio: true },
  { id: 'stems', icon: 'layers', title: msg('Stems'), description: msg('Eine WAV-Datei pro Spur zum Abmischen'), extension: 'wav', kinds: ['music'], audio: true },
  {
    id: 'adaptive', icon: 'loop', title: msg('Adaptive Musik'), description: msg('Loop, Abschnitte, Stinger und Intensitätsebenen mit Manifest und Godot-Skript'),
    extension: 'adaptive.json', kinds: ['music'], audio: true, folder: true,
  },
  { id: 'midi', icon: 'piano', title: msg('MIDI'), description: msg('Noten, Tempo und Tonart ohne Klänge'), extension: 'mid', kinds: ['music'], summary: true },
  { id: 'json', icon: 'folder', title: msg('Sonator-Dokument'), description: msg('JSON zum Weiterbearbeiten oder Importieren'), extension: 'sonator.json', summary: true },
];

type Loop = 'off' | 'cut' | 'wrap';
/** Choices that are remembered for the next export. */
interface Options {
  format: ExportFormat; bitDepth: 16 | 24; channels: 1 | 2; quality: number; loop: Loop; sampleRate: 0 | 44100 | 48000;
  /** Songs: also write name.meta.json; this sends the export through the server's folder export. */
  metadata: boolean;
  /** Audio format of the parts of an adaptive export. */
  audio: 'wav' | 'ogg';
  /** Folder for exports the server writes; empty for its default folder. */
  outputDir: string;
}
const DEFAULTS: Options = { format: 'wav', bitDepth: 16, channels: 2, quality: 5, loop: 'off', sampleRate: 0, metadata: false, audio: 'ogg', outputDir: '' };
const STORAGE = 'sonator.export';
const loadOptions = (): Options => {
  try { return { ...DEFAULTS, ...JSON.parse(window.localStorage.getItem(STORAGE) ?? '{}') }; } catch { return DEFAULTS; }
};

/** The download name the server gives an asset. */
export const fileBase = (name: string) => name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80) || 'asset';
/** Absolute on Windows (C:\…, \\server\…) or elsewhere (/…): the server only writes to absolute folders. */
const absolutePath = (path: string) => /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(path);

interface ExportFile { name: string; url: string; detail?: string }
interface WrittenFile { path: string; bytes: number }

function documentFacts(document: AudioDocument, revisions: number, t: Translate): [string, string][] {
  if (document.kind === 'sfx') return [[t('Ebenen'), String(document.layers.length)], [t('Revisionen'), String(revisions)]];
  return [
    [t('Spuren'), String(document.tracks.length)],
    [t('Patterns'), String(document.tracks.reduce((sum, track) => sum + track.patterns.length, 0))],
    [t('Takte'), String(document.bars)],
    [t('Tempo'), `${document.bpm} BPM`],
    [t('Tonart'), `${document.key.tonic} ${document.key.scale}`],
    [t('Revisionen'), String(revisions)],
  ];
}

interface ExportDialogProps {
  asset: Asset;
  /** Head document of the asset. */
  document: AudioDocument;
  /** Number of revisions, shown with the document format. */
  revisions: number;
  sampleRate: number;
  initialFormat?: ExportFormat;
  onClose: () => void;
}

/**
 * Export window: choose a format and its options, listen to the asset, then download the files. Exports with many
 * files (adaptive music, audio with metadata) are written by the server into a folder; the window then lists them.
 */
export function ExportDialog({ asset, document, revisions, sampleRate, initialFormat, onClose }: ExportDialogProps) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const base = fileBase(asset.name);
  const available = (format: FormatSpec) => !format.kinds || format.kinds.includes(asset.kind);
  const [options, setOptions] = useState<Options>(() => {
    const stored = loadOptions();
    const wanted = EXPORT_FORMATS.find(item => item.id === (initialFormat ?? stored.format));
    return { ...stored, format: wanted && available(wanted) ? wanted.id : EXPORT_FORMATS.find(available)!.id };
  });
  const [downloading, setDownloading] = useState(false);
  const [written, setWritten] = useState<WrittenFile[] | null>(null);
  const [error, setError] = useState('');
  const [defaultDir, setDefaultDir] = useState('');
  // A change of the options asks for a new export.
  const set = (changes: Partial<Options>) => { setOptions(current => ({ ...current, ...changes })); setWritten(null); setError(''); };
  useEffect(() => {
    try { window.localStorage.setItem(STORAGE, JSON.stringify(options)); } catch { /* Defaults next time. */ }
  }, [options]);
  const format = EXPORT_FORMATS.find(item => item.id === options.format)!;
  const music = document.kind === 'music' ? document : null;
  const adaptive = format.id === 'adaptive';
  const metadataAvailable = !!music && (format.id === 'wav' || format.id === 'ogg' || format.id === 'stems');
  const toFolder = !!format.folder || (metadataAvailable && options.metadata);
  const audioKind = adaptive ? options.audio : format.id === 'ogg' ? 'ogg' : 'wav';
  const loopable = !!music && !!format.audio && !adaptive;
  const loop: Loop = loopable ? options.loop : 'off';
  const rate = options.sampleRate || sampleRate;
  const loopBars = music ? music.loop ?? { from: 1, to: music.bars } : null;
  const seconds = music && (loop !== 'off' || adaptive) && loopBars
    ? (loopBars.to - loopBars.from + 1) * 60 / music.bpm * 4 * music.timeSignature[0] / music.timeSignature[1]
    : asset.info.durationSec;
  const duration = formatDuration(seconds, locale);
  const outputDir = options.outputDir.trim();

  // Where the server writes when no folder is given: its data folder's exports.
  useEffect(() => {
    if (!toFolder || defaultDir) return;
    let cancelled = false;
    api<{ dataDir?: string }>('/health').then(health => {
      if (cancelled || !health.dataDir) return;
      setDefaultDir(`${health.dataDir}${health.dataDir.includes('\\') ? '\\' : '/'}exports`);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [toFolder, defaultDir]);

  const params = useMemo(() => ({
    format: format.id,
    ...(format.audio ? { channels: options.channels, ...(options.sampleRate ? { sampleRate: options.sampleRate } : {}) } : {}),
    ...(format.audio && audioKind === 'wav' ? { bitDepth: options.bitDepth } : {}),
    ...(format.audio && audioKind === 'ogg' ? { quality: options.quality } : {}),
    ...(loop !== 'off' ? { loop } : {}),
  }), [format, options.channels, options.sampleRate, options.bitDepth, options.quality, audioKind, loop]);

  // Every format names its files; the list below the preview links to exactly these.
  const files = useMemo((): ExportFile[] => {
    const detail = format.audio ? `${duration} · ${sampleRateLabel(rate)} · ${options.channels === 1 ? t('Mono') : t('Stereo')}` : t('Dokument dieses Assets');
    if (format.id === 'stems' && music) {
      return music.tracks.filter(track => !track.muted && track.clips.length).map(track => ({
        name: `${base}.${fileBase(track.id).slice(0, 40)}.wav`, url: exportUrl(asset.id, { ...params, track: track.id }), detail: `${track.name} · ${detail}`,
      }));
    }
    return [{ name: `${base}.${format.extension}`, url: exportUrl(asset.id, params), detail }];
  }, [asset.id, base, format, params, options.channels, music, duration, rate, t]);

  const download = async () => {
    setDownloading(true);
    // Browsers accept consecutive downloads from one click; a short pause keeps them in order.
    for (const file of files) {
      const link = window.document.createElement('a');
      link.href = file.url;
      link.download = file.name;
      window.document.body.append(link);
      link.click();
      link.remove();
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    setDownloading(false);
    onClose();
  };
  const writeFiles = async () => {
    if (outputDir && !absolutePath(outputDir)) { setError(t('Gib den Ordner als vollständigen Pfad an, z. B. C:\\Spiel\\audio oder /home/ich/spiel/audio.')); return; }
    setDownloading(true);
    setError('');
    try {
      const body = { ...params, ...(metadataAvailable && options.metadata ? { metadata: true } : {}), ...(adaptive ? { audio: options.audio } : {}), ...(outputDir ? { outputDir } : {}) };
      setWritten((await api<{ files: WrittenFile[] }>(`/assets/${asset.id}/export-files`, body)).files);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDownloading(false);
    }
  };
  const submit = () => {
    if (downloading) return;
    if (!toFolder) { if (files.length) void download(); return; }
    if (written) onClose(); else void writeFiles();
  };
  // The server writes every file of one export into one folder: name it once, then list the file names.
  const folders = new Set(written?.map(file => splitPath(file.path).folder));
  const folder = folders.size === 1 ? [...folders][0] : '';
  const action = downloading ? t('Wird exportiert …')
    : toFolder ? (written ? t('Fertig') : t('In Ordner exportieren'))
      : files.length > 1 ? t('{count} Dateien exportieren', { count: files.length }) : t('Exportieren');

  return <form className="export-dialog" onSubmit={event => { event.preventDefault(); submit(); }}>
    <div className="shortcuts-heading">
      <div><h2 id="export-title">{t('Exportieren')}</h2><p className="export-subtitle">{asset.name}</p></div>
      <IconButton type="button" icon="close" label={t('Export schließen')} onClick={onClose}/>
    </div>
    <div className="export-layout">
      <nav className="export-formats" aria-label={t('Format')}>
        {EXPORT_FORMATS.map(item => {
          const enabled = available(item);
          const reason = asset.kind === 'sfx' ? t('Nur für Musik') : t('Nur für Soundeffekte');
          return <button
            type="button"
            key={item.id}
            className={`export-format${format.id === item.id ? ' selected' : ''}`}
            aria-pressed={format.id === item.id}
            disabled={!enabled}
            title={enabled ? undefined : reason}
            onClick={() => set({ format: item.id })}
          >
            <Icon name={item.icon} size={18}/>
            <span><strong>{t(item.title)}</strong><small>{enabled ? t(item.description) : reason}</small></span>
          </button>;
        })}
      </nav>
      <div className="export-main">
        <div className="export-options">
          <Field label={adaptive ? t('Loop-Länge') : t('Dauer')}><span className="export-value">{duration}</span></Field>
          {adaptive && <Field label={t('Audio')}>
            <Segments value={options.audio} onChange={value => set({ audio: value })} options={[['ogg', 'Ogg Vorbis'], ['wav', 'WAV']]}/>
            <span className="export-hint">{t('Jeder Teil ist eine eigene Datei; Abschnitte und Ebenen wiederholen sich nahtlos, Stinger und Übergänge klingen aus.')}</span>
          </Field>}
          {format.audio && <Field label={t('Abtastrate')}>
            <Segments value={options.sampleRate} onChange={value => set({ sampleRate: value })} options={[
              [0, t('Projekt ({rate})', { rate: sampleRateLabel(sampleRate) })], [44100, '44.1 kHz'], [48000, '48 kHz'],
            ]}/>
          </Field>}
          {format.audio && <Field label={t('Kanäle')}>
            <Segments value={options.channels} onChange={value => set({ channels: value })} options={[[2, t('Stereo')], [1, t('Mono')]]}/>
          </Field>}
          {format.audio && audioKind === 'wav' && <Field label={t('Bittiefe')}>
            <Segments value={options.bitDepth} onChange={value => set({ bitDepth: value })} options={[[16, '16 bit'], [24, '24 bit']]}/>
          </Field>}
          {format.audio && audioKind === 'ogg' && <Field label={t('Qualität')}>
            <input type="range" min={0} max={10} step={1} value={options.quality} onChange={event => set({ quality: Number(event.target.value) })} aria-valuetext={String(options.quality)}/>
            <span className="export-value">{options.quality}</span>
            <span className="export-hint">{t('5 klingt für Spielaudio transparent; höher wird größer.')}</span>
            {music && <span className="export-hint">{t('Ogg-Dateien tragen die Loop-Punkte als LOOPSTART und LOOPLENGTH, die viele Engines beim Import lesen.')}</span>}
          </Field>}
          {loopable && <Field label={t('Loop')}>
            <Segments value={options.loop} onChange={value => set({ loop: value })} options={[['off', t('Ganzer Song')], ['wrap', t('Nahtloser Loop')], ['cut', t('Loop-Bereich')]]}/>
            <span className="export-hint">{options.loop === 'wrap'
              ? t('Der Nachhall am Ende wird an den Anfang gelegt: die Datei wiederholt sich lückenlos in jeder Engine.')
              : options.loop === 'cut' ? t('Genau der Loop-Bereich, ohne Nachhall.')
                : t('Der ganze Song mit Ausklang; ein Loop-Bereich wird als Loop-Punkt in die Datei geschrieben.')}</span>
          </Field>}
          {metadataAvailable && <Field label={t('Metadaten')}>
            <label className="export-check">
              <input type="checkbox" checked={options.metadata} onChange={event => set({ metadata: event.target.checked })}/>
              {t('Metadaten (.meta.json)')}
            </label>
            <span className="export-hint">{t('Tempo, Taktschläge, Loop-Punkte, Abschnitte und Import-Hinweise für Godot, GameMaker und RPG Maker.')}</span>
          </Field>}
          {toFolder && <Field label={t('Ordner')}>
            <input
              type="text" className="export-folder" value={options.outputDir} spellCheck={false}
              placeholder={defaultDir || t('Exportordner von Sonator')} aria-label={t('Ordner')}
              onChange={event => set({ outputDir: event.target.value })}
            />
            <span className="export-hint">{t('Mehrere Dateien: Sonator schreibt sie in diesen Ordner auf diesem Rechner. Leer lassen für den Exportordner.')}</span>
          </Field>}
        </div>
        <div className="export-preview">
          <div className="export-preview-bar"><span>{t('Vorschau')}</span></div>
          {format.summary && <dl className="export-summary">
            {documentFacts(document, revisions, t).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>}
          <div className="export-audio-box">
            <img src={thumbnailUrl(asset.id, asset.headRevisionId)} alt={t('Wellenform von {name}', { name: asset.name })}/>
            <audio controls preload="metadata" src={audioUrl(asset.id, asset.headRevisionId)} aria-label={t('Exportvorschau')}/>
          </div>
        </div>
      </div>
    </div>
    <div className="export-footer">
      {error && <p className="form-error export-error" role="alert">{error}</p>}
      {toFolder
        ? <ul className="export-files written" aria-label={t('Dateien')}>
          {folder && <li className="export-folder-line">
            <Icon name="folder" size={13}/><code title={folder}>{folder}</code>
            <IconButton type="button" icon="copy" label={t('Ordnerpfad kopieren')} onClick={() => void navigator.clipboard?.writeText(folder).catch(() => undefined)}/>
          </li>}
          {written?.map(file => <li key={file.path}>
            <Icon name="check" size={13}/><code title={file.path}>{folder ? splitPath(file.path).name : file.path}</code><span>{formatBytes(file.bytes, locale)}</span>
          </li>)}
          {written && !written.length && <li className="export-empty">{t('Es wurden keine Dateien geschrieben.')}</li>}
          {!written && <li className="export-empty">{downloading ? t('Sonator rendert und schreibt die Dateien …') : t('Nach dem Export stehen hier die geschriebenen Dateien.')}</li>}
        </ul>
        : <ul className="export-files" aria-label={t('Dateien')}>
          {files.map(file => <li key={file.name}>
            <Icon name="download" size={13}/><a href={file.url} download={file.name}>{file.name}</a>{file.detail && <span>{file.detail}</span>}
          </li>)}
          {!files.length && <li className="export-empty">{t('Keine hörbare Spur mit Clips.')}</li>}
        </ul>}
      <div className="modal-actions">
        <button className="button" type="button" onClick={onClose}>{written ? t('Schließen') : t('Abbrechen')}</button>
        <button className="button primary" type="submit" autoFocus disabled={downloading || (!toFolder && !files.length)}>
          <Icon name={written ? 'check' : 'download'} size={16}/>
          {action}
        </button>
      </div>
    </div>
  </form>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="export-field"><span className="export-label">{label}</span><div className="export-control">{children}</div></div>;
}

function Segments<V extends string | number>({ value, options, onChange }: { value: V; options: [V, string][]; onChange(value: V): void }) {
  return <div className="segmented" role="radiogroup">
    {options.map(([option, label]) => <button
      type="button" key={String(option)} role="radio" aria-checked={option === value} className={option === value ? 'selected' : ''}
      onClick={() => onChange(option)}
    >{label}</button>)}
  </div>;
}
