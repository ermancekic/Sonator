// Pure helpers of the listening notes: their order, where a note points to, and the request a draft becomes.
import type { AssetKind, Feedback } from '../src/types';
import { msg, type Params, type Translate } from './i18n';
import { formatDuration } from './view-helpers';

/** Open notes first, then the resolved ones; the newest on top within each. */
export function sortFeedback(notes: Feedback[]): Feedback[] {
  return [...notes].sort((a, b) => (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1) || b.createdAt.localeCompare(a.createdAt));
}

/** Where a note points to: "Bar 5 · Bass", "0.25 s · Layer 2", or "" for the whole asset. names maps track and layer IDs to names. */
export function feedbackWhere(
  note: Pick<Feedback, 'bar' | 'timeSec' | 'trackId' | 'layerId'>, names: ReadonlyMap<string, string>, t: Translate, locale = 'en-US',
): string {
  const parts: string[] = [];
  if (note.bar !== undefined) parts.push(t('Takt {bar}', { bar: note.bar.toLocaleString(locale, { maximumFractionDigits: 2 }) }));
  if (note.timeSec !== undefined) parts.push(formatDuration(note.timeSec, locale));
  const target = note.trackId ?? note.layerId;
  if (target) parts.push(names.get(target) ?? target);
  return parts.join(' · ');
}

/** What the form holds: position and target as typed, '' when left out. */
export interface FeedbackDraft { text: string; rating: 'up' | 'down' | null; position: string; target: string }
export const EMPTY_DRAFT: FeedbackDraft = { text: '', rating: null, position: '', target: '' };

/** A position for the form: whole bars for songs, seconds to the hundredth for sound effects; '' for none. */
export const positionText = (value: number | null, kind: AssetKind) =>
  value === null || !Number.isFinite(value) ? '' : kind === 'music' ? String(Math.max(1, Math.floor(value))) : String(Math.max(0, Math.round(value * 100) / 100));

export interface FeedbackRequest {
  text: string; rating?: 'up' | 'down'; revisionId: string; bar?: number; timeSec?: number; trackId?: string; layerId?: string;
}

/** The POST body of a draft, or why it cannot be sent. A rating alone is fine: the server files it as resolved. */
export function feedbackRequest(draft: FeedbackDraft, kind: AssetKind, revisionId: string): { body: FeedbackRequest } | { error: string; params?: Params } {
  const text = draft.text.trim();
  if (!text && !draft.rating) return { error: msg('Schreib eine Notiz oder gib eine Bewertung.') };
  if (text.length > 2000) return { error: msg('Eine Notiz hat höchstens {count} Zeichen.'), params: { count: 2000 } };
  const body: FeedbackRequest = { text, revisionId, ...(draft.rating ? { rating: draft.rating } : {}) };
  const position = draft.position.trim().replace(',', '.');
  if (position) {
    const value = Number(position);
    if (kind === 'music') {
      if (!Number.isFinite(value) || value < 1 || value > 257) return { error: msg('Der Takt liegt zwischen 1 und {max}.'), params: { max: 257 } };
      body.bar = value;
    } else {
      if (!Number.isFinite(value) || value < 0 || value > 600) return { error: msg('Die Zeit liegt zwischen 0 und {max} Sekunden.'), params: { max: 600 } };
      body.timeSec = value;
    }
  }
  if (draft.target) body[kind === 'music' ? 'trackId' : 'layerId'] = draft.target;
  return { body };
}
