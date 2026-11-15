import { useRef, useState } from 'react';
import { useT } from './i18n';
import { IconButton } from './icons';
import { formatPosition } from './playback-helpers';
import { usePlayhead } from './use-playhead';

export interface TransportProps {
  playing: boolean;
  loop: boolean;
  bpm: number;
  timeSignature: [number, number];
  cursor: number;
  editable: boolean;
  onPlay(): void;
  onStop(): void;
  onRewind(): void;
  onLoop(loop: boolean): void;
  onBpm(bpm: number): void;
}

/** Play, stop, back to the start, loop, the song position and the tempo. */
export function Transport({ playing, loop, bpm, timeSignature, cursor, editable, onPlay, onStop, onRewind, onLoop, onBpm }: TransportProps) {
  const t = useT();
  const time = useRef<HTMLSpanElement>(null);
  const [draft, setDraft] = useState<string | null>(null);
  usePlayhead(tick => { if (time.current) time.current.textContent = formatPosition(tick >= 0 ? tick : cursor, timeSignature); });
  const commitBpm = () => {
    const value = Number(draft);
    setDraft(null);
    if (draft !== null && Number.isFinite(value) && value >= 20 && value <= 300 && value !== bpm) onBpm(Math.round(value * 10) / 10);
  };
  return <div className="transport">
    <IconButton icon="chevron-left" label={t('Zum Anfang')} onClick={onRewind}/>
    <IconButton icon={playing ? 'stop' : 'play'} label={playing ? t('Stoppen (Leertaste)') : t('Abspielen (Leertaste)')} onClick={playing ? onStop : onPlay} active={playing}/>
    <IconButton icon="loop" label={t('Wiederholt den Loop-Bereich oder den ganzen Song.')} onClick={() => onLoop(!loop)} active={loop}/>
    <span className="transport-time" ref={time}>{formatPosition(cursor, timeSignature)}</span>
    <label className="transport-bpm" title={t('Tempo in Viertelnoten pro Minute, auch in 6/8')}>
      <input
        type="number" min={20} max={300} step={1} disabled={!editable} value={draft ?? String(bpm)}
        onChange={event => setDraft(event.target.value)} onBlur={commitBpm}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); } }}
      />
      <span>BPM</span>
    </label>
    <span className="transport-meter">{timeSignature.join('/')}</span>
  </div>;
}
