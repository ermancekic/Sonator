import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { player } from './player';

/** True while a song plays; re-renders the caller when that changes. */
export const useSongPlaying = () => useSyncExternalStore(player.subscribe, () => player.playing === 'song');

/**
 * Calls `onFrame` with the song tick on every animation frame while a song plays, and once with -1 when it stops.
 * Callers move a DOM element or repaint a canvas directly: sixty React updates a second would re-render the editor.
 */
export function usePlayhead(onFrame: (tick: number) => void) {
  const playing = useSongPlaying();
  const callback = useRef(onFrame);
  callback.current = onFrame;
  useEffect(() => {
    if (!playing) { callback.current(-1); return; }
    let frame = 0, last = -1;
    const loop = () => {
      const tick = player.songTick();
      // Right after a restart the worker has not answered yet; keep the last position instead of blinking.
      if (tick >= 0) last = tick;
      callback.current(last);
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [playing]);
}

export interface CanvasView { width: number; height: number; scrollLeft: number; scrollTop: number }

/**
 * A canvas the size of a scroll container's visible area that repaints when the container scrolls, resizes or the
 * caller re-renders. The container holds a spacer of the full content size, so scrolling stays native while the
 * canvas only paints what is visible: a long pattern never needs a canvas thousands of pixels wide.
 */
export function useCanvasView(draw: (context: CanvasRenderingContext2D, view: CanvasView) => void) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const frame = useRef(0);
  const paint = useCallback(() => {
    frame.current = 0;
    const scroll = scrollRef.current, canvas = canvasRef.current;
    if (!scroll || !canvas) return;
    const width = scroll.clientWidth, height = scroll.clientHeight, ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
      canvas.style.width = `${width}px`; canvas.style.height = `${height}px`;
    }
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    drawRef.current(context, { width, height, scrollLeft: scroll.scrollLeft, scrollTop: scroll.scrollTop });
  }, []);
  const redraw = useCallback(() => { if (!frame.current) frame.current = requestAnimationFrame(paint); }, [paint]);
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const observer = new ResizeObserver(redraw);
    observer.observe(scroll);
    scroll.addEventListener('scroll', redraw, { passive: true });
    return () => {
      observer.disconnect();
      scroll.removeEventListener('scroll', redraw);
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [redraw]);
  // The draw function closes over the latest props, so every render asks for one repaint.
  useLayoutEffect(() => { redraw(); });
  return { scrollRef, canvasRef, redraw };
}
