import type { ReactNode } from 'react';
import type { AssetDetail, AudioDocument, EditScope, Operation, Patch, PresetCatalog, Project, SampleInfo } from '../src/types';
import type { Menu } from './MenuBar';
import type { Settings } from './settings';
import type { Shortcut } from './view-helpers';

/** Parts the shell renders and an editor places in its layout. */
export interface EditorSlots {
  /** `.editor-heading`: title and meta, variant and delete buttons, Export button. */
  heading: ReactNode;
  /** Error alert and the "viewing a past version" banner. */
  alerts: ReactNode;
  /** The history list (revisions) for the inspector. */
  history: ReactNode;
  /** Asset details (name and tags) and the project profile summary, as inspector sections. */
  details: ReactNode;
  /** Saving dot and state text for the left side of the status bar. */
  statusLeft: ReactNode;
}

/**
 * Handles a key command before the shell does and returns true when it did, e.g. `play-toggle`, `delete` or `zoom-in`.
 * The shell calls it only outside text fields and dialogs, and handles `undo`, `redo`, `export`, `settings`, the panel
 * toggles, `shortcuts` and `escape` (leave a past version) itself when the editor returns false.
 */
export type ShortcutHandler = (action: Shortcut, event: KeyboardEvent) => boolean;

/** All edits are allowed: what `apply` uses when an editor passes no scope. */
export const FULL_SCOPE: EditScope = {
  allowStructureChanges: true,
  allowInstrumentChanges: true,
  allowMixChanges: true,
  allowSongSettings: true,
};

export interface EditorProps<D extends AudioDocument = AudioDocument> {
  project: Project;
  presets: PresetCatalog | null;
  /** Head revision. */
  detail: AssetDetail;
  /** What to show: the viewed past revision or the head document. */
  document: D;
  /** The ID of the revision on screen: a past one or the head. */
  revisionId: string;
  /** The project's samples, for oscillators that play one. */
  samples: SampleInfo[];
  /** False while viewing a past revision or while a request is running. */
  editable: boolean;
  busy: boolean;
  /** Saves operations as one revision; resolves to true on success. The scope defaults to FULL_SCOPE. */
  apply(operations: Operation[], label: string, editScope?: EditScope): Promise<boolean>;
  /**
   * Lets the server measure and set levels as one revision with an undo step: normalize brings the master to the
   * project's loudness target, balance also sets the track volumes by role (songs only). Resolves to true on success.
   */
  adjustLevels(action: 'normalize' | 'balance'): Promise<boolean>;
  undo(): void;
  redo(): void;
  canUndo: boolean;
  canRedo: boolean;
  settings: Settings;
  /** Increments whenever another client (an agent) changed the open asset; editors use it for auto-play. */
  externalChange: number;
  /**
   * Extra menus between Edit and View, e.g. "Sound" or "Track"; a menu with the id `file`, `edit`, `view` or `help`
   * adds its items to that menu of the shell instead. Safe to call on every render: the shell keeps the latest
   * actions and re-renders only when labels, shortcuts or states change. Menus are removed with the editor.
   */
  setMenus(menus: Menu[]): void;
  /** Extra key commands; null removes the handler. Removed with the editor as well. */
  setShortcuts(handler: ShortcutHandler | null): void;
  /**
   * While true, a change by another client is not loaded yet, so a document does not change under a running
   * gesture such as dragging a note. Set it back to false when the gesture ends; the shell then catches up.
   */
  holdExternalChanges(active: boolean): void;
  /** Keeps a patch in the project's instrument bank under a name; resolves to true when it was saved. */
  saveInstrument(name: string, patch: Patch): Promise<boolean>;
  slots: EditorSlots;
}
