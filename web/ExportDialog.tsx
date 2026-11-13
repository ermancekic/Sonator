import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Asset, AssetKind, AudioDocument } from '../src/types';
import { audioUrl, exportUrl, thumbnailUrl } from './api';
import { localeOf, msg, useLanguage, useT } from './i18n';
import type { Translate } from './i18n';
import { Icon, IconButton } from './icons';
import { sampleRateLabel } from './ProjectBrowser';
import { formatDuration } from './view-helpers';

export type ExportFormat = 'wav' | 'json';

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
}

/** Every export format in the order of the list. A new format needs an entry here and its `format` value on the server. */
export const EXPORT_FORMATS: FormatSpec[] = [
  {
    id: 'wav',
    icon: 'wave',
    title: msg('WAV-Audio'),
    description: msg('Unkomprimiert, für jede Engine und jedes Schnittprogramm'),
    extension: 'wav',
  },
  {
    id: 'json',
    icon: 'folder',
    title: msg('Sonator-Dokument'),
    description: msg('JSON zum Weiterbearbeiten oder Importieren'),
    extension: 'sonator.json',
    summary: true,
  },
];

/** Choices that are remembered for the next export. */
interface Options { format: ExportFormat }
const DEFAULTS: Options = { format: 'wav' };
const STORAGE = 'sonator.export';
const loadOptions = (): Options => {
  try { return { ...DEFAULTS, ...JSON.parse(window.localStorage.getItem(STORAGE) ?? '{}') }; } catch { return DEFAULTS; }
};

/** The download name the server gives an asset. */
export const fileBase = (name: string) => name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80) || 'asset';

interface ExportFile { name: string; url: string; detail?: string }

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

/** Export window: choose a format, listen to the result, then download its files. */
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
  const set = (changes: Partial<Options>) => setOptions(current => ({ ...current, ...changes }));
  useEffect(() => {
    try { window.localStorage.setItem(STORAGE, JSON.stringify(options)); } catch { /* Defaults next time. */ }
  }, [options]);
  const format = EXPORT_FORMATS.find(item => item.id === options.format)!;
  const duration = formatDuration(asset.info.durationSec, locale);

  // Every format names its files; the list below the preview links to exactly these.
  const files = useMemo((): ExportFile[] => {
    const url = exportUrl(asset.id, { format: format.id });
    const detail = format.id === 'wav' ? `${duration} · ${sampleRateLabel(sampleRate)}` : t('Dokument dieses Assets');
    return [{ name: `${base}.${format.extension}`, url, detail }];
  }, [asset.id, base, format, duration, sampleRate, t]);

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

  return <form className="export-dialog" onSubmit={event => { event.preventDefault(); if (!downloading && files.length) void download(); }}>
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
          <Field label={t('Dauer')}><span className="export-value">{duration}</span></Field>
          {format.id === 'wav' && <Field label={t('Abtastrate')}>
            <span className="export-value">{sampleRateLabel(sampleRate)}</span>
            <span className="export-hint">{t('Aus dem Klangprofil des Projekts')}</span>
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
      <ul className="export-files" aria-label={t('Dateien')}>
        {files.map(file => <li key={file.name}>
          <Icon name="download" size={13}/><a href={file.url} download={file.name}>{file.name}</a>{file.detail && <span>{file.detail}</span>}
        </li>)}
      </ul>
      <div className="modal-actions">
        <button className="button" type="button" onClick={onClose}>{t('Abbrechen')}</button>
        <button className="button primary" type="submit" autoFocus disabled={downloading || !files.length}>
          <Icon name="download" size={16}/>
          {downloading ? t('Wird exportiert …')
            : files.length > 1 ? t('{count} Dateien exportieren', { count: files.length }) : t('Exportieren')}
        </button>
      </div>
    </div>
  </form>;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="export-field"><span className="export-label">{label}</span><div className="export-control">{children}</div></div>;
}
