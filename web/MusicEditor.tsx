import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { previewOperations } from '../src/engine';
import { keySpelling, scalePitchClasses } from '../src/theory';
import type { Clip, DrumLane, FollowMode, MusicDocument, Note, Operation } from '../src/types';
import { Arrangement, HEAD_WIDTH, ZoomButtons } from './Arrangement';
import { clipAt, duplicateClip, fits, lastUsedBar, moveClip, nextPatternId, nextTrackId, placeClip, removeClip } from './arrangement-helpers';
import { CriticList } from './CriticList';
import { DrumGrid } from './DrumGrid';
import type { EditorProps } from './editor-types';
import { useT } from './i18n';
import { Icon, IconButton } from './icons';
import { Inspector } from './Inspector';
import { Mixer, SongSettings, TrackProperties } from './MusicInspector';
import { PianoRoll } from './PianoRoll';
import { DRUM_STEPS, SNAPS, copyNotes, deleteNotes, duplicateNotes, moveNotes, noteKey, pasteNotes, setVelocity, snapDown, type NoteEdit } from './pianoroll-helpers';
import { auditionDocument, drumAudition, soloFilter, ticksPerBar, ticksPerBeat } from './playback-helpers';
import { player } from './player';
import { ResizablePanel } from './ResizablePanel';
import { FOLLOW_OPTIONS, tonicSymbol } from './song-helpers';
import { Transport } from './Transport';
import { useSongPlaying } from './use-playhead';
import type { Shortcut } from './view-helpers';
import './music.css';

const PATTERN_LENGTHS = [1, 2, 3, 4, 6, 8, 12, 16];
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * The music editor: the arrangement of pattern clips on top, the piano roll or drum grid of the selected pattern
 * below, track, song and mix settings on the right. Every finished gesture is one revision.
 */
export function MusicEditor(props: EditorProps<MusicDocument>) {
  const {
    project, presets, detail, document, revisionId, samples, editable, apply, adjustLevels, undo, redo, canUndo, canRedo, settings, externalChange,
    setMenus, setShortcuts, holdExternalChanges, saveInstrument, slots,
  } = props;
  const t = useT();
  const sampleRate = project.profile.sampleRate;
  const playing = useSongPlaying();
  const audioLocked = useSyncExternalStore(player.subscribe, () => player.locked);
  // Sample-based instruments sound different once a sample or its settings change.
  const samplesSignature = useSyncExternalStore(player.subscribe, () => player.samplesSignature);

  // A preview belongs to the document it was made on; once a new head arrives it no longer applies.
  const [preview, setPreview] = useState<{ base: MusicDocument; operations: Operation[] } | null>(null);
  const shown = useMemo(() => {
    if (!preview || preview.base !== document) return document;
    try { return previewOperations(document, preview.operations, { profile: project.profile }) as MusicDocument; }
    catch { return document; }
  }, [document, preview, project.profile]);

  const [trackId, setTrackId] = useState('');
  const [patternChoice, setPatternChoice] = useState<Record<string, string>>({});
  const [clipBar, setClipBar] = useState<number | null>(null);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [solo, setSolo] = useState<Set<string>>(() => new Set());
  const [cursor, setCursor] = useState(0);
  const [loopPlayback, setLoopPlayback] = useState(true);
  const [zoom, setZoom] = useState(64);
  const [rollZoom, setRollZoom] = useState(0.75);
  const [snap, setSnap] = useState<number>(SNAPS[2].ticks);
  const [drumStep, setDrumStep] = useState<number>(DRUM_STEPS[1].ticks);
  const [tool, setTool] = useState<'draw' | 'select'>('draw');
  const [hover, setHover] = useState('');
  const [velocityDraft, setVelocityDraft] = useState<string | null>(null);
  const [chordRefDraft, setChordRefDraft] = useState<string | null>(null);
  const chordRefCancelled = useRef(false);
  const focus = useRef<'arrangement' | 'notes'>('arrangement');
  const clipboard = useRef<Note[]>([]);
  const pointerTick = useRef(0);
  const lastLength = useRef(48);
  const workspace = useRef<HTMLDivElement>(null);
  // The bar picked last, on the ruler or with a clip: where a listening note points to while nothing plays.
  const lastBar = useRef<number | null>(null);

  const barTicks = ticksPerBar(shown.timeSignature), beatTicks = ticksPerBeat(shown.timeSignature);
  const track = shown.tracks.find(entry => entry.id === trackId) ?? shown.tracks[0];
  const pattern = track ? track.patterns.find(entry => entry.id === patternChoice[track.id]) ?? track.patterns[0] : undefined;
  const patternTicks = pattern ? pattern.bars * barTicks : 0;
  const scale = useMemo(() => scalePitchClasses(shown.key.tonic, shown.key.scale), [shown.key.tonic, shown.key.scale]);
  const spelling = useMemo(() => keySpelling(shown.key.tonic, shown.key.scale), [shown.key.tonic, shown.key.scale]);
  const only = useMemo(() => soloFilter(shown, solo), [shown, solo]);
  const canEditTrack = editable && !!track && !track.locked;
  // The project's own instruments come first; the server resolves names in the same order.
  const instruments = useMemo(() => [
    ...project.profile.bank.map(entry => ({ name: entry.name, group: t('Projekt'), description: '' })),
    ...(presets?.instruments ?? []),
  ], [project.profile.bank, presets, t]);
  const selectedNotes = pattern?.notes.filter(note => selection.has(noteKey(note))) ?? [];
  const noteCount = shown.tracks.reduce((sum, entry) => sum + entry.patterns.reduce((count, item) => count + item.notes.length, 0), 0);
  const sampleOptions = useMemo(() => samples.map(sample => ({ id: sample.id, name: sample.name })), [samples]);
  const trackTargets = useMemo(() => shown.tracks.map(entry => ({ id: entry.id, name: entry.name })), [shown.tracks]);

  // A note selection belongs to one pattern.
  useEffect(() => { setSelection(new Set()); setVelocityDraft(null); setChordRefDraft(null); }, [track?.id, pattern?.id]);
  useEffect(() => { player.setVolume(settings.volume); }, [settings.volume]);
  useEffect(() => () => player.stop(), []);

  const commit = async (operations: Operation[], label: string) => {
    holdExternalChanges(false);
    // Keep showing the change while it is saved; otherwise the old state flashes up for a moment.
    setPreview({ base: document, operations });
    const saved = await apply(operations, label);
    setPreview(null);
    return saved;
  };
  const previewWith = (operations: Operation[] | null) => {
    holdExternalChanges(operations !== null);
    setPreview(operations ? { base: document, operations } : null);
  };

  // --- playback ------------------------------------------------------------------------------------------------------
  const startSong = async (tick: number) => {
    // unlock runs first and synchronously creates the audio context inside the click or key handler.
    if (!(await player.unlock(sampleRate))) return;
    await player.playSong(shown, sampleRate, { tick, loop: loopPlayback, only });
  };
  const play = () => void startSong(cursor);
  const stop = () => player.stop();
  const toggle = () => { if (player.playing === 'song') stop(); else play(); };
  const moveCursor = (tick: number) => {
    setCursor(tick);
    lastBar.current = Math.floor(tick / barTicks) + 1;
    if (player.playing === 'song') void startSong(tick);
  };
  /** Where a listening note points to: the bar under the playhead, else the bar picked last. */
  const feedbackPosition = () => {
    const tick = player.playing === 'song' ? player.songTick() : -1;
    return tick >= 0 ? Math.floor(tick / barTicks) + 1 : lastBar.current;
  };

  // What sounds follows every change: edits, undo, an agent's edit, solo. While a slider moves, at most every 150 ms.
  const lastUpdate = useRef(0);
  const pendingUpdate = useRef(0);
  useEffect(() => {
    if (player.playing !== 'song') return;
    const send = () => { lastUpdate.current = performance.now(); pendingUpdate.current = 0; void player.updateSong(shown, sampleRate, { only, loop: loopPlayback }); };
    clearTimeout(pendingUpdate.current);
    const wait = preview ? 150 - (performance.now() - lastUpdate.current) : 0;
    if (wait <= 0) send(); else pendingUpdate.current = setTimeout(send, wait) as unknown as number;
  }, [shown, only, loopPlayback, samplesSignature]); // eslint-disable-line react-hooks/exhaustive-deps

  const seenExternal = useRef(externalChange);
  useEffect(() => {
    if (externalChange === seenExternal.current) return;
    seenExternal.current = externalChange;
    if (settings.autoPlayAgentChanges && !player.locked && player.playing !== 'song') void player.playSong(shown, sampleRate, { tick: cursor, loop: loopPlayback, only });
  }, [externalChange]); // eslint-disable-line react-hooks/exhaustive-deps

  const auditionPitch = (pitch: number, velocity: number) => {
    if (track?.kind !== 'synth' || player.playing === 'song') return;
    const sound = auditionDocument(track.patch, pitch, { gain: track.volume, velocity, length: 0.35 });
    void player.unlock(sampleRate).then(ok => { if (ok) void player.playSound(sound, sampleRate); });
  };
  const auditionLane = (lane: DrumLane, velocity = 100) => {
    if (track?.kind !== 'drums' || player.playing === 'song') return;
    const sound = drumAudition(lane, track.volume, velocity);
    void player.unlock(sampleRate).then(ok => { if (ok) void player.playSound(sound, sampleRate); });
  };
  /** The tick inside the open pattern that sounds at a song tick, or -1. */
  const patternTick = (songTick: number) => {
    if (!track || !pattern) return -1;
    const clip = clipAt(track, Math.floor(songTick / barTicks) + 1);
    return clip?.patternId === pattern.id ? songTick - (clip.bar - 1) * barTicks : -1;
  };

  // --- arrangement -------------------------------------------------------------------------------------------------
  const selectTrack = (id: string, clip?: Clip) => {
    setTrackId(id);
    if (clip) { setPatternChoice(choice => ({ ...choice, [id]: clip.patternId })); setClipBar(clip.bar); lastBar.current = clip.bar; }
    else setClipBar(null);
  };
  const choosePattern = (id: string) => { if (track) setPatternChoice(choice => ({ ...choice, [track.id]: id })); };
  const placePattern = async (id: string, bar: number) => {
    const target = shown.tracks.find(entry => entry.id === id);
    if (!target) return;
    if (!target.patterns.length) {
      // A track without patterns gets its first one where the user asked for it.
      if (!fits(target, 1, bar, shown.bars)) return;
      const operations: Operation[] = [{ op: 'add_pattern', trackId: id, id: 'A', bars: 1 }, { op: 'arrange', trackId: id, clips: [...target.clips, { bar, patternId: 'A' }] }];
      if (await commit(operations, t('Pattern platziert'))) selectTrack(id, { bar, patternId: 'A' });
      return;
    }
    const patternId = target.patterns.find(entry => entry.id === patternChoice[id])?.id ?? target.patterns[0].id;
    const clips = placeClip(target, patternId, bar, shown.bars);
    if (clips && await commit([{ op: 'arrange', trackId: id, clips }], t('Pattern platziert'))) selectTrack(id, { bar, patternId });
  };
  const moveClipTo = async (id: string, from: number, to: number) => {
    const target = shown.tracks.find(entry => entry.id === id);
    const clips = target ? moveClip(target, from, to, shown.bars) : null;
    if (clips && await commit([{ op: 'arrange', trackId: id, clips }], t('Clip verschoben'))) { setTrackId(id); setClipBar(to); }
  };
  const deleteClip = () => {
    if (!track || clipBar === null || !canEditTrack) return;
    void commit([{ op: 'arrange', trackId: track.id, clips: removeClip(track, clipBar) }], t('Clip entfernt'));
    setClipBar(null);
  };
  const duplicateSelectedClip = async () => {
    if (!track || clipBar === null || !canEditTrack) return;
    const result = duplicateClip(track, clipBar, shown.bars);
    if (result && await commit([{ op: 'arrange', trackId: track.id, clips: result.clips }], t('Clip dupliziert'))) setClipBar(result.bar);
  };
  const setLoop = (loop: { from: number; to: number } | null) => void commit([{ op: 'song_settings', loop }], loop ? t('Loop-Bereich gesetzt') : t('Loop-Bereich entfernt'));
  const toggleMute = (id: string) => {
    const target = shown.tracks.find(entry => entry.id === id);
    if (target) void commit([{ op: 'update_track', trackId: id, muted: !target.muted }], target.muted ? t('Stummschaltung aufgehoben') : t('Spur stummgeschaltet'));
  };
  const toggleSolo = (id: string) => setSolo(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  const addTrack = async (kind: 'synth' | 'drums') => {
    const id = nextTrackId(shown, kind === 'drums' ? 'drums' : 'synth');
    const count = shown.tracks.filter(entry => entry.kind === kind).length + 1;
    const operations: Operation[] = [
      kind === 'drums'
        ? { op: 'add_track', id, kind, name: t('Schlagzeug {count}', { count }), kit: presets?.kits[0]?.name ?? 'electro' }
        : { op: 'add_track', id, kind, name: t('Synth {count}', { count }), preset: 'chip-lead' },
      { op: 'add_pattern', trackId: id, id: 'A', bars: 1 },
    ];
    if (await commit(operations, t('Spur hinzugefügt'))) selectTrack(id);
  };
  const moveTrack = (direction: -1 | 1) => {
    if (!track) return;
    const ids = shown.tracks.map(entry => entry.id);
    const index = ids.indexOf(track.id), next = index + direction;
    if (next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    void commit([{ op: 'reorder_tracks', trackIds: ids }], t('Spur verschoben'));
  };
  const duplicateTrack = async () => {
    if (!track) return;
    const id = nextTrackId(shown, track.id);
    if (await commit([{ op: 'add_track', id, copyFrom: track.id, index: shown.tracks.indexOf(track) + 1 }], t('Spur dupliziert'))) selectTrack(id);
  };
  // Deleting is one undo step away, like every other edit, so it asks no question.
  const removeTrack = () => { if (track && canEditTrack) void commit([{ op: 'remove_track', trackId: track.id }], t('Spur gelöscht')); };

  // --- patterns and notes --------------------------------------------------------------------------------------------
  const newPattern = async () => {
    if (!track) return;
    const id = nextPatternId(track);
    if (await commit([{ op: 'add_pattern', trackId: track.id, id, bars: pattern?.bars ?? 1 }], t('Pattern angelegt'))) choosePattern(id);
  };
  const duplicatePattern = async () => {
    if (!track || !pattern) return;
    const id = nextPatternId(track);
    if (await commit([{ op: 'add_pattern', trackId: track.id, id, copyFrom: pattern.id }], t('Pattern dupliziert'))) choosePattern(id);
  };
  const removePattern = () => { if (track && pattern) void commit([{ op: 'remove_pattern', trackId: track.id, patternId: pattern.id }], t('Pattern gelöscht')); };
  const setPatternBars = (bars: number) => {
    if (track && pattern && bars !== pattern.bars) void commit([{ op: 'update_pattern', trackId: track.id, patternId: pattern.id, bars }], t('Patternlänge geändert'));
  };
  const setFollow = (follow: FollowMode | 'off') => {
    if (!track || !pattern || (pattern.follow ?? 'off') === follow) return;
    void commit([{ op: 'update_pattern', trackId: track.id, patternId: pattern.id, follow }], follow === 'off' ? t('Pattern folgt nicht mehr') : t('Pattern folgt der Akkordspur'));
  };
  /** The chord a following pattern is written against; empty means the tonic chord of the key. */
  const commitChordRef = async () => {
    if (chordRefCancelled.current) { chordRefCancelled.current = false; setChordRefDraft(null); return; }
    if (chordRefDraft === null || !track || !pattern) return;
    const chordRef = chordRefDraft.trim();
    if (chordRef === (pattern.chordRef ?? '')) { setChordRefDraft(null); return; }
    // A symbol the server rejects stays in the field, so it can be corrected.
    if (await commit([{ op: 'update_pattern', trackId: track.id, patternId: pattern.id, chordRef: chordRef || null }], t('Bezugsakkord geändert'))) setChordRefDraft(null);
  };
  const editNotes = (edit: NoteEdit, label: string) => {
    if (!track || !pattern) return;
    setSelection(new Set(edit.selection));
    void commit([{ op: 'edit_notes', trackId: track.id, patternId: pattern.id, remove: edit.remove, add: edit.add }], label);
  };
  const transpose = (semitones: number) => {
    if (!track || !pattern || track.kind !== 'synth') return;
    if (selection.size) {
      const edit = moveNotes(pattern.notes, selection, 0, semitones, patternTicks);
      if (edit) editNotes(edit, t('Noten transponiert'));
    } else void commit([{ op: 'transform_notes', trackId: track.id, patternId: pattern.id, transpose: semitones }], t('Pattern transponiert'));
  };
  const commitVelocity = () => {
    const value = Number(velocityDraft);
    setVelocityDraft(null);
    if (!pattern || velocityDraft === null || !Number.isFinite(value)) return;
    const edit = setVelocity(pattern.notes, selection, value);
    if (edit) editNotes(edit, t('Anschlag geändert'));
  };
  const noteCommand = (action: Shortcut): boolean => {
    if (!pattern || track?.kind !== 'synth') return false;
    const notes = pattern.notes;
    const run = (edit: NoteEdit | null, label: string) => { if (edit) editNotes(edit, label); return true; };
    switch (action) {
      case 'select-all': setSelection(new Set(notes.map(noteKey))); return true;
      case 'copy': clipboard.current = copyNotes(notes, selection); return selection.size > 0;
      case 'cut':
        if (!canEditTrack || !selection.size) return false;
        clipboard.current = copyNotes(notes, selection);
        return run(deleteNotes(notes, selection), t('Noten ausgeschnitten'));
      case 'paste':
        if (!canEditTrack || !clipboard.current.length) return false;
        return run(pasteNotes(clipboard.current, snapDown(pointerTick.current, barTicks), patternTicks), t('Noten eingefügt'));
      case 'duplicate':
        if (!canEditTrack || !selection.size) return false;
        return run(duplicateNotes(notes, selection, patternTicks, beatTicks), t('Noten dupliziert'));
      case 'delete':
        if (!canEditTrack || !selection.size) return false;
        return run(deleteNotes(notes, selection), t('Noten gelöscht'));
      default: return false;
    }
  };
  const zoomBy = (direction: 1 | -1) => {
    if (focus.current === 'notes') setRollZoom(value => clamp(value * (direction > 0 ? 1.25 : 0.8), 0.12, 4));
    else setZoom(value => clamp(value * (direction > 0 ? 1.25 : 0.8), 12, 240));
  };
  const zoomFit = () => {
    if (focus.current === 'notes') { setRollZoom(0.75); return; }
    const width = workspace.current?.clientWidth ?? 900;
    setZoom(clamp((width - HEAD_WIDTH - 24) / shown.bars, 12, 240));
  };

  useEffect(() => {
    setMenus([
      {
        id: 'song', label: t('Song'), items: [
          { label: playing ? t('Stoppen') : t('Abspielen'), shortcut: t('Leertaste'), action: toggle },
          { label: t('Wiedergabe wiederholen'), checked: loopPlayback, action: () => setLoopPlayback(value => !value) },
          { label: t('Zum Anfang'), action: () => moveCursor(0) },
          'separator',
          { label: t('Synth-Spur hinzufügen'), disabled: !editable, action: () => void addTrack('synth') },
          { label: t('Drum-Spur hinzufügen'), disabled: !editable, action: () => void addTrack('drums') },
          'separator',
          { label: t('Song um 4 Takte verlängern'), disabled: !editable || shown.bars > 252, action: () => void commit([{ op: 'song_settings', bars: shown.bars + 4 }], t('Songlänge geändert')) },
          { label: t('Song um 4 Takte kürzen'), disabled: !editable || shown.bars - 4 < Math.max(1, lastUsedBar(shown)), action: () => void commit([{ op: 'song_settings', bars: shown.bars - 4 }], t('Songlänge geändert')) },
        ],
      },
      {
        id: 'track', label: t('Spur'), items: [
          { label: t('Nach oben'), disabled: !editable || !track || shown.tracks[0]?.id === track.id, action: () => moveTrack(-1) },
          { label: t('Nach unten'), disabled: !editable || !track || shown.tracks.at(-1)?.id === track.id, action: () => moveTrack(1) },
          { label: t('Spur duplizieren'), disabled: !editable || !track, action: () => void duplicateTrack() },
          { label: t('Spur löschen'), disabled: !canEditTrack, action: removeTrack },
          'separator',
          { label: t('Neues Pattern'), disabled: !canEditTrack, action: () => void newPattern() },
          { label: t('Pattern duplizieren'), disabled: !canEditTrack || !pattern, action: () => void duplicatePattern() },
          { label: t('Pattern löschen'), disabled: !canEditTrack || !pattern, action: removePattern },
          'separator',
          { label: t('Eine Oktave höher'), disabled: !canEditTrack || track?.kind !== 'synth' || !pattern, action: () => transpose(12) },
          { label: t('Eine Oktave tiefer'), disabled: !canEditTrack || track?.kind !== 'synth' || !pattern, action: () => transpose(-12) },
        ],
      },
    ]);
    setShortcuts(action => {
      if (action === 'play-toggle') { toggle(); return true; }
      if (action === 'zoom-in' || action === 'zoom-out') { zoomBy(action === 'zoom-in' ? 1 : -1); return true; }
      if (action === 'zoom-fit') { zoomFit(); return true; }
      if (focus.current === 'notes') return noteCommand(action);
      if (action === 'delete' && clipBar !== null && canEditTrack) { deleteClip(); return true; }
      if (action === 'duplicate' && clipBar !== null && canEditTrack) { void duplicateSelectedClip(); return true; }
      return false;
    });
  });

  const patternLengths = pattern && !PATTERN_LENGTHS.includes(pattern.bars) ? [...PATTERN_LENGTHS, pattern.bars].sort((a, b) => a - b) : PATTERN_LENGTHS;
  const bars = (count: number) => t(count === 1 ? '1 Takt' : '{count} Takte', { count });
  /** Opens the chord field of the song settings; the inspector has to show the properties. */
  const editChords = () => {
    const field = window.document.getElementById('song-chords');
    const details = field?.closest('details');
    if (details) details.open = true;
    field?.focus();
  };
  /** A finding of the critic: its track, and the cursor on its first bar. */
  const showFinding = (id: string | undefined, bar: number | null) => {
    if (id && shown.tracks.some(entry => entry.id === id)) selectTrack(id);
    if (bar !== null && bar >= 1 && bar <= shown.bars) moveCursor((bar - 1) * barTicks);
  };

  return <>
    <section className="editor music-editor" aria-label={t('Musik-Editor')}>
      {slots.heading}
      <div className="editor-toolbar">
        <div className="toolbar-history">
          <IconButton icon="undo" label={t('Rückgängig (Strg+Z)')} onClick={undo} disabled={!canUndo}/>
          <IconButton icon="redo" label={t('Wiederholen (Strg+Umschalt+Z)')} onClick={redo} disabled={!canRedo}/>
        </div>
        <span className="toolbar-divider"/>
        <Transport
          playing={playing} loop={loopPlayback} bpm={shown.bpm} timeSignature={shown.timeSignature} cursor={cursor} editable={editable}
          onPlay={play} onStop={stop} onRewind={() => moveCursor(0)} onLoop={setLoopPlayback}
          onBpm={bpm => void commit([{ op: 'song_settings', bpm }], t('Tempo geändert'))}
        />
        <span className="toolbar-divider"/>
        <ZoomButtons onZoom={direction => { focus.current = 'arrangement'; zoomBy(direction); }}/>
        <span className="toolbar-spacer"/>
        {audioLocked && <button className="chip amber" onClick={() => void player.unlock(sampleRate)}><Icon name="speaker-off" size={13}/> {t('Audio aktivieren')}</button>}
      </div>
      {slots.alerts}
      <div className="editor-workspace music-workspace" ref={workspace}>
        <Arrangement
          doc={shown} editable={editable} zoom={zoom} trackId={track?.id} clipBar={clipBar} solo={solo} cursor={cursor}
          onSelect={selectTrack} onPlace={(id, bar) => void placePattern(id, bar)} onMove={(id, from, to) => void moveClipTo(id, from, to)}
          onCursor={moveCursor} onLoop={setLoop} onMute={target => toggleMute(target.id)} onSolo={target => toggleSolo(target.id)}
          onAddTrack={kind => void addTrack(kind)} onZoom={direction => { focus.current = 'arrangement'; zoomBy(direction); }}
          hold={holdExternalChanges} onFocus={() => { focus.current = 'arrangement'; }} onEditChords={editChords}
        />
      </div>
      {settings.showEditorPanel && <ResizablePanel id="editor-panel" label={t('Noteneditor')} className="editor-panel" edge="top" minSize={150} flexiblePanel=".editor-workspace">
        <div className="panel-bar">
          <span className="panel-title"><Icon name={track?.kind === 'drums' ? 'drum' : 'piano'} size={14}/> {track?.name ?? t('Keine Spur')}</span>
          {track && <div className="pattern-chips" role="tablist" aria-label={t('Patterns')}>
            {track.patterns.map(entry => <button
              key={entry.id} role="tab" aria-selected={entry.id === pattern?.id}
              className={`${entry.id === pattern?.id ? 'selected' : ''}${entry.follow && track.kind === 'synth' ? ' follows' : ''}`}
              title={[entry.name, bars(entry.bars), entry.follow && track.kind === 'synth' ? t('folgt der Akkordspur') : ''].filter(Boolean).join(' · ')}
              onClick={() => choosePattern(entry.id)}
            >{entry.id}</button>)}
            <IconButton icon="plus" label={t('Neues Pattern')} disabled={!canEditTrack} onClick={() => void newPattern()}/>
            <IconButton icon="duplicate" label={t('Pattern duplizieren')} disabled={!canEditTrack || !pattern} onClick={() => void duplicatePattern()}/>
            <IconButton icon="trash" label={t('Pattern löschen')} disabled={!canEditTrack || !pattern} onClick={removePattern}/>
          </div>}
          {pattern && <label className="panel-field">{t('Länge')}
            <select value={pattern.bars} disabled={!canEditTrack} onChange={event => setPatternBars(Number(event.target.value))}>
              {patternLengths.map(length => <option key={length} value={length}>{bars(length)}</option>)}
            </select>
          </label>}
          {pattern && track?.kind === 'synth' && <label className="panel-field" title={t('Wie das Pattern der Akkordspur folgt.')}>{t('Folgt')}
            <select value={pattern.follow ?? 'off'} disabled={!canEditTrack} onChange={event => setFollow(event.target.value as FollowMode | 'off')}>
              {FOLLOW_OPTIONS.map(option => <option key={option.value} value={option.value} title={t(option.description)}>{t(option.label)}</option>)}
            </select>
          </label>}
          {pattern?.follow && track?.kind === 'synth' && <label className="panel-field" title={t('Der Akkord, gegen den das Pattern geschrieben ist; leer heißt der Tonika-Dreiklang.')}>{t('Bezug')}
            <input
              type="text" className="chord-ref" spellCheck={false} disabled={!canEditTrack} maxLength={24}
              value={chordRefDraft ?? pattern.chordRef ?? ''} placeholder={tonicSymbol(shown.key)}
              onChange={event => setChordRefDraft(event.target.value)} onBlur={() => void commitChordRef()}
              onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { chordRefCancelled.current = true; event.currentTarget.blur(); } }}
            />
          </label>}
          <span className="toolbar-spacer"/>
          {track?.kind === 'synth' && pattern && <>
            <div className="segmented" role="radiogroup" aria-label={t('Werkzeug')}>
              <button role="radio" aria-checked={tool === 'draw'} className={tool === 'draw' ? 'selected' : ''} onClick={() => setTool('draw')} title={t('Klicken setzt Noten, Ziehen verlängert sie.')}>
                <Icon name="pencil" size={13}/> {t('Zeichnen')}
              </button>
              <button role="radio" aria-checked={tool === 'select'} className={tool === 'select' ? 'selected' : ''} onClick={() => setTool('select')} title={t('Ziehen wählt Noten aus.')}>
                <Icon name="select" size={13}/> {t('Auswählen')}
              </button>
            </div>
            <label className="panel-field">{t('Raster')}
              <select value={snap} onChange={event => setSnap(Number(event.target.value))}>
                {SNAPS.map(entry => <option key={entry.id} value={entry.ticks}>{entry.id}</option>)}
              </select>
            </label>
            <label className="panel-field" title={t('Anschlagstärke der ausgewählten Noten')}>{t('Anschlag')}
              <input
                type="number" min={1} max={127} disabled={!canEditTrack || !selectedNotes.length}
                value={velocityDraft ?? (selectedNotes.length ? String(selectedNotes[0].velocity) : '')}
                onChange={event => setVelocityDraft(event.target.value)} onBlur={commitVelocity}
                onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setVelocityDraft(null); event.currentTarget.blur(); } }}
              />
            </label>
          </>}
          {track?.kind === 'drums' && pattern && <label className="panel-field">{t('Schritt')}
            <select value={drumStep} onChange={event => setDrumStep(Number(event.target.value))}>
              {DRUM_STEPS.map(entry => <option key={entry.id} value={entry.ticks}>{entry.id}</option>)}
            </select>
          </label>}
          {pattern && <>
            <IconButton icon="zoom-out" label={t('Verkleinern')} onClick={() => setRollZoom(value => clamp(value * 0.8, 0.12, 4))}/>
            <IconButton icon="zoom-in" label={t('Vergrößern')} onClick={() => setRollZoom(value => clamp(value * 1.25, 0.12, 4))}/>
          </>}
        </div>
        <div className="panel-content note-editor">
          {pattern && track?.kind === 'synth' && <PianoRoll
            pattern={pattern} barTicks={barTicks} beatTicks={beatTicks} scale={scale} spelling={spelling} editable={canEditTrack} snap={snap} tool={tool} zoom={rollZoom}
            selection={selection} onSelection={setSelection} onEdit={editNotes} audition={auditionPitch} patternTick={patternTick}
            hold={holdExternalChanges} onHover={setHover} onFocus={() => { focus.current = 'notes'; }} onZoom={setRollZoom}
            pointerTick={pointerTick} lastLength={lastLength}
          />}
          {pattern && track?.kind === 'drums' && <DrumGrid
            pattern={pattern} lanes={track.kit.lanes} barTicks={barTicks} beatTicks={beatTicks} editable={canEditTrack} step={drumStep} zoom={rollZoom}
            onEdit={editNotes} audition={auditionLane} patternTick={patternTick} hold={holdExternalChanges} onHover={setHover}
            onFocus={() => { focus.current = 'notes'; }}
          />}
          {!pattern && <p className="empty-small note-editor-empty">
            {track ? t('Diese Spur hat noch keine Patterns. Lege mit + eines an.') : t('Dieser Song hat noch keine Spuren.')}
          </p>}
        </div>
      </ResizablePanel>}
      <div className="status-bar">
        <span>{slots.statusLeft}</span>
        <span>
          {hover && <>{hover}<i/></>}
          {t(shown.tracks.length === 1 ? '1 Spur' : '{count} Spuren', { count: shown.tracks.length })}
          <i/>{bars(shown.bars)}
          <i/>{t(noteCount === 1 ? '1 Note' : '{count} Noten', { count: noteCount })}
        </span>
      </div>
    </section>
    {settings.showInspector && <Inspector slots={slots} feedback={{ asset: detail.asset, revisionId, targets: trackTargets, position: feedbackPosition }}>
      {track && <TrackProperties
        track={track} doc={shown} editable={editable} instruments={instruments} kits={presets?.kits} samples={sampleOptions} saveInstrument={saveInstrument}
        commit={commit} preview={previewWith} auditionLane={lane => auditionLane(lane)}
      />}
      <SongSettings doc={shown} editable={editable} commit={commit}/>
      <Mixer
        doc={shown} editable={editable} solo={solo} loudness={project.profile.loudness.musicLufs} commit={commit} preview={previewWith}
        onSolo={target => toggleSolo(target.id)} onLevels={action => void adjustLevels(action)}
      />
      <CriticList assetId={detail.asset.id} revisionId={revisionId} tracks={shown.tracks} onShow={showFinding}/>
    </Inspector>}
  </>;
}
