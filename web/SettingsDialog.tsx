import { LANGUAGES, msg, useT } from './i18n';
import { IconButton } from './icons';
import type { Settings, ToggleSetting } from './settings';

const PANELS: { key: ToggleSetting; label: string; hint: string }[] = [
  { key: 'showLibrary', label: msg('Assetbibliothek'), hint: msg('Projekte und Assets links') },
  { key: 'showInspector', label: msg('Eigenschaften'), hint: msg('Parameter, Verlauf und Details rechts') },
  { key: 'showEditorPanel', label: msg('Unteres Panel'), hint: msg('Noten und Details unter dem Arrangement') },
];

interface SettingsDialogProps {
  settings: Settings;
  onChange: (settings: Settings) => void;
  onResetLayout: () => void;
  onClose: () => void;
}

export function SettingsDialog({ settings, onChange, onResetLayout, onClose }: SettingsDialogProps) {
  const t = useT();
  const percent = Math.round(settings.volume * 100);
  return <>
    <div className="shortcuts-heading">
      <h2 id="settings-title">{t('Einstellungen')}</h2>
      <IconButton icon="close" label={t('Einstellungen schließen')} autoFocus onClick={onClose}/>
    </div>
    <section className="settings-group" aria-labelledby="settings-language">
      <h3 id="settings-language">{t('Sprache')}</h3>
      <div className="segmented" role="radiogroup" aria-labelledby="settings-language">
        {LANGUAGES.map(language => <button
          key={language.id}
          role="radio"
          aria-checked={settings.language === language.id}
          className={settings.language === language.id ? 'selected' : ''}
          onClick={() => onChange({ ...settings, language: language.id })}
        >{language.label}</button>)}
      </div>
    </section>
    <section className="settings-group" aria-labelledby="settings-view">
      <h3 id="settings-view">{t('Ansicht')}</h3>
      {PANELS.map(panel => <label key={panel.key} className="settings-toggle">
        <span><strong>{t(panel.label)}</strong><small>{t(panel.hint)}</small></span>
        <input
          type="checkbox"
          role="switch"
          checked={settings[panel.key]}
          onChange={event => onChange({ ...settings, [panel.key]: event.target.checked })}
        />
      </label>)}
      <button className="button small" onClick={onResetLayout}>{t('Fensteraufteilung zurücksetzen')}</button>
    </section>
    <section className="settings-group" aria-labelledby="settings-audio">
      <h3 id="settings-audio">{t('Wiedergabe')}</h3>
      <label className="settings-toggle">
        <span>
          <strong>{t('Änderungen von Agenten abspielen')}</strong>
          <small>{t('Spielt das geöffnete Asset ab, sobald ein Agent es ändert')}</small>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={settings.autoPlayAgentChanges}
          onChange={event => onChange({ ...settings, autoPlayAgentChanges: event.target.checked })}
        />
      </label>
      <label className="param-row settings-volume">
        <span>{t('Gesamtlautstärke')}</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={settings.volume}
          aria-valuetext={`${percent} %`}
          onChange={event => onChange({ ...settings, volume: Number(event.target.value) })}
        />
        <output>{percent} %</output>
      </label>
    </section>
    <p className="settings-note">{t('Einstellungen gelten für diesen Browser. Projekte und Assets bleiben unverändert.')}</p>
  </>;
}
