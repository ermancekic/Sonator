import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Asset, AssetKind, AudioDocument } from '../src/types';
import { audioUrl, exportUrl, thumbnailUrl } from './api';
import { localeOf, msg, useLanguage, useT } from './i18n';
import type { Translate } from './i18n';
import { Icon, IconButton } from './icons';
import { sampleRateLabel } from './ProjectBrowser';
import { formatDuration } from './view-helpers';

export type ExportFormat = 'wav' | 'ogg' | 'midi' | 'stems' | 'json';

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
}

/** Every export format in the order of the list. A new format needs an entry here and its `format` value on the server. */
export const EXPORT_FORMATS: FormatSpec[] = [
  { id: 'wav', icon: 'wave', title: msg('WAV-Audio'), description: msg('Unkomprimiert, für jede Engine und jedes Schnittprogramm'), extension: 'wav', audio: true },
  { id: 'ogg', icon: 'speaker', title: msg('Ogg Vorbis'), description: msg('Komprimiert für kleine Spiel-Builds, Loops bleiben nahtlos'), extension: 'ogg', audio: true },
  { id: 'stems', icon: 'layers', title: msg('Stems'), description: msg('Eine WAV-Datei pro Spur zum Abmischen'), extension: 'wav', kinds: ['music'], audio: true },
  { id: 'midi', icon: 'piano', title: msg('MIDI'), description: msg('Noten, Tempo und Tonart ohne Klänge'), extension: 'mid', kinds: ['music'], summary: true },
  { id: 'json', icon: 'folder', title: msg('Sonator-Dokument'), description: msg('JSON zum Weiterbearbeiten oder Importieren'), extension: 'sonator.json', summary: true },
];

type Loop = 'off' | 'cut' | 'wrap';
/** Choices that are remembered for the next export. */
interface Options { format: ExportFormat; bitDepth: 16 | 24; channels: 1 | 2; quality: number; loop: Loop; sampleRate: 0 | 44100 | 48000 }
const DEFAULTS: Options = { format: 'wav', bitDepth: 16, channels: 2, quality: 5, loop: 'off', sampleRate: 0 };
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

/** Export window: choose a format and its options, listen to the asset, then download the files. */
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
  const music = document.kind === 'music' ? document : null;
  const loopable = !!music && !!format.audio;
  const loop: Loop = loopable ? options.loop : 'off';
  const rate = options.sampleRate || sampleRate;
  const loopBars = music ? music.loop ?? { from: 1, to: music.bars } : null;
  const seconds = music && loop !== 'off' && loopBars
    ? (loopBars.to - loopBars.from + 1) * 60 / music.bpm * 4 * music.timeSignature[0] / music.timeSignature[1]
    : asset.info.durationSec;
  const duration = formatDuration(seconds, locale);

  // Every format names its files; the list below the preview links to exactly these.
  const files = useMemo((): ExportFile[] => {
    const params = {
      format: format.id,
      ...(format.audio ? { channels: options.channels, ...(options.sampleRate ? { sampleRate: options.sampleRate } : {}) } : {}),
      ...(format.id === 'wav' || format.id === 'stems' ? { bitDepth: options.bitDepth } : {}),
      ...(format.id === 'ogg' ? { quality: options.quality } : {}),
      ...(loop !== 'off' ? { loop } : {}),
    };
    const detail = format.audio ? `${duration} · ${sampleRateLabel(rate)} · ${options.channels === 1 ? t('Mono') : t('Stereo')}` : t('Dokument dieses Assets');
    if (format.id === 'stems' && music) {
      return music.tracks.filter(track => !track.muted && track.clips.length).map(track => ({
        name: `${base}.${fileBase(track.id).slice(0, 40)}.wav`, url: exportUrl(asset.id, { ...params, track: track.id }), detail: `${track.name} · ${detail}`,
      }));
    }
    return [{ name: `${base}.${format.extension}`, url: exportUrl(asset.id, params), detail }];
  }, [asset.id, base, format, options, loop, music, duration, rate, t]);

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
          {format.audio && <Field label={t('Abtastrate')}>
            <Segments value={options.sampleRate} onChange={value => set({ sampleRate: value })} options={[
              [0, t('Projekt ({rate})', { rate: sampleRateLabel(sampleRate) })], [44100, '44.1 kHz'], [48000, '48 kHz'],
            ]}/>
          </Field>}
          {format.audio && <Field label={t('Kanäle')}>
            <Segments value={options.channels} onChange={value => set({ channels: value })} options={[[2, t('Stereo')], [1, t('Mono')]]}/>
          </Field>}
          {(format.id === 'wav' || format.id === 'stems') && <Field label={t('Bittiefe')}>
            <Segments value={options.bitDepth} onChange={value => set({ bitDepth: value })} options={[[16, '16 bit'], [24, '24 bit']]}/>
          </Field>}
          {format.id === 'ogg' && <Field label={t('Qualität')}>
            <input type="range" min={0} max={10} step={1} value={options.quality} onChange={event => set({ quality: Number(event.target.value) })} aria-valuetext={String(options.quality)}/>
            <span className="export-value">{options.quality}</span>
            <span className="export-hint">{t('5 klingt für Spielaudio transparent; höher wird größer.')}</span>
          </Field>}
          {loopable && <Field label={t('Loop')}>
            <Segments value={options.loop} onChange={value => set({ loop: value })} options={[['off', t('Ganzer Song')], ['wrap', t('Nahtloser Loop')], ['cut', t('Loop-Bereich')]]}/>
            <span className="export-hint">{options.loop === 'wrap'
              ? t('Der Nachhall am Ende wird an den Anfang gelegt: die Datei wiederholt sich lückenlos in jeder Engine.')
              : options.loop === 'cut' ? t('Genau der Loop-Bereich, ohne Nachhall.')
                : t('Der ganze Song mit Ausklang; ein Loop-Bereich wird als Loop-Punkt in die WAV geschrieben.')}</span>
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
        {!files.length && <li className="export-empty">{t('Keine hörbare Spur mit Clips.')}</li>}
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

function Segments<V extends string | number>({ value, options, onChange }: { value: V; options: [V, string][]; onChange(value: V): void }) {
  return <div className="segmented" role="radiogroup">
    {options.map(([option, label]) => <button
      type="button" key={String(option)} role="radio" aria-checked={option === value} className={option === value ? 'selected' : ''}
      onClick={() => onChange(option)}
    >{label}</button>)}
  </div>;
}
