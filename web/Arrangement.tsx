import { Fragment, memo, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import type { Clip, MusicDocument, Pattern, Track } from '../src/types';
import { barAt, fits } from './arrangement-helpers';
import { msg, useT } from './i18n';
import { Icon, IconButton } from './icons';
import { ticksPerBar } from './playback-helpers';
import { chordBlocks, clipLabel, planBands } from './song-helpers';
import { usePlayhead } from './use-playhead';

export const HEAD_WIDTH = 188;

export interface ArrangementProps {
  doc: MusicDocument;
  editable: boolean;
  /** Pixels per bar. */
  zoom: number;
  trackId: string | undefined;
  clipBar: number | null;
  solo: ReadonlySet<string>;
  /** Where playback starts, in ticks. */
  cursor: number;
  onSelect(trackId: string, clip?: Clip): void;
  onPlace(trackId: string, bar: number): void;
  onMove(trackId: string, fromBar: number, toBar: number): void;
  onCursor(tick: number): void;
  onLoop(loop: { from: number; to: number } | null): void;
  onMute(track: Track): void;
  onSolo(track: Track): void;
  onAddTrack(kind: 'synth' | 'drums'): void;
  onZoom(direction: 1 | -1): void;
  hold(active: boolean): void;
  onFocus(): void;
  /** A double-click on the chord row: edit the chord track. */
  onEditChords?(): void;
}

const PLAN_ROW = 22;
/** Sections that are exported as one-shots instead of loops. */
const ONE_SHOTS: Record<string, string> = { stinger: msg('Stinger'), transition: msg('Übergang') };

/** A small picture of a pattern's notes, drawn once per pattern and reused by all of its clips. */
const ClipPreview = memo(function ClipPreview({ pattern, barTicks, drums }: { pattern: Pattern; barTicks: number; drums: boolean }) {
  if (!pattern.notes.length) return null;
  const width = pattern.bars * barTicks;
  const pitches = pattern.notes.map(note => note.pitch);
  const low = Math.min(...pitches), high = Math.max(...pitches);
  const range = Math.max(drums ? 4 : 12, high - low + 1);
  return <svg className="clip-preview" viewBox={`0 0 ${width} ${range}`} preserveAspectRatio="none" aria-hidden="true">
    {pattern.notes.slice(0, 600).map(note => <rect
      key={`${note.start}:${note.pitch}`} x={note.start} y={high - note.pitch + (range - (high - low + 1)) / 2}
      width={drums ? Math.max(barTicks / 32, 6) : Math.max(note.length, 6)} height={0.8}
    />)}
  </svg>;
});

interface Drag { trackId: string; fromBar: number; toBar: number; startX: number; valid: boolean }

/**
 * Tracks against bars: place, move and select pattern clips. Above them the planned sections (when the song has a
 * plan), the ruler and the chord track; all three set the play cursor on a click and the loop region on Shift+drag.
 */
export function Arrangement(props: ArrangementProps) {
  const { doc, editable, zoom, trackId, clipBar, solo, cursor, onSelect, onPlace, onMove, onCursor, onLoop, onMute, onSolo, onAddTrack, hold, onFocus, onEditChords } = props;
  const t = useT();
  const barTicks = ticksPerBar(doc.timeSignature);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [loopDraft, setLoopDraft] = useState<{ from: number; to: number } | null>(null);
  const loopStart = useRef<number | null>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const laneWidth = doc.bars * zoom;
  const loop = loopDraft ?? doc.loop;
  const chords = useMemo(() => chordBlocks(doc), [doc]);
  const bands = useMemo(() => planBands(doc), [doc]);
  const planHeight = bands.length ? PLAN_ROW : 0;

  usePlayhead(tick => {
    const line = playhead.current;
    if (!line) return;
    line.style.display = tick >= 0 ? 'block' : 'none';
    if (tick >= 0) line.style.transform = `translateX(${HEAD_WIDTH + tick / barTicks * zoom}px)`;
  });

  const barOf = (event: { clientX: number }, element: HTMLElement) => Math.min(doc.bars, barAt(event.clientX - element.getBoundingClientRect().left, zoom));

  const onRulerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    onFocus();
    const bar = barOf(event, event.currentTarget);
    if (event.shiftKey && editable) {
      event.currentTarget.setPointerCapture(event.pointerId);
      loopStart.current = bar;
      setLoopDraft({ from: bar, to: bar });
      return;
    }
    onCursor((bar - 1) * barTicks);
  };
  const onRulerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (loopStart.current === null) return;
    const bar = barOf(event, event.currentTarget);
    setLoopDraft({ from: Math.min(loopStart.current, bar), to: Math.max(loopStart.current, bar) });
  };
  const onRulerUp = () => {
    if (loopStart.current === null) return;
    loopStart.current = null;
    if (loopDraft) onLoop(loopDraft);
    setLoopDraft(null);
  };

  const startClipDrag = (event: ReactPointerEvent<HTMLDivElement>, track: Track, clip: Clip) => {
    event.stopPropagation();
    onFocus();
    onSelect(track.id, clip);
    if (!editable || track.locked || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    hold(true);
    setDrag({ trackId: track.id, fromBar: clip.bar, toBar: clip.bar, startX: event.clientX, valid: true });
  };
  const moveClipDrag = (event: ReactPointerEvent<HTMLDivElement>, track: Track, clip: Clip) => {
    if (!drag || drag.trackId !== track.id || drag.fromBar !== clip.bar) return;
    const length = track.patterns.find(pattern => pattern.id === clip.patternId)?.bars ?? 1;
    const toBar = Math.max(1, Math.min(doc.bars - length + 1, clip.bar + Math.round((event.clientX - drag.startX) / zoom)));
    if (toBar !== drag.toBar) setDrag({ ...drag, toBar, valid: fits(track, length, toBar, doc.bars, clip.bar) });
  };
  const endClipDrag = () => {
    if (!drag) return;
    hold(false);
    if (drag.valid && drag.toBar !== drag.fromBar) onMove(drag.trackId, drag.fromBar, drag.toBar);
    setDrag(null);
  };

  return <div className="arrangement" onFocus={onFocus} tabIndex={-1} onWheel={event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    props.onZoom(event.deltaY < 0 ? 1 : -1);
  }}>
    <div className="arr-grid" style={{
      gridTemplateColumns: `${HEAD_WIDTH}px ${laneWidth}px`, gridTemplateRows: `${planHeight ? `${planHeight}px ` : ''}30px 24px`, '--arr-plan': `${planHeight}px`,
    } as CSSProperties}>
      {planHeight > 0 && <>
        <div className="arr-corner arr-plan-corner">{t('Plan')}</div>
        <div className="arr-plan" onPointerDown={onRulerDown} onPointerMove={onRulerMove} onPointerUp={onRulerUp} onPointerCancel={onRulerUp}>
          {bands.map(band => <span
            key={`${band.start}:${band.name}`} className={`arr-section ${band.kind}`} style={{ left: band.start * zoom, width: band.length * zoom }}
            title={[
              band.name, t('Takt {from} bis {to}', { from: band.start + 1, to: band.start + band.length }),
              band.energy !== undefined ? t('Energie {energy} von 5', { energy: band.energy }) : '', ONE_SHOTS[band.kind] ? t(ONE_SHOTS[band.kind]) : '',
            ].filter(Boolean).join(' · ')}
          >
            <span>{band.name}</span>
            {band.energy !== undefined && <i className="arr-energy" aria-hidden="true">
              {Array.from({ length: 5 }, (_, index) => <b key={index} className={index < band.energy! ? 'on' : ''}/>)}
            </i>}
          </span>)}
        </div>
      </>}
      <div className="arr-corner arr-tracks-corner">{t('Spuren')}</div>
      <div
        className="arr-ruler" onPointerDown={onRulerDown} onPointerMove={onRulerMove} onPointerUp={onRulerUp} onPointerCancel={onRulerUp}
        title={t('Klicken setzt den Startpunkt, Umschalt+Ziehen den Loop-Bereich.')}
      >
        {loop && <div className="arr-loop" style={{ left: (loop.from - 1) * zoom, width: (loop.to - loop.from + 1) * zoom }}/>}
        {Array.from({ length: doc.bars }, (_, index) => <span key={index} className="arr-bar" style={{ left: index * zoom, width: zoom }}>
          {zoom >= 22 || index % 4 === 0 ? index + 1 : ''}
        </span>)}
        <div className="arr-cursor" style={{ left: cursor / barTicks * zoom }}/>
      </div>
      <div className="arr-corner arr-chord-corner">{t('Akkorde')}</div>
      <div
        className="arr-chords" style={{ backgroundSize: `${zoom}px 100%` }} title={t('Die Akkordspur. Doppelklick bearbeitet sie in den Song-Einstellungen.')}
        onPointerDown={onRulerDown} onPointerMove={onRulerMove} onPointerUp={onRulerUp} onPointerCancel={onRulerUp} onDoubleClick={onEditChords}
      >
        {chords.map(chord => <span
          key={`${chord.bar}:${chord.beat}`} className="arr-chord" style={{ left: chord.start * zoom, width: chord.length * zoom }}
          title={`${chord.symbol} · ${chord.beat === 1 ? t('Takt {bar}', { bar: chord.bar }) : t('Takt {bar}, Schlag {beat}', { bar: chord.bar, beat: chord.beat })}`}
        >{chord.length * zoom >= 18 ? chord.symbol : ''}</span>)}
        {!chords.length && <span className="arr-chords-empty">{t('Keine Akkordspur')}</span>}
      </div>
      {doc.tracks.map(track => {
        const selected = track.id === trackId;
        const patterns = new Map(track.patterns.map(pattern => [pattern.id, pattern]));
        return <Fragment key={track.id}>
          <div className={`arr-head${selected ? ' selected' : ''}${track.muted ? ' muted' : ''}`} onPointerDown={() => { onFocus(); onSelect(track.id); }}>
            <Icon name={track.kind === 'drums' ? 'drum' : 'piano'} size={14}/>
            <span className="arr-name" title={track.name}>{track.name}</span>
            {track.locked && <Icon name="lock" size={12}/>}
            <button
              className={`mini${track.muted ? ' on' : ''}`} aria-pressed={track.muted} disabled={!editable || track.locked}
              title={track.muted ? t('{name} einschalten', { name: track.name }) : t('{name} stummschalten', { name: track.name })}
              onPointerDown={event => event.stopPropagation()} onClick={() => onMute(track)}
            >M</button>
            <button
              className={`mini solo${solo.has(track.id) ? ' on' : ''}`} aria-pressed={solo.has(track.id)}
              title={t('Nur {name} hören', { name: track.name })}
              onPointerDown={event => event.stopPropagation()} onClick={() => onSolo(track)}
            >S</button>
          </div>
          <div
            className={`arr-lane${selected ? ' selected' : ''}`} style={{ backgroundSize: `${zoom}px 100%` }}
            onPointerDown={() => { onFocus(); onSelect(track.id); }}
            onDoubleClick={event => { if (editable && !track.locked) onPlace(track.id, barOf(event, event.currentTarget)); }}
          >
            {track.clips.map(clip => {
              const pattern = patterns.get(clip.patternId);
              const moving = drag && drag.trackId === track.id && drag.fromBar === clip.bar ? drag : null;
              const bar = moving ? moving.toBar : clip.bar;
              return <div
                key={clip.bar}
                className={`arr-clip${selected && clipBar === clip.bar ? ' selected' : ''}${moving && !moving.valid ? ' invalid' : ''}${track.kind === 'drums' ? ' drums' : ''}`}
                style={{ left: (bar - 1) * zoom, width: (pattern?.bars ?? 1) * zoom }}
                onPointerDown={event => startClipDrag(event, track, clip)}
                onPointerMove={event => moveClipDrag(event, track, clip)}
                onPointerUp={endClipDrag} onPointerCancel={endClipDrag}
                onDoubleClick={event => event.stopPropagation()}
                title={[
                  pattern?.name ?? clip.patternId, t('Takt {bar}', { bar: clip.bar }),
                  clip.transpose ? t('{semitones} Halbtöne transponiert', { semitones: `${clip.transpose > 0 ? '+' : ''}${clip.transpose}` }) : '',
                  pattern?.follow && track.kind === 'synth' ? t('folgt der Akkordspur') : '',
                ].filter(Boolean).join(' · ')}
              >
                <span className="clip-label">{clipLabel(clip)}</span>
                {pattern && <ClipPreview pattern={pattern} barTicks={barTicks} drums={track.kind === 'drums'}/>}
              </div>;
            })}
          </div>
        </Fragment>;
      })}
      {/* One row across the whole grid: the buttons are wider than the track heads, so they and the hint share a bar that stays at the left. */}
      <div className="arr-add">
        <div className="arr-add-bar">
          <button className="button small" disabled={!editable} onClick={() => onAddTrack('synth')}><Icon name="piano" size={13}/> {t('Synth-Spur')}</button>
          <button className="button small" disabled={!editable} onClick={() => onAddTrack('drums')}><Icon name="drum" size={13}/> {t('Drum-Spur')}</button>
          <span className="arr-hint">{doc.tracks.length ? t('Doppelklick auf einen freien Takt setzt das gewählte Pattern.') : t('Dieser Song hat noch keine Spuren.')}</span>
        </div>
      </div>
      <div className="arr-playhead" ref={playhead}/>
    </div>
  </div>;
}

export function ZoomButtons({ onZoom }: { onZoom(direction: 1 | -1): void }) {
  const t = useT();
  return <>
    <IconButton icon="zoom-out" label={t('Verkleinern')} onClick={() => onZoom(-1)}/>
    <IconButton icon="zoom-in" label={t('Vergrößern')} onClick={() => onZoom(1)}/>
  </>;
}
