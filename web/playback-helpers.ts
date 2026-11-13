// Pure playback math and small document builders, shared by the player, the editors and their tests.
import { DEFAULT_MASTER } from '../src/presets';
import { PPQ } from '../src/types';
import type { DrumLane, MusicDocument, Patch, SfxDocument } from '../src/types';

/** What the render worker reports when a song starts: enough to turn played frames into a song position. */
export interface StreamInfo {
  /** Song frame playback started at. */
  startFrame: number;
  framesPerTick: number;
  loopStart: number;
  loopEnd: number;
  songEnd: number;
  looping: boolean;
}

/** The song frame that sounds after `played` frames of a stream, following the loop the way the renderer does. */
export function songFrameAt(played: number, info: StreamInfo): number {
  const frame = info.startFrame + Math.max(0, played);
  if (!info.looping) return Math.min(frame, info.songEnd);
  // Started inside or before the loop: wrap at its end. Started behind it: play to the end of the song first.
  const wrapAt = info.startFrame < info.loopEnd ? info.loopEnd : info.songEnd;
  if (frame < wrapAt) return frame;
  const length = Math.max(1, info.loopEnd - info.loopStart);
  return info.loopStart + ((frame - wrapAt) % length);
}
export const songTickAt = (played: number, info: StreamInfo) => songFrameAt(played, info) / info.framesPerTick;

export const ticksPerBar = (timeSignature: [number, number]) => PPQ * 4 * timeSignature[0] / timeSignature[1];
export const ticksPerBeat = (timeSignature: [number, number]) => PPQ * 4 / timeSignature[1];

/** A song position as bar.beat.sixteenth, all counted from 1. */
export function formatPosition(tick: number, timeSignature: [number, number]): string {
  const bar = ticksPerBar(timeSignature), beat = ticksPerBeat(timeSignature);
  const whole = Math.max(0, Math.floor(tick));
  const inBar = whole % bar;
  return `${Math.floor(whole / bar) + 1}.${Math.floor(inBar / beat) + 1}.${Math.floor((inBar % beat) / (PPQ / 4)) + 1}`;
}
export const secondsPerTick = (bpm: number) => 60 / (bpm * PPQ);

/** A one-layer sound that plays a patch once: what you hear when you click a key or audition an instrument. */
export function auditionDocument(patch: Patch, pitch: number, options: { length?: number; velocity?: number; gain?: number; pan?: number } = {}): SfxDocument {
  return {
    kind: 'sfx', schemaVersion: 1, seed: 1,
    layers: [{
      id: 'audition', name: 'Audition', muted: false, locked: false, patch,
      pitch, start: 0, length: options.length ?? 0.3, velocity: options.velocity ?? 100,
      gain: options.gain ?? 0, pan: options.pan ?? 0, sends: { reverb: 0, delay: 0 },
    }],
    master: { ...DEFAULT_MASTER, reverb: { ...DEFAULT_MASTER.reverb }, delay: { ...DEFAULT_MASTER.delay } },
  };
}
export const drumAudition = (lane: DrumLane, volume = 0, velocity = 100) =>
  auditionDocument(lane.patch, lane.pitch, { length: lane.length, velocity, gain: Math.max(-60, Math.min(12, lane.gain + volume)), pan: lane.pan });

/** The tracks that sound when some are soloed: the soloed ones, muted or not; otherwise undefined for "as written". */
export function soloFilter(doc: MusicDocument, solo: ReadonlySet<string>): string[] | undefined {
  const ids = doc.tracks.filter(track => solo.has(track.id)).map(track => track.id);
  return ids.length ? ids : undefined;
}
