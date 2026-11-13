import type { Asset, AssetKind, Project } from '../src/types';
import { thumbnailUrl } from './api';
import { assetFacts, KIND_ICONS, KIND_LABELS, KindBadge } from './asset-info';
import { localeOf, msg, useLanguage, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { ResizablePanel } from './ResizablePanel';

export type KindFilter = AssetKind | '';
const FILTERS: { value: KindFilter; label: string }[] = [
  { value: '', label: msg('Alle') },
  { value: 'sfx', label: KIND_LABELS.sfx },
  { value: 'music', label: KIND_LABELS.music },
];

interface LibraryProps {
  project: Project | undefined;
  assets: Asset[];
  selectedId: string | undefined;
  busy: boolean;
  loading: boolean;
  search: string;
  kind: KindFilter;
  projectsOpen: boolean;
  onSearch(value: string): void;
  onKind(kind: KindFilter): void;
  onOpenProjects(): void;
  onCreateProject(): void;
  onDeleteProject(): void;
  onImportProject(): void;
  onOpenAsset(id: string): void;
  onCreateAsset(kind: AssetKind): void;
}

/** Left panel: the project switch and the assets of the project, searchable and filtered by kind. */
export function Library(props: LibraryProps) {
  const { project, assets, selectedId, busy, loading, search, kind } = props;
  const t = useT();
  const locale = localeOf(useLanguage());
  return <ResizablePanel
    as="aside"
    id="library"
    label={t('Assetbibliothek')}
    className="library"
    edge="right"
    minSize={190}
    flexiblePanel=".editor"
  >
    <div className="library-top">
      <div className="project-picker">
        <button
          className="project-switch"
          onClick={props.onOpenProjects}
          aria-haspopup="dialog"
          aria-expanded={props.projectsOpen}
          title={t('Projekt wechseln')}
        >
          <Icon name="folder"/><span>{project?.name ?? t('Noch kein Projekt')}</span><Icon name="selector" size={15}/>
        </button>
        <IconButton icon="plus" label={t('Projekt erstellen')} onClick={props.onCreateProject} disabled={busy}/>
        <IconButton icon="trash" label={t('Projekt löschen')} onClick={props.onDeleteProject} disabled={busy || loading || !project}/>
      </div>
      <div className="library-title"><h2>Assets</h2><span className="count">{assets.length}</span></div>
      <label className="search-field">
        <Icon name="search" size={16}/>
        <input
          placeholder={t('Assets durchsuchen …')}
          aria-label={t('Assets durchsuchen')}
          value={search}
          onChange={event => props.onSearch(event.target.value)}
        />
      </label>
      <div className="filter-tabs" aria-label={t('Assetart filtern')}>
        {FILTERS.map(filter => <button
          key={filter.value}
          className={kind === filter.value ? 'selected' : ''}
          aria-pressed={kind === filter.value}
          onClick={() => props.onKind(filter.value)}
        >{t(filter.label)}</button>)}
      </div>
    </div>
    <div className="asset-list">
      {!assets.length && <div className="library-empty">
        <Icon name="wave" size={30}/>
        <p>{search || kind ? t('Keine passenden Assets') : t('Noch keine Assets')}</p>
      </div>}
      {assets.map(asset => <button
        key={asset.id}
        className={`asset-card${selectedId === asset.id ? ' selected' : ''}`}
        aria-current={selectedId === asset.id || undefined}
        onClick={() => props.onOpenAsset(asset.id)}
        disabled={busy}
      >
        <span className="asset-thumb">
          <img src={thumbnailUrl(asset.id, asset.headRevisionId)} alt="" loading="lazy" decoding="async"/>
        </span>
        <span className="asset-description">
          <strong>{asset.name}</strong>
          <span>
            <KindBadge kind={asset.kind}/>
            {assetFacts(asset, locale).map(fact => <span key={fact}>{fact}</span>)}
          </span>
        </span>
        <span className="asset-active-dot"/>
      </button>)}
    </div>
    <div className="library-bottom">
      {project
        ? <>
          <button className="button primary wide" onClick={() => props.onCreateAsset('sfx')} disabled={busy}>
            <Icon name={KIND_ICONS.sfx}/>{t('Neuer Soundeffekt')}
          </button>
          <div className="split-actions">
            <button onClick={() => props.onCreateAsset('music')} disabled={busy}>
              <Icon name={KIND_ICONS.music} size={15}/> {t('Neuer Song')}
            </button>
            <button
              onClick={props.onImportProject}
              disabled={busy}
              title={t('Sonator-Projekt importieren')}
              aria-label={t('Sonator-Projekt importieren')}
            ><Icon name="import" size={15}/></button>
          </div>
        </>
        : <>
          <button className="button primary wide" onClick={props.onCreateProject} disabled={busy}>
            <Icon name="plus"/>{t('Projekt erstellen')}
          </button>
          <div className="split-actions">
            <button onClick={props.onImportProject} disabled={busy}><Icon name="import" size={15}/> {t('Projekt importieren')}</button>
          </div>
        </>}
    </div>
  </ResizablePanel>;
}
