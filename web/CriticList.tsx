import { useEffect, useState } from 'react';
import type { AnalysisReport, Track } from '../src/types';
import { api } from './api';
import { localeOf, useLanguage, useT } from './i18n';
import { IconButton } from './icons';
import { criticItems, firstBar, type CriticItem } from './song-helpers';

/**
 * What the analysis of the song on screen says about the music: the critic's findings, phrased as the change that
 * would fix them, and the planned chords the notes do not play. Read-only; it loads once opened, because the server
 * renders the song for it, and again a moment after each edit while it stays open.
 */
export function CriticList({ assetId, revisionId, tracks, onShow }: {
  assetId: string;
  revisionId: string;
  tracks: Track[];
  /** A finding was clicked: select its track and move the cursor to its first bar. */
  onShow(trackId: string | undefined, bar: number | null): void;
}) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<CriticItem[]>([]);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!open || loaded === revisionId) return;
    let cancelled = false;
    // Edits come in bursts: wait until they settle before the server renders the song again.
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const report = await api<AnalysisReport>(`/assets/${assetId}/analysis?revisionId=${encodeURIComponent(revisionId)}`);
        if (cancelled) return;
        setItems(criticItems(report));
        setLoaded(revisionId);
        setError('');
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, loaded ? 1200 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [open, assetId, revisionId, loaded, retry]);

  const name = (trackId: string | undefined) => trackId ? tracks.find(track => track.id === trackId)?.name ?? trackId : '';
  const beat = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 2 });
  const stale = loaded !== null && loaded !== revisionId;
  return <details className="compact-details param-group critic" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      {t('Kritik')}
      {loaded !== null && <span className={`critic-count${items.length ? '' : ' clean'}`}>{items.length}</span>}
    </summary>
    <div className="critic-bar">
      <span>{loading ? t('Wird analysiert …') : stale ? t('Veraltet, wird neu analysiert …') : t('Hinweise nach den Regeln des Sound Guides; eine bewusste Ausnahme ist in Ordnung.')}</span>
      <IconButton icon="history" label={t('Neu analysieren')} disabled={loading} onClick={() => { setLoaded(null); setRetry(count => count + 1); }}/>
    </div>
    {error && <p className="form-error">{error}</p>}
    {loaded !== null && !items.length && !loading && <p>{t('Keine Hinweise: Melodie, Harmonie, Rollen und Plan sehen stimmig aus.')}</p>}
    {items.length > 0 && <ul className={`issue-list critic-list${stale ? ' stale' : ''}`}>
      {items.map((item, index) => item.kind === 'finding'
        ? <li key={index}><button type="button" onClick={() => onShow(item.trackId, firstBar(item.bars))}>
          <b>{item.code}</b> {item.message}
          {(item.trackId || item.bars) && <small>{[name(item.trackId), item.bars ? t('Takte {bars}', { bars: item.bars }) : ''].filter(Boolean).join(' · ')}</small>}
        </button></li>
        : <li key={index}><button type="button" onClick={() => onShow(undefined, item.bar)}>
          <b>PLAN_CHORD</b> {t('Takt {bar}, Schlag {beat}: geplant {planned}, gehört {heard}', { bar: item.bar, beat: beat(item.beat), planned: item.planned, heard: item.heard || '–' })}
        </button></li>)}
    </ul>}
  </details>;
}
