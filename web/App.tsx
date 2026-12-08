import { useCallback, useEffect, useRef, useState } from 'react';
import { useAgentPulse } from './agent-pulse';
import type { MidiImportReport } from '../src/midi-import';
import type {
  ApplyRequest, ApplyResult, Asset, AssetDetail, AssetKind, CreateAssetInput, EditScope, McpStatus, Operation, Patch, PresetCatalog, Project,
  Revision, RevisionSummary, SampleInfo, SoundProfile,
} from '../src/types';
import { api, projectExportUrl, readFileBase64, requestId } from './api';
import type { ApiError } from './api';
import { AboutDialog, Brand, CreateDialog, DeleteDialog, Modal, ShortcutsDialog } from './dialogs';
import type { CreateRequest } from './dialogs';
import { FULL_SCOPE } from './editor-types';
import type { EditorProps, EditorSlots, ShortcutHandler } from './editor-types';
import { ExportDialog } from './ExportDialog';
import type { ExportFormat } from './ExportDialog';
import { I18nContext, LANGUAGES, setActiveLanguage, t } from './i18n';
import { Icon, IconButton } from './icons';
import { Library } from './Library';
import type { KindFilter } from './Library';
import { McpDialog, mcpLabel } from './McpDialog';
import { MenuBar } from './MenuBar';
import type { Menu, MenuEntry } from './MenuBar';
import { MusicEditor } from './MusicEditor';
import { player } from './player';
import { ProfileDialog } from './ProfileDialog';
import { ProjectBrowser } from './ProjectBrowser';
import { SampleImportDialog, SamplesDialog } from './SampleDialogs';
import { decodePreparedSamples, fileStem, type PreparedSamples } from './sample-helpers';
import { serverEvents, type ServerEvent } from './server-events';
import { SettingsDialog } from './SettingsDialog';
import { loadSettings, resetPanelSizes, saveSettings } from './settings';
import type { Settings, ToggleSetting } from './settings';
import { SfxEditor } from './SfxEditor';
import { Alerts, AssetDetails, EditorHeading, EmptyEditor, HistoryList, ProfileSummary, StatusLeft } from './shell-parts';
import { resolveShortcut } from './view-helpers';

type Dialog = 'projects' | 'project' | 'asset' | 'variant' | 'delete-asset' | 'delete-project' | 'shortcuts' | 'mcp' | 'export' | 'settings'
  | 'about' | 'profile' | 'sample-import' | 'samples' | null;
/** What POST /api/assets/:id/normalize and /balance report about the level they set. */
interface LevelResult { revisionId: string; changed?: boolean; level: { gain: number; before: number | null; after: number | null; target: number; unit: string } }
/** Dialogs that only show or change interface state, so they stay available while a request runs. */
const PASSIVE_DIALOGS: Dialog[] = ['shortcuts', 'mcp', 'projects', 'settings', 'about'];
/** Dialogs about the open asset or project; they close when it goes away. */
const BOUND_DIALOGS: Dialog[] = ['delete-asset', 'delete-project', 'variant', 'export', 'profile'];

// Sliders and checkboxes take no text, so shortcuts keep working while one has the focus.
const TEXT_ENTRY = 'textarea, select, [contenteditable]:not([contenteditable="false"]), '
  + 'input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"])';
const PRESSABLE = 'button, a, summary, [role="button"], input[type="checkbox"], input[type="radio"]';
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], audio[controls]';

/** A function whose identity never changes and that always runs its latest version: safe to hand to editors and effects. */
function useLatest<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  const ref = useRef(handler);
  ref.current = handler;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** What the menu bar shows of the editor's menus; equal signatures need no new render. */
const menuSignature = (menus: Menu[]) => JSON.stringify(menus.map(menu => [
  menu.id, menu.label, menu.items.map(item => item === 'separator' ? 0 : [item.label, item.shortcut, item.disabled, item.checked]),
]));

/** Mounts the editor of the asset's kind and tells the shell when it goes away. */
function EditorHost({ props, onUnmount }: { props: EditorProps; onUnmount: () => void }) {
  useEffect(() => onUnmount, [onUnmount]);
  const { document } = props;
  const { kind } = props.detail.asset;
  if (kind === 'sfx' && document.kind === 'sfx') return <SfxEditor {...props} document={document}/>;
  if (kind === 'music' && document.kind === 'music') return <MusicEditor {...props} document={document}/>;
  return null;
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  setActiveLanguage(settings.language);
  const toggleSetting = (key: ToggleSetting) => setSettings(current => ({ ...current, [key]: !current[key] }));
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [assets, setAssets] = useState<Asset[]>([]);
  const [detail, setDetail] = useState<AssetDetail | null>(null);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<KindFilter>('');
  const [revisions, setRevisions] = useState<RevisionSummary[]>([]);
  const [viewRevision, setViewRevision] = useState<Revision | null>(null);
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [booted, setBooted] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [presets, setPresets] = useState<PresetCatalog | null>(null);
  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null);
  // The status mark pulses while an agent's request runs and for a moment after it.
  const mcpPulse = useAgentPulse(mcpStatus);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [mcpError, setMcpError] = useState('');
  const [createName, setCreateName] = useState('');
  const [createKind, setCreateKind] = useState<AssetKind>('sfx');
  const [exportFormat, setExportFormat] = useState<ExportFormat | undefined>();
  const [externalChange, setExternalChange] = useState(0);
  const [, setEditorMenuSignature] = useState('');
  const [samples, setSamples] = useState<SampleInfo[]>([]);
  // The import opened from the samples dialog returns to it.
  const [sampleImportReturn, setSampleImportReturn] = useState(false);

  const modalRef = useRef<HTMLElement>(null);
  const projectFileRef = useRef<HTMLInputElement>(null);
  const midiFileRef = useRef<HTMLInputElement>(null);
  const samplesLoad = useRef({ loading: false, again: false, list: '' });
  const modalTriggerRef = useRef<HTMLElement | null>(null);
  const noticeTimer = useRef(0);
  // Mirrors of state for callbacks that outlive a render, and counters that tell a current response from a stale one.
  const busyRef = useRef(false);
  const loadingRef = useRef(loading);
  const detailRef = useRef(detail);
  const projectIdRef = useRef(projectId);
  const dialogRef = useRef(dialog);
  const assetLoadId = useRef(0);
  const assetListRequestId = useRef(0);
  const historyRequestId = useRef(0);
  const attemptedAutoOpen = useRef('');
  const openingAssetId = useRef('');
  // What the open editor registered.
  const editorMenus = useRef<Menu[]>([]);
  const shortcutHandler = useRef<ShortcutHandler | null>(null);
  const holdRef = useRef(false);
  detailRef.current = detail;
  busyRef.current = busy;
  loadingRef.current = loading;
  projectIdRef.current = projectId;
  dialogRef.current = dialog;

  const project = projects.find(item => item.id === projectId);
  const viewingPast = !!viewRevision && viewRevision.id !== detail?.asset.headRevisionId;
  const ready = !busy && !loading;
  const editable = !!detail && ready && !viewingPast;
  const canUndo = undoStack.length > 0 && ready && !viewingPast;
  const canRedo = redoStack.length > 0 && ready && !viewingPast;

  const flash = useCallback((message: string) => {
    window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 4500);
  }, []);

  /** Renames the open project or replaces its sound profile; resolves to an error message, or null on success. */
  const saveProject = async (changes: { name?: string; profile?: SoundProfile }): Promise<string | null> => {
    const current = projects.find(item => item.id === projectIdRef.current);
    if (!current) return t('Kein Projekt geöffnet.');
    try {
      const updated = await api<Project>(`/projects/${current.id}`, changes, 'PATCH');
      setProjects(list => list.map(item => item.id === updated.id ? updated : item));
      return null;
    } catch (e) { return (e as Error).message; }
  };
  /** Keeps a patch in the project's instrument bank, replacing one of the same name. */
  const saveInstrument = useLatest(async (name: string, patch: Patch): Promise<boolean> => {
    const current = projects.find(item => item.id === projectIdRef.current);
    if (!current) return false;
    const bank = [...current.profile.bank.filter(entry => entry.name !== name), { name, patch }];
    const problem = await saveProject({ profile: { ...current.profile, bank } });
    if (problem) { setError(problem); return false; }
    flash(t('Instrument {name} im Projekt gespeichert', { name }));
    return true;
  });

  // -------------------------------------------------------------------------------------------------------------------
  // Loading projects, assets and revisions
  // -------------------------------------------------------------------------------------------------------------------

  const clearEditor = useCallback(() => {
    ++assetLoadId.current;
    ++historyRequestId.current;
    detailRef.current = null;
    loadingRef.current = false;
    openingAssetId.current = '';
    setDetail(null);
    setViewRevision(null);
    setRevisions([]);
    setUndoStack([]);
    setRedoStack([]);
    setLoading(false);
    setDialog(current => BOUND_DIALOGS.includes(current) ? null : current);
  }, []);

  const loadAssets = useCallback(async () => {
    const serial = ++assetListRequestId.current;
    if (!projectId) { setAssets([]); return; }
    const current = () => projectId === projectIdRef.current && serial === assetListRequestId.current;
    try {
      const kind = kindFilter ? `&kind=${kindFilter}` : '';
      const next = await api<Asset[]>(`/assets?projectId=${encodeURIComponent(projectId)}&q=${encodeURIComponent(search)}${kind}`);
      if (current()) setAssets(next);
    } catch (e) {
      if (current()) setError((e as Error).message);
    }
  }, [projectId, search, kindFilter]);
  const reloadAssets = useLatest(loadAssets);

  const loadHistory = useCallback(async (id: string) => {
    const serial = ++historyRequestId.current;
    const assetLoad = assetLoadId.current;
    const relevant = () => serial === historyRequestId.current && assetLoad === assetLoadId.current && id === detailRef.current?.asset.id;
    try {
      const next = await api<RevisionSummary[]>(`/assets/${id}/revisions?summary=true`);
      if (relevant()) setRevisions(next);
    } catch (e) {
      if (relevant()) setError((e as Error).message);
    }
  }, []);

  /**
   * The project's samples: the list for the dialogs and patch editors, and their audio for the render worker. The
   * audio is large, so it is fetched again only when a sample or its settings changed. Calls during a load run once after it.
   */
  const loadSamples = useLatest(async () => {
    const state = samplesLoad.current;
    if (state.loading) { state.again = true; return; }
    const id = projectIdRef.current;
    if (!id) return;
    state.loading = true;
    try {
      const list = await api<SampleInfo[]>(`/projects/${id}/samples`);
      if (id !== projectIdRef.current) { state.again = true; return; }
      setSamples(list);
      const key = `${id}:${JSON.stringify(list)}`;
      if (key !== state.list) {
        const prepared = await api<PreparedSamples>(`/projects/${id}/samples/prepared`);
        if (id !== projectIdRef.current) { state.again = true; return; }
        player.setSamples(prepared.signature, decodePreparedSamples(prepared));
        state.list = key;
      }
    } catch { /* The samples stay as they are; the next change or reconnect loads them again. */ }
    finally {
      state.loading = false;
      if (state.again) { state.again = false; void loadSamples(); }
    }
  });

  /** Shows a head revision. A fresh asset also forgets the history list of the one before. */
  const installDetail = useCallback((next: AssetDetail, fresh = false) => {
    detailRef.current = next;
    setDetail(next);
    setViewRevision(null);
    if (fresh) setRevisions([]);
  }, []);

  const openAsset = useCallback(async (id: string) => {
    if (busyRef.current) return;
    const serial = ++assetLoadId.current;
    openingAssetId.current = id;
    loadingRef.current = true;
    setLoading(true);
    setError('');
    setRevisions([]);
    setViewRevision(null);
    setUndoStack([]);
    setRedoStack([]);
    try {
      const next = await api<AssetDetail>(`/assets/${id}`);
      if (serial === assetLoadId.current && next.asset.projectId === projectIdRef.current) {
        installDetail(next, true);
        await loadHistory(id);
      }
    } catch (e) {
      if (serial === assetLoadId.current) setError((e as Error).message);
    } finally {
      if (serial === assetLoadId.current) { openingAssetId.current = ''; loadingRef.current = false; setLoading(false); }
    }
  }, [installDetail, loadHistory]);

  const openRevision = async (revisionId: string) => {
    const current = detailRef.current;
    if (!current || busyRef.current || loadingRef.current) return;
    if (revisionId === current.asset.headRevisionId) { setViewRevision(null); return; }
    const serial = ++assetLoadId.current;
    loadingRef.current = true;
    setLoading(true);
    setError('');
    try {
      const revision = await api<Revision>(`/assets/${current.asset.id}/revisions/${revisionId}`);
      if (serial === assetLoadId.current && current.asset.id === detailRef.current?.asset.id) setViewRevision(revision);
    } catch (e) {
      if (serial === assetLoadId.current) setError((e as Error).message);
    } finally {
      if (serial === assetLoadId.current) { loadingRef.current = false; setLoading(false); }
    }
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([api<Project[]>('/projects'), api<PresetCatalog>('/presets')])
      .then(([list, catalog]) => {
        if (cancelled) return;
        const requested = new URLSearchParams(window.location.search).get('project');
        setProjects(list);
        setPresets(catalog);
        setProjectId(list.find(item => item.id === requested)?.id ?? list[0]?.id ?? '');
      })
      .catch(e => { if (!cancelled) setError((e as Error).message); })
      .finally(() => { if (!cancelled) { setLoading(false); setBooted(true); } });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => { void loadAssets(); }, [loadAssets]);
  useEffect(() => { attemptedAutoOpen.current = ''; setAssets([]); clearEditor(); }, [projectId, clearEditor]);
  useEffect(() => { setSamples([]); void loadSamples(); }, [projectId, loadSamples]);
  // A project opens with its first asset.
  useEffect(() => {
    const first = assets[0];
    if (detail || !first || first.projectId !== projectId || loading || busy || attemptedAutoOpen.current === first.id) return;
    attemptedAutoOpen.current = first.id;
    void openAsset(first.id);
  }, [assets, projectId, detail, loading, busy, openAsset]);
  useEffect(() => { saveSettings(settings); window.document.documentElement.lang = settings.language; }, [settings]);

  // -------------------------------------------------------------------------------------------------------------------
  // Live updates: events carry IDs only, the editor fetches what changed
  // -------------------------------------------------------------------------------------------------------------------

  useEffect(() => {
    let disposed = false;
    let pending = false;
    let refreshing = false;
    const idle = () => !busyRef.current && !loadingRef.current && !holdRef.current;
    const refresh = async () => {
      const current = detailRef.current;
      if (disposed || !pending || refreshing || !current || !idle()) return;
      pending = false;
      refreshing = true;
      const assetLoad = assetLoadId.current;
      try {
        const next = await api<AssetDetail>(`/assets/${current.asset.id}`);
        const shown = detailRef.current;
        if (disposed || assetLoad !== assetLoadId.current || next.asset.id !== shown?.asset.id) return;
        // Something happened here in the meantime: look again when it is done.
        if (!idle() || current.asset.headRevisionId !== shown.asset.headRevisionId) { pending = true; return; }
        if (next.asset.headRevisionId !== current.asset.headRevisionId) {
          installDetail(next);
          setUndoStack([]);
          setRedoStack([]);
          setExternalChange(count => count + 1);
          flash(t('Asset extern aktualisiert'));
          void loadHistory(next.asset.id);
        } else if (next.asset.updatedAt !== current.asset.updatedAt) {
          // Renamed or tagged elsewhere: the document, the undo steps and a viewed version stay.
          const renamed = { ...shown, asset: next.asset };
          detailRef.current = renamed;
          setDetail(renamed);
        }
      } catch (e) {
        if ((e as ApiError).status === 404 && assetLoad === assetLoadId.current && current.asset.id === detailRef.current?.asset.id) {
          clearEditor();
          void reloadAssets();
        }
      } finally { refreshing = false; }
    };
    const refreshProjects = () => void api<Project[]>('/projects').then(list => {
      if (disposed) return;
      setProjects(list);
      if (!list.some(item => item.id === projectIdRef.current)) setProjectId(list[0]?.id ?? '');
    }).catch(() => {});
    const events = new EventSource('/api/events');
    events.onopen = () => {
      setConnected(true);
      pending = true;
      refreshProjects();
      void reloadAssets();
      void refresh();
      void loadSamples();
      serverEvents.emit({ type: 'reconnected' });
      void api<McpStatus>('/mcp/status').then(status => { if (!disposed) setMcpStatus(status); }).catch(() => {});
    };
    events.onerror = () => setConnected(false);
    events.onmessage = event => {
      try {
        const change = JSON.parse(event.data) as ServerEvent & { status?: McpStatus };
        if (change.type === 'mcp') { if (change.status) setMcpStatus(change.status); return; }
        serverEvents.emit(change);
        // Listening notes and saved idioms change no asset; their panels fetch them. Samples change how patches sound.
        if (change.type === 'feedback' || change.type === 'idiom') return;
        if (change.type === 'sample') { if (change.projectId === projectIdRef.current) void loadSamples(); return; }
        if (change.type === 'project-deleted') {
          refreshProjects();
          if (change.projectId === projectIdRef.current) { pending = false; ++assetListRequestId.current; setAssets([]); clearEditor(); }
          return;
        }
        if (change.type === 'asset-deleted') {
          if (change.assetId === detailRef.current?.asset.id || change.assetId === openingAssetId.current) { pending = false; clearEditor(); }
          if (change.projectId === projectIdRef.current) {
            ++assetListRequestId.current;
            setAssets(list => list.filter(item => item.id !== change.assetId));
            void reloadAssets();
          }
          return;
        }
        if (change.type === 'project') refreshProjects();
        if (change.projectId === projectIdRef.current || !change.projectId) void reloadAssets();
        if (change.assetId && change.assetId === detailRef.current?.asset.id) { pending = true; void refresh(); }
      } catch { /* Ignore malformed events. */ }
    };
    // Deferred events survive a save or a gesture; no requests are made while idle.
    const deferred = window.setInterval(() => void refresh(), 500);
    return () => { disposed = true; window.clearInterval(deferred); events.close(); };
  }, [reloadAssets, installDetail, loadHistory, clearEditor, flash, loadSamples]);

  const controlMcp = async (action: 'start' | 'stop') => {
    if (mcpBusy || !connected) return;
    setMcpBusy(true);
    setMcpError('');
    try { setMcpStatus(await api<McpStatus>(`/mcp/${action}`, undefined, 'POST')); }
    catch (e) { setMcpError((e as Error).message); }
    finally { setMcpBusy(false); }
  };

  // -------------------------------------------------------------------------------------------------------------------
  // Editing: every change is a new revision on the server; undo and redo restore earlier ones
  // -------------------------------------------------------------------------------------------------------------------

  /** After a failed write: if the asset moved on meanwhile, show its current state and say so. */
  const recover = async (before: AssetDetail, assetLoad: number, message: string) => {
    try {
      const current = await api<AssetDetail>(`/assets/${before.asset.id}`);
      if (assetLoad !== assetLoadId.current || current.asset.headRevisionId === before.asset.headRevisionId) return;
      installDetail(current);
      setUndoStack([]);
      setRedoStack([]);
      setError(message);
      void loadHistory(before.asset.id);
    } catch { /* Preserve the last saved document if the service is offline. */ }
  };

  const apply = useLatest(async (operations: Operation[], label: string, editScope?: EditScope): Promise<boolean> => {
    const before = detailRef.current;
    if (!before || busyRef.current || loadingRef.current || viewingPast || !operations.length) return false;
    const assetLoad = assetLoadId.current;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const request: ApplyRequest = {
        expectedRevision: before.asset.headRevisionId,
        requestId: requestId(),
        actor: 'human',
        label,
        editScope: editScope ?? FULL_SCOPE,
        operations,
      };
      const result = await api<ApplyResult>(`/assets/${before.asset.id}/operations`, request);
      if (assetLoad !== assetLoadId.current) return false;
      setUndoStack(stack => [...stack, before.asset.headRevisionId]);
      setRedoStack([]);
      installDetail({ asset: result.asset, revision: result.revision });
      void loadAssets();
      void loadHistory(before.asset.id);
      return true;
    } catch (e) {
      if (assetLoad !== assetLoadId.current) return false;
      setError((e as Error).message);
      await recover(
        before, assetLoad,
        t('Das Asset wurde während der Anfrage geändert. Der aktuelle Stand ist geladen. Prüfe ihn, bevor du die Änderung wiederholst.'),
      );
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  });

  const restore = async (revisionId: string, direction?: 'undo' | 'redo') => {
    const before = detailRef.current;
    if (!before || busyRef.current || loadingRef.current) return;
    const assetLoad = assetLoadId.current;
    const oldId = before.asset.headRevisionId;
    busyRef.current = true;
    setBusy(true);
    try {
      const label = direction === 'undo' ? t('Rückgängig') : direction === 'redo' ? t('Wiederholen') : t('Version wiederhergestellt');
      const request = { revisionId, expectedRevision: oldId, requestId: requestId(), label };
      const next = await api<AssetDetail>(`/assets/${before.asset.id}/restore`, request);
      if (assetLoad !== assetLoadId.current) return;
      if (direction === 'undo') { setUndoStack(stack => stack.slice(0, -1)); setRedoStack(stack => [...stack, oldId]); }
      else if (direction === 'redo') { setRedoStack(stack => stack.slice(0, -1)); setUndoStack(stack => [...stack, oldId]); }
      else { setUndoStack(stack => [...stack, oldId]); setRedoStack([]); }
      installDetail(next);
      void loadAssets();
      void loadHistory(next.asset.id);
    } catch (e) {
      if (assetLoad !== assetLoadId.current) return;
      setError((e as Error).message);
      await recover(
        before, assetLoad,
        t('Das Asset wurde während der Anfrage geändert. Der aktuelle Stand ist geladen. Prüfe diese Version vor einer erneuten Wiederherstellung.'),
      );
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const undo = useLatest(() => { const id = undoStack.at(-1); if (id && !viewingPast) void restore(id, 'undo'); });
  const redo = useLatest(() => { const id = redoStack.at(-1); if (id && !viewingPast) void restore(id, 'redo'); });

  /** The server measures the render and sets the levels as one revision; undo returns to the levels before. */
  const adjustLevels = useLatest(async (action: 'normalize' | 'balance'): Promise<boolean> => {
    const before = detailRef.current;
    if (!before || busyRef.current || loadingRef.current || viewingPast) return false;
    const assetLoad = assetLoadId.current;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const { level, changed } = await api<LevelResult>(`/assets/${before.asset.id}/${action}`, { expectedRevision: before.asset.headRevisionId, requestId: requestId() });
      // Already on target: the server made no revision, so there is nothing to load or undo.
      if (changed === false) {
        if (assetLoad === assetLoadId.current) flash(t('Der Pegel stimmt schon ({after} {unit}), nichts geändert.', { after: level.after ?? '–', unit: level.unit }));
        return assetLoad === assetLoadId.current;
      }
      // The reply is compact; the new head comes with its document.
      const next = await api<AssetDetail>(`/assets/${before.asset.id}`);
      if (assetLoad !== assetLoadId.current) return false;
      setUndoStack(stack => [...stack, before.asset.headRevisionId]);
      setRedoStack([]);
      installDetail(next);
      void loadAssets();
      void loadHistory(before.asset.id);
      const values = { before: level.before ?? '–', after: level.after ?? '–', unit: level.unit };
      flash(action === 'balance' ? t('Mix ausbalanciert, Lautheit {after} {unit}', values) : t('Pegel angeglichen: {before} → {after} {unit}', values));
      return true;
    } catch (e) {
      if (assetLoad !== assetLoadId.current) return false;
      setError((e as Error).message);
      await recover(
        before, assetLoad,
        t('Das Asset wurde während der Anfrage geändert. Der aktuelle Stand ist geladen. Prüfe ihn, bevor du die Änderung wiederholst.'),
      );
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  });

  /** Name and tags belong to the asset, not to a revision: no undo step, no history entry. */
  const updateAsset = async (changes: { name?: string; tags?: string[] }) => {
    const before = detailRef.current;
    if (!before || busyRef.current || loadingRef.current) return;
    const assetLoad = assetLoadId.current;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const asset = await api<Asset>(`/assets/${before.asset.id}`, changes, 'PATCH');
      const shown = detailRef.current;
      if (assetLoad !== assetLoadId.current || shown?.asset.id !== asset.id) return;
      const next = { ...shown, asset };
      detailRef.current = next;
      setDetail(next);
      void loadAssets();
    } catch (e) {
      if (assetLoad === assetLoadId.current) setError((e as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  // -------------------------------------------------------------------------------------------------------------------
  // Dialogs
  // -------------------------------------------------------------------------------------------------------------------

  const showDialog = (kind: Exclude<Dialog, null>) => {
    if (!PASSIVE_DIALOGS.includes(kind) && (busyRef.current || loadingRef.current)) return;
    if (!dialogRef.current) {
      const active = window.document.activeElement;
      const page = active === window.document.body || active === window.document.documentElement;
      modalTriggerRef.current = active instanceof HTMLElement && !page ? active : null;
    }
    setDialog(kind);
  };
  const closeDialog = () => setDialog(null);
  const closeUnlessBusy = () => { if (!busy) setDialog(null); };
  const openCreate = (kind: 'project' | 'asset' | 'variant', assetKind: AssetKind = 'sfx') => {
    setError('');
    setCreateName(kind === 'variant' ? t('{name} · Variante', { name: detail?.asset.name ?? 'Asset' }) : '');
    setCreateKind(assetKind);
    showDialog(kind);
  };
  const openDelete = (kind: 'delete-asset' | 'delete-project') => { setError(''); showDialog(kind); };
  const openExport = (format?: ExportFormat) => {
    if (!detailRef.current) return;
    setExportFormat(format);
    showDialog('export');
  };

  const submitCreate = async (request: CreateRequest) => {
    if (busyRef.current || loadingRef.current) return;
    const assetLoad = assetLoadId.current;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      if (request.dialog === 'project') {
        const next = await api<Project>('/projects', { name: request.name, preset: request.preset });
        setProjects(list => [...list.filter(item => item.id !== next.id), next]);
        setProjectId(next.id);
      } else {
        const source = detailRef.current;
        if (request.dialog === 'variant' && !source) return;
        const input: CreateAssetInput | null = request.dialog === 'asset'
          ? { projectId: projectIdRef.current, name: request.name, kind: request.kind, category: request.category, bpm: request.bpm }
          : null;
        const next = input
          ? await api<AssetDetail>('/assets', input)
          : await api<AssetDetail>(`/assets/${source!.asset.id}/variant`, { name: request.name });
        if (assetLoad !== assetLoadId.current || next.asset.projectId !== projectIdRef.current) return;
        installDetail(next, true);
        setUndoStack([]);
        setRedoStack([]);
        // Changing the filter reloads the list; otherwise reload it here.
        if (kindFilter && kindFilter !== next.asset.kind) setKindFilter('');
        else void loadAssets();
        void loadHistory(next.asset.id);
      }
      setDialog(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const deleteCurrent = async () => {
    if (busyRef.current || loadingRef.current) return;
    const asset = detailRef.current?.asset;
    const deletingProject = dialog === 'delete-project';
    if (deletingProject ? !project : !asset) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      if (deletingProject) {
        await api(`/projects/${project!.id}`, undefined, 'DELETE');
        ++assetListRequestId.current;
        setAssets([]);
        clearEditor();
        setProjects(list => list.filter(item => item.id !== project!.id));
        setProjectId(projects.find(item => item.id !== project!.id)?.id ?? '');
        flash(t('Projekt gelöscht'));
      } else {
        await api(`/assets/${asset!.id}`, undefined, 'DELETE');
        if (detailRef.current?.asset.id === asset!.id) clearEditor();
        setAssets(list => list.filter(item => item.id !== asset!.id));
        void loadAssets();
        flash(t('Asset gelöscht'));
      }
      setDialog(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** A MIDI file becomes a new song of the open project, which then opens. */
  const importMidi = async (file?: File) => {
    const target = projectIdRef.current;
    if (!file || !target || busyRef.current || loadingRef.current) return;
    const assetLoad = assetLoadId.current;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const data = await readFileBase64(file);
      const { import: report, ...next } = await api<AssetDetail & { import: MidiImportReport }>(`/projects/${target}/import-midi`, {
        name: (fileStem(file.name) || 'MIDI').slice(0, 160), data,
      });
      if (assetLoad !== assetLoadId.current || next.asset.projectId !== projectIdRef.current) return;
      installDetail(next, true);
      setUndoStack([]);
      setRedoStack([]);
      if (kindFilter && kindFilter !== next.asset.kind) setKindFilter('');
      else void loadAssets();
      void loadHistory(next.asset.id);
      const summary = t('MIDI importiert: {tracks} Spuren, {bars} Takte, {key}', { tracks: report.tracks.length, bars: report.bars, key: report.key });
      const notes = [
        report.tempoChanges.length > 1 ? t('{count} Tempi, übernommen {bpm} BPM', { count: report.tempoChanges.length, bpm: report.bpm }) : '',
        report.meterChanges.length > 1 || report.meterSubstitution ? t('Taktart {meter} übernommen', { meter: report.timeSignature.join('/') }) : '',
        report.pickupShift ? t('Auftakt auf einen vollen Takt verschoben') : '',
        report.quantizedNotes ? t('{count} Noten aufs Raster gerückt', { count: report.quantizedNotes }) : '',
        report.droppedNotes ? t('{count} Noten ausgelassen', { count: report.droppedNotes }) : '',
      ].filter(Boolean);
      flash([summary, ...notes].join(' · '));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      if (midiFileRef.current) midiFileRef.current.value = '';
    }
  };
  const openSampleImport = (fromList: boolean) => { setSampleImportReturn(fromList); showDialog('sample-import'); };

  const importProject = async (file?: File) => {
    if (!file || busyRef.current || loadingRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await api<Project>('/projects/import', { project: JSON.parse(await file.text()) });
      setProjects(list => [...list.filter(item => item.id !== next.id), next]);
      setProjectId(next.id);
      flash(t('Projekt importiert'));
    } catch (e) {
      setError(e instanceof SyntaxError ? t('Die Datei ist keine gültige Projektdatei.') : (e as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
      if (projectFileRef.current) projectFileRef.current.value = '';
    }
  };

  // Focus stays inside an open dialog and returns to where it came from.
  useEffect(() => {
    if (!dialog) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (PASSIVE_DIALOGS.includes(dialog) || !busyRef.current)) { event.preventDefault(); setDialog(null); }
      if (event.key !== 'Tab' || !modalRef.current) return;
      const fields = [...modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const active = window.document.activeElement as HTMLElement;
      if (!fields.includes(active)) { event.preventDefault(); (event.shiftKey ? fields.at(-1) : fields[0])?.focus(); }
      else if (event.shiftKey && active === fields[0]) { event.preventDefault(); fields.at(-1)?.focus(); }
      else if (!event.shiftKey && active === fields.at(-1)) { event.preventDefault(); fields[0]?.focus(); }
    };
    window.addEventListener('keydown', keydown);
    return () => {
      window.removeEventListener('keydown', keydown);
      if (dialogRef.current) return;
      const trigger = modalTriggerRef.current;
      (trigger?.isConnected ? trigger : window.document.querySelector<HTMLElement>('.stage'))?.focus({ preventScroll: true });
      modalTriggerRef.current = null;
    };
  }, [dialog]);

  // -------------------------------------------------------------------------------------------------------------------
  // What the open editor registers
  // -------------------------------------------------------------------------------------------------------------------

  const setMenus = useCallback((menus: Menu[]) => {
    editorMenus.current = menus;
    setEditorMenuSignature(menuSignature(menus));
  }, []);
  const setShortcuts = useCallback((handler: ShortcutHandler | null) => { shortcutHandler.current = handler; }, []);
  const holdExternalChanges = useCallback((active: boolean) => { holdRef.current = active; }, []);
  const releaseEditor = useCallback(() => {
    editorMenus.current = [];
    shortcutHandler.current = null;
    holdRef.current = false;
    setEditorMenuSignature('');
  }, []);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const action = resolveShortcut(event, !!target?.closest(TEXT_ENTRY) || !!dialog);
      if (!action) return;
      // Space keeps pressing the focused button, link or checkbox.
      if (action === 'play-toggle' && target?.closest(PRESSABLE)) return;
      // Selected page text keeps the browser's own copy.
      if ((action === 'copy' || action === 'cut') && window.getSelection()?.toString()) return;
      if (detailRef.current && shortcutHandler.current?.(action, event)) { event.preventDefault(); return; }
      // Without an editor that takes them, the clipboard keys stay with the browser.
      if (action === 'copy' || action === 'cut' || action === 'paste' || action === 'select-all') return;
      event.preventDefault();
      switch (action) {
        case 'undo': undo(); break;
        case 'redo': redo(); break;
        case 'export': openExport(); break;
        case 'settings': showDialog('settings'); break;
        case 'toggle-library': toggleSetting('showLibrary'); break;
        case 'toggle-panel': toggleSetting('showEditorPanel'); break;
        case 'shortcuts': showDialog('shortcuts'); break;
        case 'escape': setViewRevision(null); break;
        default: break; // Playback, selection and zoom belong to the editors.
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  // -------------------------------------------------------------------------------------------------------------------
  // Menus: the commands of the toolbars, panels and shortcuts in one place, like a desktop editor
  // -------------------------------------------------------------------------------------------------------------------

  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const keys = (key: string, shift = false) => mac
    ? `${shift ? '⇧' : ''}⌘${key}`
    : `${t('Strg')}+${shift ? `${t('Umschalt')}+` : ''}${key}`;
  // The menu bar may hold an older render of the editor's menus; its entries always run the latest action.
  const editorEntries = (menu: Menu, menuIndex: number): MenuEntry[] => menu.items.map((item, itemIndex) => item === 'separator' ? item : {
    ...item,
    action: () => {
      const latest = editorMenus.current[menuIndex]?.items[itemIndex];
      if (latest && latest !== 'separator') latest.action();
    },
  });
  const fromEditor = detail ? editorMenus.current.map((menu, index) => ({ ...menu, items: editorEntries(menu, index) })) : [];
  const exportProject = () => { if (project) window.location.assign(projectExportUrl(project.id)); };
  const shellMenus: Menu[] = [
    { id: 'file', label: t('Datei'), items: [
      { label: t('Neues Projekt …'), disabled: busy, action: () => openCreate('project') },
      { label: t('Neuer Soundeffekt …'), disabled: !project || busy, action: () => openCreate('asset', 'sfx') },
      { label: t('Neuer Song …'), disabled: !project || busy, action: () => openCreate('asset', 'music') },
      { label: t('Variante erstellen …'), disabled: !detail || !ready, action: () => openCreate('variant') },
      'separator',
      { label: t('MIDI importieren …'), disabled: !project || busy, action: () => midiFileRef.current?.click() },
      { label: t('Sample importieren …'), disabled: !project || busy, action: () => openSampleImport(false) },
      { label: t('Samples …'), disabled: !project || busy, action: () => showDialog('samples') },
      'separator',
      { label: t('Projekte …'), action: () => showDialog('projects') },
      { label: t('Projekt importieren …'), disabled: busy, action: () => projectFileRef.current?.click() },
      { label: t('Projekt exportieren'), disabled: !project, action: exportProject },
      { label: t('Klangprofil …'), disabled: !project || busy, action: () => showDialog('profile') },
      'separator',
      { label: t('Exportieren …'), shortcut: keys('E'), disabled: !detail, action: () => openExport() },
      { label: t('Asset löschen …'), disabled: !detail || !ready, action: () => openDelete('delete-asset') },
      'separator',
      { label: t('Einstellungen …'), shortcut: keys(','), action: () => showDialog('settings') },
    ] },
    { id: 'edit', label: t('Bearbeiten'), items: [
      { label: t('Rückgängig'), shortcut: keys('Z'), disabled: !canUndo, action: undo },
      { label: t('Wiederholen'), shortcut: keys('Z', true), disabled: !canRedo, action: redo },
    ] },
    { id: 'view', label: t('Ansicht'), items: [
      { label: t('Assetbibliothek'), shortcut: keys('B'), checked: settings.showLibrary, action: () => toggleSetting('showLibrary') },
      { label: t('Eigenschaften'), checked: settings.showInspector, action: () => toggleSetting('showInspector') },
      { label: t('Unteres Panel'), shortcut: keys('J'), checked: settings.showEditorPanel, action: () => toggleSetting('showEditorPanel') },
      'separator',
      { label: t('Fensteraufteilung zurücksetzen'), action: resetPanelSizes },
      'separator',
      ...LANGUAGES.map(language => ({
        label: language.label,
        checked: settings.language === language.id,
        action: () => setSettings(current => ({ ...current, language: language.id })),
      })),
    ] },
    { id: 'help', label: t('Hilfe'), items: [
      { label: t('Tastenkürzel'), shortcut: '?', action: () => showDialog('shortcuts') },
      { label: t('MCP-Server …'), action: () => showDialog('mcp') },
      'separator',
      { label: t('Über Sonator'), action: () => showDialog('about') },
    ] },
  ];
  // An editor menu with the id of a shell menu extends it; the others sit between Edit and View.
  const menus: Menu[] = shellMenus.flatMap(menu => {
    const extra = fromEditor.filter(item => item.id === menu.id).flatMap(item => ['separator' as const, ...item.items]);
    const merged = { ...menu, items: [...menu.items, ...extra] };
    return menu.id === 'edit' ? [merged, ...fromEditor.filter(item => !shellMenus.some(own => own.id === item.id))] : [merged];
  });

  // -------------------------------------------------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------------------------------------------------

  const alerts = <Alerts
    error={error}
    past={viewingPast ? viewRevision : null}
    ready={ready}
    onDismissError={() => setError('')}
    onLeavePast={() => setViewRevision(null)}
    onRestore={id => void restore(id)}
  />;
  let editorProps: EditorProps | null = null;
  if (detail && project) {
    const slots: EditorSlots = {
      heading: <EditorHeading
        detail={detail}
        project={project}
        ready={ready}
        onDelete={() => openDelete('delete-asset')}
        onVariant={() => openCreate('variant')}
        onExport={() => openExport()}
      />,
      alerts,
      history: <HistoryList
        revisions={revisions}
        headId={detail.asset.headRevisionId}
        shownId={viewRevision?.id ?? detail.asset.headRevisionId}
        ready={ready}
        onOpen={id => void openRevision(id)}
      />,
      details: <>
        <AssetDetails
          detail={detail}
          validation={viewRevision?.validation ?? detail.revision.validation}
          ready={ready}
          onUpdate={changes => void updateAsset(changes)}
          onExport={() => openExport()}
        />
        <ProfileSummary project={project} onEdit={() => showDialog('profile')}/>
      </>,
      statusLeft: <StatusLeft busy={busy} loading={loading} past={viewingPast} connected={connected}/>,
    };
    editorProps = {
      project, presets, detail,
      document: viewRevision?.document ?? detail.revision.document,
      revisionId: viewRevision?.id ?? detail.asset.headRevisionId,
      samples, editable, busy, apply, adjustLevels, undo, redo, canUndo, canRedo, settings, externalChange,
      setMenus, setShortcuts, holdExternalChanges, saveInstrument, slots,
    };
  }
  const mcpRunning = connected && !!mcpStatus?.running;

  return <I18nContext.Provider value={settings.language}><div className="app-shell">
    <header className="topbar">
      <button className="brand" onClick={() => toggleSetting('showLibrary')} title={t('Bibliothek ein-/ausblenden')}><Brand/></button>
      <MenuBar menus={menus} label={t('Anwendungsmenü')}/>
      <div className="top-actions">
        {/* Editors show a chip here through a portal, e.g. to enable audio after the first click. */}
        <div className="top-slot" id="top-slot"/>
        <button
          className={`connection mcp-trigger${mcpRunning ? '' : ' offline'}${mcpRunning && mcpPulse ? ' busy' : ''}`}
          onClick={() => showDialog('mcp')}
          aria-haspopup="dialog"
          aria-expanded={dialog === 'mcp'}
          aria-label={t('MCP-Server öffnen')}
          title={t('MCP-Server verwalten')}
        >
          <Icon name="server" size={15}/><span>MCP</span><i/><span>{mcpLabel(mcpStatus, connected, t)}</span><Icon name="arrow" size={13}/>
        </button>
        <IconButton icon="settings" label={t('Einstellungen (Strg+,)')} onClick={() => showDialog('settings')}/>
      </div>
    </header>
    <main className={`workspace${settings.showLibrary ? '' : ' library-collapsed'}`}>
      {settings.showLibrary && <Library
        project={project}
        assets={assets}
        selectedId={detail?.asset.id}
        busy={busy}
        loading={loading}
        search={search}
        kind={kindFilter}
        projectsOpen={dialog === 'projects'}
        onSearch={setSearch}
        onKind={setKindFilter}
        onOpenProjects={() => showDialog('projects')}
        onCreateProject={() => openCreate('project')}
        onDeleteProject={() => openDelete('delete-project')}
        onImportProject={() => projectFileRef.current?.click()}
        onOpenAsset={id => void openAsset(id)}
        onCreateAsset={kind => openCreate('asset', kind)}
      />}
      {editorProps
        ? <EditorHost key={editorProps.detail.asset.id} props={editorProps} onUnmount={releaseEditor}/>
        : <EmptyEditor
          alerts={alerts}
          project={project}
          busy={busy}
          loading={loading || !booted}
          connected={connected || !booted}
          onCreateProject={() => openCreate('project')}
          onCreateAsset={kind => openCreate('asset', kind)}
        />}
    </main>
    {notice && <div className="toast" role="status">{notice}</div>}
    <input
      ref={projectFileRef}
      type="file"
      accept="application/json,.json"
      hidden
      onChange={event => void importProject(event.target.files?.[0])}
    />
    <input
      ref={midiFileRef}
      type="file"
      accept="audio/midi,audio/x-midi,.mid,.midi"
      hidden
      onChange={event => void importMidi(event.target.files?.[0])}
    />
    {dialog === 'sample-import' && project && <Modal modalRef={modalRef} labelledBy="sample-import-title" onDismiss={closeDialog}>
      <SampleImportDialog
        key={project.id}
        projectId={project.id}
        onImported={sample => {
          void loadSamples();
          flash(t('Sample {name} importiert', { name: sample.name }));
          if (dialogRef.current === 'sample-import') setDialog(sampleImportReturn ? 'samples' : null);
        }}
        onClose={() => setDialog(sampleImportReturn ? 'samples' : null)}
      />
    </Modal>}
    {dialog === 'samples' && project && <Modal modalRef={modalRef} labelledBy="samples-title" className="samples-modal" onDismiss={closeDialog}>
      <SamplesDialog
        key={project.id}
        project={project}
        samples={samples}
        onImport={() => openSampleImport(true)}
        onChanged={() => void loadSamples()}
        onClose={closeDialog}
      />
    </Modal>}
    {dialog === 'shortcuts' && <Modal modalRef={modalRef} labelledBy="shortcuts-title" className="shortcuts-modal" onDismiss={closeDialog}>
      <ShortcutsDialog onClose={closeDialog}/>
    </Modal>}
    {dialog === 'export' && detail && project && <Modal
      modalRef={modalRef}
      labelledBy="export-title"
      className="export-modal"
      onDismiss={closeDialog}
    >
      <ExportDialog
        key={detail.asset.id}
        asset={detail.asset}
        document={detail.revision.document}
        revisions={revisions.length}
        sampleRate={project.profile.sampleRate}
        initialFormat={exportFormat}
        onClose={closeDialog}
      />
    </Modal>}
    {dialog === 'settings' && <Modal modalRef={modalRef} labelledBy="settings-title" className="settings-modal" onDismiss={closeDialog}>
      <SettingsDialog settings={settings} onChange={setSettings} onResetLayout={resetPanelSizes} onClose={closeDialog}/>
    </Modal>}
    {dialog === 'profile' && project && <Modal modalRef={modalRef} labelledBy="profile-title" className="profile-modal" onDismiss={closeDialog}>
      <ProfileDialog key={project.id} project={project} presets={presets} busy={busy} onSave={saveProject} onClose={closeDialog}/>
    </Modal>}
    {dialog === 'about' && <Modal modalRef={modalRef} labelledBy="about-title" className="about-modal" onDismiss={closeDialog}>
      <AboutDialog onClose={closeDialog}/>
    </Modal>}
    {dialog === 'projects' && <Modal modalRef={modalRef} labelledBy="projects-title" className="projects-modal" onDismiss={closeDialog}>
      <ProjectBrowser
        projects={projects}
        currentId={projectId}
        busy={busy}
        onClose={closeDialog}
        onSelect={id => { if (busyRef.current) return; if (id !== projectIdRef.current) setProjectId(id); setDialog(null); }}
        onCreate={() => openCreate('project')}
        onImport={() => { setDialog(null); projectFileRef.current?.click(); }}
      />
    </Modal>}
    {(dialog === 'project' || dialog === 'asset' || dialog === 'variant') && <Modal
      modalRef={modalRef}
      labelledBy="dialog-title"
      onDismiss={closeUnlessBusy}
    >
      <CreateDialog
        key={dialog}
        dialog={dialog}
        presets={presets}
        project={project}
        initialName={createName}
        initialKind={createKind}
        busy={busy}
        error={error}
        onSubmit={request => void submitCreate(request)}
        onClose={closeDialog}
      />
    </Modal>}
    {(dialog === 'delete-asset' || dialog === 'delete-project') && <Modal
      modalRef={modalRef}
      labelledBy="delete-title"
      onDismiss={closeUnlessBusy}
    >
      <DeleteDialog
        target={dialog === 'delete-project' ? 'project' : 'asset'}
        name={(dialog === 'delete-project' ? project?.name : detail?.asset.name) ?? ''}
        busy={busy}
        ready={!loading && (dialog === 'delete-project' ? !!project : !!detail)}
        error={error}
        onConfirm={() => void deleteCurrent()}
        onClose={closeDialog}
      />
    </Modal>}
    {dialog === 'mcp' && <Modal
      modalRef={modalRef}
      labelledBy="mcp-title"
      className="mcp-modal"
      backdropClassName="mcp-backdrop"
      onDismiss={closeDialog}
    >
      <McpDialog
        status={mcpStatus}
        connected={connected}
        busy={mcpBusy}
        error={mcpError}
        onControl={action => void controlMcp(action)}
        onClose={closeDialog}
      />
    </Modal>}
  </div></I18nContext.Provider>;
}
