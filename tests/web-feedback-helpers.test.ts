import { describe, expect, it } from 'vitest';
import type { Feedback } from '../src/types.js';
import { translate } from '../web/i18n.js';
import { EMPTY_DRAFT, feedbackRequest, feedbackWhere, positionText, sortFeedback } from '../web/feedback-helpers.js';

const note = (id: string, status: Feedback['status'], createdAt: string, extra: Partial<Feedback> = {}): Feedback => ({
  id, projectId: 'p', assetId: 'a', revisionId: 'r', text: id, status, createdAt, updatedAt: createdAt, ...extra,
});
const en = (text: string, params?: Record<string, string | number>) => translate('en', text, params);
const de = (text: string, params?: Record<string, string | number>) => translate('de', text, params);

describe('listening note helpers', () => {
  it('shows open notes first and the newest on top within each group', () => {
    const notes = [
      note('old-open', 'open', '2026-01-01T10:00:00Z'), note('resolved', 'resolved', '2026-01-03T10:00:00Z'),
      note('new-open', 'open', '2026-01-02T10:00:00Z'), note('old-resolved', 'resolved', '2026-01-01T09:00:00Z'),
    ];
    expect(sortFeedback(notes).map(entry => entry.id)).toEqual(['new-open', 'old-open', 'resolved', 'old-resolved']);
    expect(notes[0].id).toBe('old-open');
  });

  it('says where a note points to in the language of the interface', () => {
    const names = new Map([['bass', 'Bass'], ['layer-1', 'Body']]);
    expect(feedbackWhere({ bar: 5, trackId: 'bass' }, names, en)).toBe('Bar 5 · Bass');
    expect(feedbackWhere({ bar: 5.5 }, names, de, 'de-DE')).toBe('Takt 5,5');
    expect(feedbackWhere({ timeSec: 0.25, layerId: 'layer-1' }, names, en)).toBe('0.25 s · Body');
    expect(feedbackWhere({ trackId: 'gone' }, names, en)).toBe('gone');
    expect(feedbackWhere({}, names, en)).toBe('');
  });

  it('prefills positions as whole bars or hundredths of a second', () => {
    expect(positionText(5.7, 'music')).toBe('5');
    expect(positionText(0.2, 'music')).toBe('1');
    expect(positionText(1.23456, 'sfx')).toBe('1.23');
    expect(positionText(null, 'sfx')).toBe('');
    expect(positionText(Number.NaN, 'music')).toBe('');
  });

  it('builds the request for a song note with bar and track', () => {
    expect(feedbackRequest({ text: '  Bass too loud ', rating: null, position: '9', target: 'bass' }, 'music', 'rev-1'))
      .toEqual({ body: { text: 'Bass too loud', revisionId: 'rev-1', bar: 9, trackId: 'bass' } });
    expect(feedbackRequest({ ...EMPTY_DRAFT, text: 'Nice', rating: 'up' }, 'music', 'rev-1'))
      .toEqual({ body: { text: 'Nice', revisionId: 'rev-1', rating: 'up' } });
  });

  it('builds the request for a sound-effect note with time and layer, and accepts a rating alone', () => {
    expect(feedbackRequest({ text: 'Click at the start', rating: 'down', position: '0,05', target: 'layer-1' }, 'sfx', 'rev-2'))
      .toEqual({ body: { text: 'Click at the start', revisionId: 'rev-2', rating: 'down', timeSec: 0.05, layerId: 'layer-1' } });
    expect(feedbackRequest({ ...EMPTY_DRAFT, rating: 'up' }, 'sfx', 'rev-2')).toEqual({ body: { text: '', revisionId: 'rev-2', rating: 'up' } });
  });

  it('refuses empty notes and positions outside what the server accepts', () => {
    expect(feedbackRequest(EMPTY_DRAFT, 'music', 'r')).toMatchObject({ error: expect.any(String) });
    expect(feedbackRequest({ ...EMPTY_DRAFT, text: 'x', position: '0' }, 'music', 'r')).toMatchObject({ params: { max: 257 } });
    expect(feedbackRequest({ ...EMPTY_DRAFT, text: 'x', position: 'abc' }, 'music', 'r')).toHaveProperty('error');
    expect(feedbackRequest({ ...EMPTY_DRAFT, text: 'x', position: '601' }, 'sfx', 'r')).toMatchObject({ params: { max: 600 } });
    expect(feedbackRequest({ ...EMPTY_DRAFT, text: 'x'.repeat(2001) }, 'sfx', 'r')).toMatchObject({ params: { count: 2000 } });
  });
});
