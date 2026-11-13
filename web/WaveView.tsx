import { useEffect, useRef } from 'react';
import { SOUND_PLOT } from '../src/plots';
import { useT } from './i18n';
import { player } from './player';

export interface WaveImage { width: number; height: number; data: Uint8ClampedArray }

/**
 * The waveform and spectrogram of a sound effect: the very picture an agent gets from inspect_asset, so a person and
 * an agent look at the same thing. A playhead runs over it while the sound plays.
 */
export function WaveView({ image, seconds, stale }: { image: WaveImage | null; seconds: number; stale: boolean }) {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const playhead = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = canvas.current;
    if (!element || !image) return;
    element.width = image.width; element.height = image.height;
    element.getContext('2d')!.putImageData(new ImageData(image.data as Uint8ClampedArray<ArrayBuffer>, image.width, image.height), 0, 0);
  }, [image]);

  // The playhead moves outside React: sixty state updates a second would re-render the whole editor.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const time = player.soundTime();
      const line = playhead.current;
      if (line) {
        const visible = time >= 0 && seconds > 0;
        line.style.display = visible ? 'block' : 'none';
        if (visible) line.style.left = `${(SOUND_PLOT.plotX + Math.min(1, time / seconds) * SOUND_PLOT.plotW) / SOUND_PLOT.width * 100}%`;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [seconds]);

  return <div className={`wave-view${stale ? ' stale' : ''}`}>
    <canvas ref={canvas} role="img" aria-label={t('Wellenform und Spektrogramm')}/>
    <div className="wave-playhead" ref={playhead}/>
    {!image && <p className="wave-empty">{t('Sound wird berechnet …')}</p>}
  </div>;
}
