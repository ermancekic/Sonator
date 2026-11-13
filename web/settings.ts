import type { Language } from './i18n';

/** Interface preferences of this browser; documents never depend on them. */
export interface Settings {
  language: Language;
  showLibrary: boolean;
  showInspector: boolean;
  /** The bottom panel of an editor, e.g. the piano roll below the arrangement. */
  showEditorPanel: boolean;
  /** Play the open asset when an agent changes it. */
  autoPlayAgentChanges: boolean;
  /** Master volume of the editor's playback, 0..1. */
  volume: number;
}
export type ToggleSetting = 'showLibrary' | 'showInspector' | 'showEditorPanel' | 'autoPlayAgentChanges';

export const DEFAULT_SETTINGS: Settings = {
  language: 'en',
  showLibrary: true,
  showInspector: true,
  showEditorPanel: true,
  autoPlayAgentChanges: false,
  volume: 0.8,
};
const TOGGLES: ToggleSetting[] = ['showLibrary', 'showInspector', 'showEditorPanel', 'autoPlayAgentChanges'];
const KEY = 'sonator.settings';

export function loadSettings(): Settings {
  try {
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const result = { ...DEFAULT_SETTINGS };
    if (stored.language === 'en' || stored.language === 'de') result.language = stored.language;
    for (const key of TOGGLES) if (typeof stored[key] === 'boolean') result[key] = stored[key];
    if (typeof stored.volume === 'number' && Number.isFinite(stored.volume)) result.volume = Math.max(0, Math.min(1, stored.volume));
    return result;
  } catch { return { ...DEFAULT_SETTINGS }; }
}

export function saveSettings(settings: Settings) {
  try { window.localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* Preferences then last for this session. */ }
}

export const PANELS_RESET = 'sonator:panels-reset';

/** Returns every panel to its default size, including panels that are hidden right now. */
export function resetPanelSizes() {
  try {
    for (const key of Object.keys(window.localStorage)) if (key.startsWith('sonator.panel.')) window.localStorage.removeItem(key);
  } catch { /* Nothing stored. */ }
  window.dispatchEvent(new Event(PANELS_RESET));
}
