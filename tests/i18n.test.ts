import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { serverMessage, setActiveLanguage, t, translate } from '../web/i18n.js';
import { EN, SERVER_DE, STORED_LABELS } from '../web/translations.js';
import { DEFAULT_SETTINGS, loadSettings } from '../web/settings.js';
import { translationKeys } from './i18n-keys.js';

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
const keys = translationKeys(fileURLToPath(new URL('../web', import.meta.url)));

describe('interface translations', () => {
  afterEach(() => setActiveLanguage('en'));

  it('has an English text for every German source text in the editor', () => {
    const missing = [...keys].filter(([key]) => !(key in EN)).map(([key, files]) => `${key} (${files.join(', ')})`);
    expect(missing).toEqual([]);
  });

  it('keeps no English text that the editor no longer uses', () => {
    expect(Object.keys(EN).filter(key => !keys.has(key) && !STORED_LABELS.includes(key))).toEqual([]);
  });

  it('keeps every placeholder in the translation', () => {
    const differing = (table: Record<string, string>) => Object.entries(table)
      .filter(([key, value]) => placeholders(key).join() !== placeholders(value).join())
      .map(([key]) => key);
    expect(differing(EN)).toEqual([]);
    expect(differing(SERVER_DE)).toEqual([]);
  });

  it('defaults to English, fills placeholders and shows the German source text in German', () => {
    expect(t('Exportieren')).toBe('Export');
    expect(t('{count} Spuren', { count: 3 })).toBe('3 tracks');
    expect(translate('de', '{count} Spuren', { count: 3 })).toBe('3 Spuren');
    expect(t('Neuer Soundeffekt')).toBe('New sound effect');
    expect(t('Text ohne Übersetzung')).toBe('Text ohne Übersetzung');
  });

  it('translates static and dynamic server messages for the German interface only', () => {
    expect(serverMessage('The current revision has changed.')).toBe('The current revision has changed.');
    setActiveLanguage('de');
    expect(serverMessage('The current revision has changed.')).toBe('Die aktuelle Revision hat sich geändert.');
    expect(serverMessage('Only local access is allowed.')).toBe('Nur lokaler Zugriff ist erlaubt.');
    expect(serverMessage('assets a1b2 was not found.')).toBe('assets: a1b2 wurde nicht gefunden.');
    expect(serverMessage('An engine message without translation.')).toBe('An engine message without translation.');
  });

  it('has a German text only for messages the server actually sends', () => {
    // Asked for ahead of the server code; drop a line here once the server sends the message, or the entry if it never will.
    const pending = ['Asset not found.', 'Project not found.', 'Revision not found.'];
    const sources = (directory: URL): string[] => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
      const url = new URL(entry.isDirectory() ? `${entry.name}/` : entry.name, directory);
      return entry.isDirectory() ? sources(url) : entry.name.endsWith('.ts') ? [readFileSync(url, 'utf8')] : [];
    });
    const server = sources(new URL('../src/', import.meta.url)).join('\n');
    const sent = (key: string) => key.split(/\{\w+\}/).every(part => server.includes(part));
    expect(Object.keys(SERVER_DE).filter(key => !sent(key) && !pending.includes(key))).toEqual([]);
    expect(pending.filter(key => !(key in SERVER_DE))).toEqual([]);
  });
});

describe('interface settings', () => {
  const withStorage = (value: string | null, run: () => void) => {
    const previous = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { localStorage: { getItem: () => value } };
    try { run(); } finally { (globalThis as { window?: unknown }).window = previous; }
  };
  const stored = (value: unknown) => {
    let result = DEFAULT_SETTINGS;
    withStorage(JSON.stringify(value), () => { result = loadSettings(); });
    return result;
  };

  it('starts in English with every panel shown, without auto-play and at 80 % volume', () => {
    withStorage(null, () => expect(loadSettings()).toEqual(DEFAULT_SETTINGS));
    expect(DEFAULT_SETTINGS).toEqual({
      language: 'en', showLibrary: true, showInspector: true, showEditorPanel: true, autoPlayAgentChanges: false, volume: 0.8,
    });
  });

  it('keeps valid stored choices and drops invalid or broken ones', () => {
    expect(stored({ language: 'de', showEditorPanel: false, showLibrary: 'no', autoPlayAgentChanges: true, volume: 0.3, extra: 1 }))
      .toEqual({ ...DEFAULT_SETTINGS, language: 'de', showEditorPanel: false, autoPlayAgentChanges: true, volume: 0.3 });
    expect(stored({ language: 'fr' }).language).toBe('en');
    withStorage('{broken', () => expect(loadSettings()).toEqual(DEFAULT_SETTINGS));
  });

  it('keeps the volume between silence and full level', () => {
    expect(stored({ volume: 0 }).volume).toBe(0);
    expect(stored({ volume: 7 }).volume).toBe(1);
    expect(stored({ volume: -1 }).volume).toBe(0);
    expect(stored({ volume: 'loud' }).volume).toBe(0.8);
    expect(stored({ volume: null }).volume).toBe(0.8);
  });
});
