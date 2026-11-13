import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { Project, ProjectOverview, SoundProfile } from '../src/types';
import { api, thumbnailUrl } from './api';
import { localeOf, useLanguage, useT } from './i18n';
import type { Translate } from './i18n';
import { Icon, IconButton } from './icons';

const changedAt = (iso: string, t: Translate, locale: string) => {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (date.toDateString() === today.toDateString()) return t('Heute, {time}', { time });
  if (date.toDateString() === yesterday.toDateString()) return t('Gestern, {time}', { time });
  return date.toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
};

export const sampleRateLabel = (sampleRate: number) => `${sampleRate / 1000} kHz`;
/** The defaults a sound profile gives new songs, e.g. `44.1 kHz · 120 BPM · C minor`. */
export const profileSummary = (profile: SoundProfile) =>
  `${sampleRateLabel(profile.sampleRate)} · ${profile.defaults.bpm} BPM · ${profile.defaults.key.tonic} ${profile.defaults.key.scale}`;

interface ProjectBrowserProps {
  projects: Project[];
  currentId: string;
  busy: boolean;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onImport: () => void;
  onClose: () => void;
}

/** Project switcher: cards with the waveforms of the latest assets, the sound profile and recent activity. */
export function ProjectBrowser({ projects, currentId, busy, onSelect, onCreate, onImport, onClose }: ProjectBrowserProps) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const [overview, setOverview] = useState<ProjectOverview[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const gridRef = useRef<HTMLDivElement>(null);
  // Reload when the editor's project list changes, e.g. after an import or a change by an agent.
  useEffect(() => {
    let cancelled = false;
    api<ProjectOverview[]>('/projects/overview')
      .then(list => { if (!cancelled) { setOverview(list); setError(''); } })
      .catch(() => { if (!cancelled) setError(t('Die Projektübersicht konnte nicht geladen werden.')); });
    return () => { cancelled = true; };
  }, [projects]);
  const shown = useMemo(() => {
    const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    return (overview ?? [])
      .filter(item => words.every(word => `${item.name} ${item.profile.preset}`.toLocaleLowerCase().includes(word)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [overview, query]);
  // Arrow keys move between cards row by row, like a file browser.
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    const cards = [...(gridRef.current?.querySelectorAll<HTMLButtonElement>('.project-card') ?? [])];
    const index = cards.indexOf(window.document.activeElement as HTMLButtonElement);
    if (index < 0 || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const columns = Math.max(1, cards.filter(card => card.offsetTop === cards[0].offsetTop).length);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key]!;
    const next = cards[Math.max(0, Math.min(cards.length - 1, index + step))];
    event.preventDefault();
    next.focus();
  };
  const searchKeydown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      gridRef.current?.querySelector<HTMLButtonElement>('.project-card')?.focus();
    }
    if (event.key === 'Enter' && shown[0] && !busy) { event.preventDefault(); onSelect(shown[0].id); }
  };
  const count = !overview ? t('Wird geladen …')
    : overview.length === 1 ? t('1 Projekt') : t('{count} Projekte', { count: overview.length });
  return <>
    <div className="projects-heading">
      <div><h2 id="projects-title">{t('Projekte')}</h2><p>{count}</p></div>
      <IconButton icon="close" label={t('Projektfenster schließen')} onClick={onClose}/>
    </div>
    <div className="projects-toolbar">
      <label className="search-field">
        <Icon name="search" size={16}/>
        <input
          autoFocus
          placeholder={t('Projekte durchsuchen …')}
          aria-label={t('Projekte durchsuchen')}
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={searchKeydown}
        />
      </label>
      <button className="button" onClick={onImport} disabled={busy}><Icon name="import" size={15}/> {t('Importieren')}</button>
      <button className="button primary" onClick={onCreate} disabled={busy}><Icon name="plus" size={16}/> {t('Neues Projekt')}</button>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div ref={gridRef} className="project-grid" role="list" onKeyDown={navigate}>
      {!overview && !error && Array.from({ length: Math.min(6, Math.max(1, projects.length)) }, (_, i) =>
        <div key={i} className="project-card skeleton" aria-hidden="true"><span className="project-preview"/><span/><span/></div>)}
      {overview && !shown.length && <p className="projects-empty">
        {query
          ? t('Kein Projekt passt zu „{query}“.', { query })
          : t('Noch keine Projekte. Lege eines an oder importiere eine Projektdatei.')}
      </p>}
      {shown.map(item => {
        const current = item.id === currentId;
        return <div role="listitem" key={item.id}>
          <button
            className={`project-card${current ? ' current' : ''}`}
            disabled={busy}
            aria-current={current || undefined}
            onClick={() => onSelect(item.id)}
          >
            <span className="project-preview">
              {item.previews.length
                ? item.previews.slice(0, 4).map(asset => <img
                  key={asset.id}
                  src={thumbnailUrl(asset.id, asset.headRevisionId)}
                  alt={asset.name}
                  title={asset.name}
                  loading="lazy"
                  decoding="async"
                />)
                : <span className="project-preview-empty"><Icon name="wave" size={26}/>{t('Noch keine Assets')}</span>}
              {current && <span className="project-current">{t('Geöffnet')}</span>}
            </span>
            <span className="project-card-body">
              <strong>{item.name}</strong>
              <span className="project-meta">
                <span className="preset-badge">{item.profile.preset}</span>
                <span>{item.assetCount === 1 ? t('1 Asset') : t('{count} Assets', { count: item.assetCount })}</span>
                <i/>
                <span className="project-changed" title={new Date(item.updatedAt).toLocaleString(locale)}>
                  {changedAt(item.updatedAt, t, locale)}
                </span>
              </span>
              <span className="project-profile-line" title={t('Klangprofil')}>{profileSummary(item.profile)}</span>
            </span>
          </button>
        </div>;
      })}
    </div>
  </>;
}
