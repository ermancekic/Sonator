// What the shell renders of an open asset and hands to its editor as slots (see editor-types.ts), and the editor
// column while no asset is open.
import { Fragment } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { AssetDetail, AssetKind, Project, Revision, RevisionSummary, ValidationReport } from '../src/types';
import { projectExportUrl } from './api';
import { assetFacts, KIND_ICONS, KIND_LABELS, KindBadge } from './asset-info';
import { localeOf, serverMessage, useLanguage, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { sampleRateLabel } from './ProjectBrowser';
import { formatDuration } from './view-helpers';

/** Revision labels come from this editor in either language, from the server in English, or from agents as written. */
function useHistoryLabel() {
  const t = useT();
  return (label: string) => serverMessage(t(label));
}

interface EditorHeadingProps {
  detail: AssetDetail;
  project: Project;
  /** False while a request runs or an asset loads. */
  ready: boolean;
  onDelete(): void;
  onVariant(): void;
  onExport(): void;
}

export function EditorHeading({ detail, project, ready, onDelete, onVariant, onExport }: EditorHeadingProps) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const { asset } = detail;
  return <div className="editor-heading">
    <div className="asset-heading">
      <span className="document-icon"><Icon name={KIND_ICONS[asset.kind]}/></span>
      <div>
        <h1>{asset.name}</h1>
        <span>
          <KindBadge kind={asset.kind}/>
          {assetFacts(asset, locale).map((fact, i) => <Fragment key={i}><span className="sub-dot">·</span>{fact}</Fragment>)}
          <span className="sub-dot">·</span>{project.profile.preset}
        </span>
      </div>
    </div>
    <div className="heading-actions">
      <IconButton icon="trash" label={t('Asset löschen')} disabled={!ready} onClick={onDelete}/>
      <IconButton icon="duplicate" label={t('Variante erstellen')} disabled={!ready} onClick={onVariant}/>
      <button className="button export-button" onClick={onExport} aria-haspopup="dialog" title={t('WAV, Dokument und mehr (Strg+E)')}>
        <Icon name="export" size={16}/> {t('Exportieren')}
      </button>
    </div>
  </div>;
}

interface AlertsProps {
  error: string;
  /** The past revision on screen, if any. */
  past: Revision | null;
  ready: boolean;
  onDismissError(): void;
  onLeavePast(): void;
  onRestore(revisionId: string): void;
}

export function Alerts({ error, past, ready, onDismissError, onLeavePast, onRestore }: AlertsProps) {
  const t = useT();
  const historyLabel = useHistoryLabel();
  return <>
    {error && <div className="alert error" role="alert">
      <span>{error}</span>
      <button aria-label={t('Fehlermeldung schließen')} onClick={onDismissError}>×</button>
    </div>}
    {past && <div className="alert past">
      <span>{t('Versionsvorschau')} · {historyLabel(past.label)}</span>
      <button onClick={onLeavePast}>{t('Zur aktuellen Version')}</button>
      <button onClick={() => onRestore(past.id)} disabled={!ready}>{t('Wiederherstellen')}</button>
    </div>}
  </>;
}

interface HistoryListProps {
  revisions: RevisionSummary[];
  headId: string;
  /** The revision on screen: a past one or the head. */
  shownId: string;
  ready: boolean;
  onOpen(revisionId: string): void;
}

export function HistoryList({ revisions, headId, shownId, ready, onOpen }: HistoryListProps) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const historyLabel = useHistoryLabel();
  const actor = (revision: RevisionSummary) => revision.actor === 'agent' ? 'Agent' : revision.actor === 'import' ? 'Import' : t('Du');
  if (!revisions.length) {
    return <div className="revision-list"><p className="empty-small">{t('Hier entsteht deine Asset-Historie.')}</p></div>;
  }
  return <div className="revision-list">
    {[...revisions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(revision => <button
      key={revision.id}
      className={`revision-row${shownId === revision.id ? ' selected' : ''}`}
      aria-current={shownId === revision.id || undefined}
      disabled={!ready}
      onClick={() => onOpen(revision.id)}
    >
      <span className="revision-dot"/>
      <span>
        <strong>{historyLabel(revision.label)}</strong>
        <small>{actor(revision)} · {new Date(revision.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</small>
      </span>
      {revision.id === headId && <span className="head-badge">{t('AKTUELL')}</span>}
    </button>)}
  </div>;
}

type Fact = [label: string, value: string | number | undefined];
/** A definition list of the facts that have a value. */
function Facts({ facts }: { facts: Fact[] }) {
  const shown = facts.filter(([, value]) => value !== undefined && value !== '');
  return <dl className="facts">
    {shown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

const parseTags = (text: string) => [...new Set(text.split(',').map(tag => tag.trim()).filter(Boolean))];
const commitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key === 'Enter') event.currentTarget.blur(); };

interface AssetDetailsProps {
  detail: AssetDetail;
  /** Validation of the revision on screen. */
  validation: ValidationReport;
  ready: boolean;
  onUpdate(changes: { name?: string; tags?: string[] }): void;
  onExport(): void;
}

/** Inspector section: name and tags, which are not part of the revisions, and cheap facts about the head revision. */
export function AssetDetails({ detail, validation, ready, onUpdate, onExport }: AssetDetailsProps) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const { asset } = detail;
  const { info } = asset;
  const tags = asset.tags.join(', ');
  const facts: Fact[] = [
    [t('Art'), t(KIND_LABELS[asset.kind])],
    [t('Dauer'), formatDuration(info.durationSec, locale)],
    [t('Ebenen'), info.layers],
    [t('Spuren'), info.tracks],
    [t('Takte'), info.bars],
    [t('Tempo'), info.bpm === undefined ? undefined : `${info.bpm} BPM`],
    [t('Tonart'), info.key],
    [t('Noten'), info.notes],
    [t('Geändert'), new Date(asset.updatedAt).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })],
  ];
  const issues = validation.issues;
  return <section className="inspector-section asset-details">
    <div className="section-heading"><span>{t('ASSET-DETAILS')}</span></div>
    <label className="detail-field">
      <span>{t('Name')}</span>
      <input
        key={asset.name}
        defaultValue={asset.name}
        maxLength={120}
        disabled={!ready}
        onKeyDown={commitOnEnter}
        onBlur={event => {
          const name = event.target.value.trim();
          if (name && name !== asset.name) onUpdate({ name });
          else event.target.value = asset.name;
        }}
      />
    </label>
    <label className="detail-field">
      <span>{t('Tags')}</span>
      <input
        key={tags}
        defaultValue={tags}
        placeholder={t('z. B. ui, loop, boss')}
        disabled={!ready}
        onKeyDown={commitOnEnter}
        onBlur={event => {
          const next = parseTags(event.target.value);
          if (next.join(', ') !== tags) onUpdate({ tags: next });
          else event.target.value = tags;
        }}
      />
    </label>
    <Facts facts={facts}/>
    {issues.length > 0 && <details className="validation-details">
      <summary>{issues.length > 1 ? t('{count} Prüfhinweise', { count: issues.length }) : t('1 Prüfhinweis')}</summary>
      {issues.map((issue, i) => <p key={i} className={issue.severity}>{serverMessage(issue.message)}</p>)}
    </details>}
    <button className="button small wide export-details" onClick={onExport}><Icon name="export" size={13}/> {t('Exportieren …')}</button>
  </section>;
}

/** Inspector section: what the project's sound profile asks of its assets. */
export function ProfileSummary({ project, onEdit }: { project: Project; onEdit(): void }) {
  const t = useT();
  const { profile } = project;
  const { defaults, loudness, constraints } = profile;
  const facts: Fact[] = [
    [t('Abtastrate'), sampleRateLabel(profile.sampleRate)],
    [t('Tempo'), `${defaults.bpm} BPM`],
    [t('Tonart'), `${defaults.key.tonic} ${defaults.key.scale}`],
    [t('Taktart'), defaults.timeSignature.join('/')],
    [t('Musik-Lautheit'), `${loudness.musicLufs} LUFS`],
    [t('SFX-Spitzenpegel'), `${loudness.sfxPeakDb} dB`],
    [t('Wellenformen'), constraints.allowedWaves?.join(', ')],
    [t('Höchstens Spuren'), constraints.maxTracks],
    [t('Vorgaben'), constraints.locked ? t('Verbindlich') : t('Empfohlen')],
    [t('Instrumente'), profile.bank.length || undefined],
  ];
  return <section className="inspector-section project-profile">
    <details className="compact-details">
      <summary>{t('Klangprofil')} <span className="preset-badge">{profile.preset}</span></summary>
      <p>{t('Vorgaben des Projekts für alle Assets.')}</p>
      <Facts facts={facts}/>
      {profile.direction && <p className="profile-direction">{profile.direction}</p>}
      <div className="button-row">
        <button className="button small" onClick={onEdit}><Icon name="sliders" size={13}/> {t('Bearbeiten …')}</button>
        <a className="button small" href={projectExportUrl(project.id)}><Icon name="download" size={13}/> {t('Projekt exportieren')}</a>
      </div>
    </details>
  </section>;
}

interface StatusLeftProps {
  busy: boolean;
  loading: boolean;
  /** A past revision is on screen. */
  past: boolean;
  /** The event stream to the server is open. */
  connected: boolean;
  /** No asset is open. */
  empty?: boolean;
}

/** Left side of an editor's status bar: what happens to the document right now. */
export function StatusLeft({ busy, loading, past, connected, empty }: StatusLeftProps) {
  const t = useT();
  const state = busy ? t('Wird gespeichert …')
    : loading ? t('Laden …')
      : past ? t('Versionsvorschau')
        : empty ? t('Bereit') : t('Gespeichert');
  return <>
    <span className={`status-dot${busy || loading ? ' saving' : ''}`}/>{state}
    {!connected && <><i/><span className="status-offline">{t('Verbindung unterbrochen')}</span></>}
  </>;
}

interface EmptyEditorProps {
  /** The error alert of the shell. */
  alerts: ReactNode;
  project: Project | undefined;
  busy: boolean;
  loading: boolean;
  connected: boolean;
  onCreateProject(): void;
  onCreateAsset(kind: AssetKind): void;
}

/** The editor column while no asset is open. */
export function EmptyEditor({ alerts, project, busy, loading, connected, onCreateProject, onCreateAsset }: EmptyEditorProps) {
  const t = useT();
  return <section className="editor" aria-label={t('Editor')}>
    {alerts}
    <div className="editor-workspace">
      <div className="stage" tabIndex={0} role="region" aria-label={t('Arbeitsfläche')}>
        <div className="studio-empty">
          <span className="empty-mark"><i/><i/><i/><i/><Icon name="wave" size={36}/></span>
          <h2>{t('Kein Asset ausgewählt')}</h2>
          {project
            ? <div className="empty-actions">
              <button className="button primary" onClick={() => onCreateAsset('sfx')} disabled={busy}>
                <Icon name={KIND_ICONS.sfx}/> {t('Neuer Soundeffekt')}
              </button>
              <button className="button" onClick={() => onCreateAsset('music')} disabled={busy}>
                <Icon name={KIND_ICONS.music}/> {t('Neuer Song')}
              </button>
            </div>
            : <button className="button primary" onClick={onCreateProject} disabled={busy || loading}>
              <Icon name="plus"/> {t('Projekt erstellen')}
            </button>}
        </div>
        {loading && <div className="loading-overlay" role="status"><span className="spinner"/> {t('Laden …')}</div>}
      </div>
    </div>
    <div className="status-bar">
      <span><StatusLeft busy={busy} loading={loading} past={false} connected={connected} empty/></span>
      <span>{project?.name}</span>
    </div>
  </section>;
}
