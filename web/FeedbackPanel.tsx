import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Asset, Feedback } from '../src/types';
import { api } from './api';
import { EMPTY_DRAFT, feedbackRequest, feedbackWhere, positionText, sortFeedback, type FeedbackDraft } from './feedback-helpers';
import { localeOf, useLanguage, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { serverEvents } from './server-events';
import './feedback.css';

export interface FeedbackPanelProps {
  asset: Asset;
  /** The revision on screen; a new note refers to it. */
  revisionId: string;
  /** Tracks of a song or layers of a sound effect a note can be about. */
  targets: { id: string; name: string }[];
  /** Where the listener is now: a bar (songs) or seconds (sound effects); null when nothing plays or is selected. */
  position(): number | null;
  /** Called with the number of open notes whenever it changes. */
  onCount?(open: number): void;
}

/**
 * Listening notes of an asset: what a person wants changed, where, and whether the agent has dealt with it. Notes live
 * next to the asset, not in its revisions: writing one is no edit and works on any version. Agents see the open ones.
 */
export function FeedbackPanel({ asset, revisionId, targets, position, onCount }: FeedbackPanelProps) {
  const t = useT();
  const locale = localeOf(useLanguage());
  const music = asset.kind === 'music';
  const [notes, setNotes] = useState<Feedback[] | null>(null);
  const [draft, setDraft] = useState<FeedbackDraft>(EMPTY_DRAFT);
  // Once the position was typed, cleared or taken on purpose, focusing the text no longer fills it in.
  const [positionTouched, setPositionTouched] = useState(false);
  const [sending, setSending] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState('');
  const serial = useRef(0);

  const load = useCallback(async () => {
    const current = ++serial.current;
    try {
      const list = await api<Feedback[]>(`/assets/${asset.id}/feedback`);
      if (current === serial.current) setNotes(list);
    } catch (e) {
      if (current === serial.current) setError((e as Error).message);
    }
  }, [asset.id]);
  useEffect(() => {
    void load();
    return serverEvents.subscribe(event => {
      if ((event.type === 'feedback' && event.assetId === asset.id) || event.type === 'reconnected') void load();
    });
  }, [asset.id, load]);

  const sorted = useMemo(() => sortFeedback(notes ?? []), [notes]);
  const open = sorted.filter(note => note.status === 'open');
  const resolved = sorted.filter(note => note.status === 'resolved');
  useEffect(() => { onCount?.(open.length); }, [open.length, onCount]);
  const names = useMemo(() => new Map(targets.map(target => [target.id, target.name])), [targets]);

  const set = (changes: Partial<FeedbackDraft>) => setDraft(current => ({ ...current, ...changes }));
  const takePosition = () => { set({ position: positionText(position(), asset.kind) }); setPositionTouched(true); };
  const prefill = () => {
    if (positionTouched || draft.position) return;
    const value = position();
    if (value !== null) set({ position: positionText(value, asset.kind) });
  };
  const submit = async () => {
    const request = feedbackRequest(draft, asset.kind, revisionId);
    if ('error' in request) { setError(t(request.error, request.params)); return; }
    setSending(true);
    setError('');
    try {
      const note = await api<Feedback>(`/assets/${asset.id}/feedback`, request.body);
      setNotes(list => [...(list ?? []).filter(entry => entry.id !== note.id), note]);
      setDraft(EMPTY_DRAFT);
      setPositionTouched(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };
  /** Resolves, reopens or deletes a note; the list changes as soon as the server agrees. */
  const change = async (note: Feedback, action: 'resolved' | 'open' | 'delete') => {
    setWorking(note.id);
    setConfirming(null);
    setError('');
    try {
      if (action === 'delete') {
        await api(`/feedback/${note.id}`, undefined, 'DELETE');
        setNotes(list => list?.filter(entry => entry.id !== note.id) ?? list);
      } else {
        const updated = await api<Feedback>(`/feedback/${note.id}`, { status: action }, 'PATCH');
        setNotes(list => list?.map(entry => entry.id === updated.id ? updated : entry) ?? list);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(null);
    }
  };
  const when = (iso: string) => {
    const date = new Date(iso);
    return date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  };

  const item = (note: Feedback) => {
    const where = feedbackWhere(note, names, t, locale);
    const busy = working === note.id;
    return <li key={note.id} className={`feedback-item ${note.status}`}>
      <div className="feedback-meta">
        {note.rating && <Icon name={note.rating === 'up' ? 'thumb-up' : 'thumb-down'} size={12}/>}
        <span className="feedback-where">{where || (music ? t('Ganzer Song') : t('Ganzer Sound'))}</span>
        <span className={`feedback-status ${note.status}`}>{note.status === 'open' ? t('Offen') : t('Erledigt')}</span>
        <time dateTime={note.createdAt} title={new Date(note.createdAt).toLocaleString(locale)}>{when(note.createdAt)}</time>
      </div>
      {note.text && <p className="feedback-text">{note.text}</p>}
      {note.resolution && <p className="feedback-resolution"><b>{t('Agent')}</b> {note.resolution}</p>}
      <div className="feedback-actions">
        {confirming === note.id
          ? <>
            <span>{t('Notiz löschen?')}</span>
            <button type="button" className="link-button danger-link" disabled={busy} onClick={() => void change(note, 'delete')}>{t('Löschen')}</button>
            <button type="button" className="link-button" onClick={() => setConfirming(null)}>{t('Abbrechen')}</button>
          </>
          : <>
            {note.status === 'open'
              ? <button type="button" className="link-button" disabled={busy} onClick={() => void change(note, 'resolved')}><Icon name="check" size={11}/> {t('Erledigen')}</button>
              : <button type="button" className="link-button" disabled={busy} onClick={() => void change(note, 'open')}>{t('Wieder öffnen')}</button>}
            <IconButton icon="trash" label={t('Notiz löschen')} disabled={busy} onClick={() => setConfirming(note.id)}/>
          </>}
      </div>
    </li>;
  };

  return <div className="feedback-panel">
    <form className="feedback-form" onSubmit={event => { event.preventDefault(); if (!sending) void submit(); }}>
      <textarea
        rows={3} maxLength={2000} value={draft.text} aria-label={t('Notiz')}
        placeholder={music ? t('Was soll sich ändern? Zum Beispiel: Bass ab Takt 9 zu laut.') : t('Was soll sich ändern? Zum Beispiel: Der Anfang knackt.')}
        onFocus={prefill} onChange={event => set({ text: event.target.value })}
        onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (!sending) void submit(); } }}
      />
      <div className="feedback-where-row">
        <label className="feedback-position" title={music ? t('Der Takt, um den es geht; leer für den ganzen Song.') : t('Die Stelle in Sekunden; leer für den ganzen Sound.')}>
          <span>{music ? t('Takt') : t('Zeit (s)')}</span>
          <input
            type="number" min={music ? 1 : 0} max={music ? 257 : 600} step={music ? 1 : 0.01} value={draft.position}
            onChange={event => { setPositionTouched(true); set({ position: event.target.value }); }}
          />
        </label>
        <IconButton type="button" icon="crosshair" label={music ? t('Takt der Wiedergabe oder Auswahl übernehmen') : t('Zeit der Wiedergabe übernehmen')} onClick={takePosition}/>
        <select value={draft.target} aria-label={music ? t('Spur') : t('Ebene')} onChange={event => set({ target: event.target.value })}>
          <option value="">{music ? t('Alle Spuren') : t('Alle Ebenen')}</option>
          {targets.map(target => <option key={target.id} value={target.id}>{target.name}</option>)}
        </select>
      </div>
      <div className="feedback-send-row">
        <IconButton type="button" icon="thumb-up" label={t('Gefällt mir')} active={draft.rating === 'up'} onClick={() => set({ rating: draft.rating === 'up' ? null : 'up' })}/>
        <IconButton type="button" icon="thumb-down" label={t('Gefällt mir nicht')} active={draft.rating === 'down'} onClick={() => set({ rating: draft.rating === 'down' ? null : 'down' })}/>
        <span className="toolbar-spacer"/>
        <button className="button small primary" type="submit" disabled={sending || (!draft.text.trim() && !draft.rating)} title={t('Strg+Enter')}>
          {sending ? t('Wird gesendet …') : t('Notiz senden')}
        </button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
    {notes === null && !error && <p className="empty-small">{t('Laden …')}</p>}
    {notes !== null && !notes.length && <p className="empty-small">{t('Noch keine Notizen. Schreib beim Hören auf, was sich ändern soll; ein Agent arbeitet die offenen ab.')}</p>}
    {open.length > 0 && <ul className="feedback-list" aria-label={t('Offene Notizen')}>{open.map(item)}</ul>}
    {resolved.length > 0 && <details className="compact-details feedback-resolved" open={!open.length || undefined}>
      <summary>{resolved.length === 1 ? t('1 erledigte Notiz') : t('{count} erledigte Notizen', { count: resolved.length })}</summary>
      <ul className="feedback-list">{resolved.map(item)}</ul>
    </details>}
  </div>;
}
