// The small dialogs of the shell. Each renders the content of a <Modal>; App owns which one is open.
import { useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode, RefObject } from 'react';
import type { AssetKind, PresetCatalog, ProfilePreset, Project, SfxCategory } from '../src/types';
import { KIND_ICONS } from './asset-info';
import { msg, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { profileSummary } from './ProjectBrowser';

interface ModalProps {
  /** Receives the dialog element; the shell traps the focus inside it. */
  modalRef: RefObject<HTMLElement | null>;
  labelledBy: string;
  className?: string;
  backdropClassName?: string;
  /** A click on the backdrop. */
  onDismiss(): void;
  children: ReactNode;
}

export function Modal({ modalRef, labelledBy, className = '', backdropClassName = '', onDismiss, children }: ModalProps) {
  const dismiss = (event: MouseEvent) => { if (event.target === event.currentTarget) onDismiss(); };
  return <div className={`modal-backdrop ${backdropClassName}`} onMouseDown={dismiss}>
    <section ref={modalRef} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={labelledBy}>{children}</section>
  </div>;
}

/** The equaliser mark and the word mark, as in the top bar. */
export function Brand({ id }: { id?: string }) {
  return <>
    <span className="brand-mark" aria-hidden="true"><i/><i/><i/><i/><i/></span>
    <span id={id}>sonator<span className="brand-dot">.</span></span>
  </>;
}

// Keys are written as one text per combination, so that each language orders and names them its own way.
const SHORTCUT_GROUPS: { title: string; rows: { label: string; keys: string[] }[] }[] = [
  {
    title: msg('Wiedergabe & Bearbeitung'),
    rows: [
      { label: msg('Abspielen / anhalten'), keys: [msg('Leertaste')] },
      { label: msg('Rückgängig'), keys: [msg('Strg Z')] },
      { label: msg('Wiederholen'), keys: [msg('Strg Umschalt Z')] },
      { label: msg('Kopieren / Ausschneiden / Einfügen'), keys: [msg('Strg C'), msg('Strg X'), msg('Strg V')] },
      { label: msg('Duplizieren'), keys: [msg('Strg D')] },
      { label: msg('Alles auswählen'), keys: [msg('Strg A')] },
      { label: msg('Auswahl löschen'), keys: [msg('Entf')] },
      { label: msg('Abbrechen / Versionsvorschau verlassen'), keys: [msg('Esc')] },
    ],
  },
  {
    title: msg('Ansicht & Fenster'),
    rows: [
      { label: msg('Vergrößern / verkleinern'), keys: ['+', '−'] },
      { label: msg('Einpassen'), keys: ['0'] },
      { label: msg('Exportieren'), keys: [msg('Strg E')] },
      { label: msg('Einstellungen'), keys: [msg('Strg ,')] },
      { label: msg('Bibliothek ein-/ausblenden'), keys: [msg('Strg B')] },
      { label: msg('Unteres Panel ein-/ausblenden'), keys: [msg('Strg J')] },
      { label: msg('Diese Übersicht'), keys: ['?'] },
    ],
  },
];

export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  const t = useT();
  return <>
    <div className="shortcuts-heading">
      <h2 id="shortcuts-title">{t('Tastenkürzel')}</h2>
      <IconButton icon="close" label={t('Tastenkürzel schließen')} autoFocus onClick={onClose}/>
    </div>
    <div className="shortcut-groups">
      {SHORTCUT_GROUPS.map(group => <section key={group.title}>
        <h3>{t(group.title)}</h3>
        <dl>
          {group.rows.map(row => <div key={row.label}>
            <dt>{t(row.label)}</dt>
            <dd>{row.keys.map((key, i) => <span key={key}>{i > 0 && ' / '}<kbd>{t(key)}</kbd></span>)}</dd>
          </div>)}
        </dl>
      </section>)}
    </div>
    <p>{t('Beim Schreiben und in Dialogen bleiben die Kürzel inaktiv. Wiedergabe, Auswahl und Zoom gehören zum geöffneten Editor. Auf dem Mac ersetzt ⌘ die Strg-Taste.')}</p>
  </>;
}

export function AboutDialog({ onClose }: { onClose(): void }) {
  const t = useT();
  return <>
    <div className="shortcuts-heading">
      <span className="brand about-brand"><Brand id="about-title"/></span>
      <IconButton icon="close" label={t('Info schließen')} autoFocus onClick={onClose}/>
    </div>
    <p>{t('Lokales Studio für Soundeffekte und Musik, für Menschen und KI-Agenten: Sounds bauen, Songs arrangieren und über MCP mit Claude, Codex oder Antigravity zusammenarbeiten.')}</p>
  </>;
}

interface DeleteDialogProps {
  target: 'asset' | 'project';
  name: string;
  busy: boolean;
  /** False when there is nothing to delete, or it is loading. */
  ready: boolean;
  error: string;
  onConfirm(): void;
  onClose(): void;
}

export function DeleteDialog({ target, name, busy, ready, error, onConfirm, onClose }: DeleteDialogProps) {
  const t = useT();
  return <>
    <h2 id="delete-title">{target === 'project' ? t('Projekt löschen?') : t('Asset löschen?')}</h2>
    <p>
      {target === 'project'
        ? t('„{name}“ und alle zugehörigen Assets, Revisionen und Aufträge werden endgültig gelöscht.', { name })
        : t('„{name}“ samt Revisionen und zugehörigen Aufträgen wird endgültig gelöscht. Varianten bleiben erhalten.', { name })}
    </p>
    <p>{t('Das lässt sich nicht rückgängig machen.')}</p>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="modal-actions">
      <button className="button" autoFocus onClick={onClose} disabled={busy}>{t('Abbrechen')}</button>
      <button className="button danger" disabled={busy || !ready} onClick={onConfirm}>
        <Icon name="trash" size={16}/>{busy ? t('Wird gelöscht …') : t('Endgültig löschen')}
      </button>
    </div>
  </>;
}

export const PROFILE_PRESETS: ProfilePreset[] = ['chiptune-8bit', 'chiptune-16bit', 'synthwave', 'lofi', 'techno', 'custom'];
export const SFX_CATEGORY_LABELS: Record<SfxCategory, string> = {
  coin: msg('Münze'),
  laser: 'Laser',
  explosion: 'Explosion',
  powerup: 'Power-up',
  hit: msg('Treffer'),
  jump: msg('Sprung'),
  blip: 'Blip',
  click: msg('Klick'),
  alarm: 'Alarm',
  footstep: msg('Schritte'),
  confirm: msg('Bestätigen'),
  cancel: msg('Abbrechen'),
  whoosh: 'Whoosh',
  creature: msg('Kreatur'),
  glitch: 'Glitch',
  jingle: 'Jingle',
  magic: msg('Magie'),
  impact: msg('Aufprall'),
  random: msg('Zufall'),
};

export type CreateRequest =
  | { dialog: 'project'; name: string; preset: ProfilePreset }
  | { dialog: 'asset'; name: string; kind: AssetKind; category?: SfxCategory; bpm?: number }
  | { dialog: 'variant'; name: string };

interface CreateDialogProps {
  dialog: CreateRequest['dialog'];
  presets: PresetCatalog | null;
  project: Project | undefined;
  initialName: string;
  initialKind: AssetKind;
  busy: boolean;
  error: string;
  onSubmit(request: CreateRequest): void;
  onClose(): void;
}

/** One form for a new project, a new asset or a variant of the open asset; mounted anew each time it opens. */
export function CreateDialog({ dialog, presets, project, initialName, initialKind, busy, error, onSubmit, onClose }: CreateDialogProps) {
  const t = useT();
  const profiles = presets ? Object.keys(presets.profiles) as ProfilePreset[] : PROFILE_PRESETS;
  const [name, setName] = useState(initialName);
  const [preset, setPreset] = useState<ProfilePreset>(profiles.includes('chiptune-16bit') ? 'chiptune-16bit' : profiles[0]);
  const [kind, setKind] = useState<AssetKind>(initialKind);
  const [category, setCategory] = useState<SfxCategory | ''>('');
  const [bpm, setBpm] = useState('');
  const categories = presets?.sfxCategories ?? [];
  const title = dialog === 'project' ? t('Projekt erstellen')
    : dialog === 'variant' ? t('Variante erstellen')
      : kind === 'sfx' ? t('Soundeffekt erstellen') : t('Song erstellen');
  const icon = dialog === 'project' ? 'folder' : dialog === 'variant' ? 'duplicate' : KIND_ICONS[kind];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    if (dialog === 'project') onSubmit({ dialog, name: trimmed, preset });
    else if (dialog === 'variant') onSubmit({ dialog, name: trimmed });
    else if (kind === 'sfx') onSubmit({ dialog, name: trimmed, kind, ...(category ? { category } : {}) });
    else onSubmit({ dialog, name: trimmed, kind, ...(Number(bpm) > 0 ? { bpm: Number(bpm) } : {}) });
  };
  return <>
    <div className="modal-heading">
      <span className="document-icon"><Icon name={icon} size={22}/></span>
      <IconButton icon="close" label={t('Dialog schließen')} disabled={busy} onClick={onClose}/>
    </div>
    <h2 id="dialog-title">{title}</h2>
    {dialog === 'variant' && <p>{t('Erstellt eine Kopie des aktuellen Assets.')}</p>}
    <form onSubmit={submit}>
      <label>
        {dialog === 'project' ? t('Projektname') : t('Assetname')}
        <input autoFocus value={name} onChange={event => setName(event.target.value)} maxLength={120} required disabled={busy}/>
      </label>
      {dialog === 'project' && <>
        <label>
          {t('Klangprofil')}
          <select value={preset} onChange={event => setPreset(event.target.value as ProfilePreset)} disabled={busy}>
            {profiles.map(id => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        {presets?.profiles[preset] && <p className="form-hint-muted">{profileSummary(presets.profiles[preset])}</p>}
      </>}
      {dialog === 'asset' && <>
        <div className="option-buttons" role="radiogroup" aria-label={t('Assetart')}>
          {(['sfx', 'music'] as const).map(value => <button
            type="button"
            key={value}
            role="radio"
            aria-checked={kind === value}
            className={kind === value ? 'selected' : ''}
            disabled={busy}
            onClick={() => setKind(value)}
          ><Icon name={KIND_ICONS[value]} size={15}/> {value === 'sfx' ? t('Soundeffekt') : t('Song')}</button>)}
        </div>
        {kind === 'sfx' && <>
          <label>
            {t('Ausgangspunkt')}
            <select value={category} onChange={event => setCategory(event.target.value as SfxCategory | '')} disabled={busy}>
              <option value="">{t('Eine leere Ebene')}</option>
              {categories.map(item => <option key={item.id} value={item.id}>{t(SFX_CATEGORY_LABELS[item.id] ?? item.id)}</option>)}
            </select>
          </label>
          <p className="form-hint-muted">
            {categories.find(item => item.id === category)?.description ?? t('Oder ein erzeugter Sound als Start, den du danach anpasst.')}
          </p>
        </>}
        {kind === 'music' && <>
          <label>
            {t('Tempo (BPM)')}
            <input
              type="number"
              min="20"
              max="400"
              step="1"
              value={bpm}
              placeholder={project ? String(project.profile.defaults.bpm) : undefined}
              onChange={event => setBpm(event.target.value)}
              disabled={busy}
            />
          </label>
          <p className="form-hint-muted">{t('Leer lassen für die Vorgabe des Klangprofils.')}</p>
        </>}
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button className="button" type="button" onClick={onClose} disabled={busy}>{t('Abbrechen')}</button>
        <button className="button primary" disabled={busy || !name.trim()} type="submit">
          <Icon name="plus" size={17}/>{busy ? t('Wird erstellt …') : title}
        </button>
      </div>
    </form>
  </>;
}
