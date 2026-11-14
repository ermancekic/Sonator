// Pure arrangement math: where a clip may go, moving and duplicating clips, and the next free IDs.
import type { Clip, MusicDocument, Track } from '../src/types';

/** Bar range a clip covers, inclusive. */
export interface Span { from: number; to: number }

const lengthOf = (track: Track, patternId: string) => track.patterns.find(pattern => pattern.id === patternId)?.bars ?? 1;
const sorted = (clips: Clip[]) => [...clips].sort((a, b) => a.bar - b.bar);

export function clipSpan(track: Track, clip: Clip): Span {
  return { from: clip.bar, to: clip.bar + lengthOf(track, clip.patternId) - 1 };
}

/** The clip that sounds on a bar, if any; a clip of a two-bar pattern covers its bar and the next. */
export function clipAt(track: Track, bar: number): Clip | undefined {
  return track.clips.find(clip => { const span = clipSpan(track, clip); return bar >= span.from && bar <= span.to; });
}

/** Whether a pattern of `bars` bars fits at `bar` without overlapping other clips or passing the end of the song. */
export function fits(track: Track, bars: number, bar: number, songBars: number, ignoreBar?: number): boolean {
  if (!Number.isInteger(bar) || bar < 1 || bar + bars - 1 > songBars) return false;
  return track.clips.every(clip => {
    if (clip.bar === ignoreBar) return true;
    const span = clipSpan(track, clip);
    return bar + bars - 1 < span.from || bar > span.to;
  });
}

/** The clips after placing a pattern at a bar, or null when it does not fit there. */
export function placeClip(track: Track, patternId: string, bar: number, songBars: number): Clip[] | null {
  if (!fits(track, lengthOf(track, patternId), bar, songBars)) return null;
  return sorted([...track.clips, { bar, patternId }]);
}

/** The clips after moving the clip on `fromBar` to `toBar`, or null when it does not fit there. */
export function moveClip(track: Track, fromBar: number, toBar: number, songBars: number): Clip[] | null {
  const clip = track.clips.find(entry => entry.bar === fromBar);
  if (!clip || fromBar === toBar || !fits(track, lengthOf(track, clip.patternId), toBar, songBars, fromBar)) return null;
  return sorted(track.clips.map(entry => entry === clip ? { ...entry, bar: toBar } : entry));
}

export const removeClip = (track: Track, bar: number): Clip[] => track.clips.filter(clip => clip.bar !== bar);

/** A copy of a clip, with its transposition, at the first place after it where it fits. */
export function duplicateClip(track: Track, bar: number, songBars: number): { clips: Clip[]; bar: number } | null {
  const clip = track.clips.find(entry => entry.bar === bar);
  if (!clip) return null;
  const length = lengthOf(track, clip.patternId);
  for (let candidate = bar + length; candidate + length - 1 <= songBars; candidate++) {
    if (fits(track, length, candidate, songBars)) return { clips: sorted([...track.clips, { ...clip, bar: candidate }]), bar: candidate };
  }
  return null;
}

/** The first bar from `bar` on where a pattern of `bars` bars fits, or null. */
export function firstFit(track: Track, bars: number, bar: number, songBars: number): number | null {
  for (let candidate = Math.max(1, bar); candidate + bars - 1 <= songBars; candidate++) if (fits(track, bars, candidate, songBars)) return candidate;
  return null;
}

/** A, B, … Z, then A2, B2, … : short IDs read best in sequences. */
export function nextPatternId(track: Track): string {
  const taken = new Set(track.patterns.map(pattern => pattern.id));
  for (let round = 1; ; round++) {
    for (let letter = 0; letter < 26; letter++) {
      const id = `${String.fromCharCode(65 + letter)}${round > 1 ? round : ''}`;
      if (!taken.has(id)) return id;
    }
  }
}

/** `base`, then `base-2`, `base-3`, … until no track has the ID. */
export function nextTrackId(doc: MusicDocument, base: string): string {
  const taken = new Set(doc.tracks.map(track => track.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** The bar (1-based) under a pixel position of a lane whose bars are `zoom` pixels wide. */
export const barAt = (x: number, zoom: number) => Math.max(1, Math.floor(x / zoom) + 1);

/** The last bar any clip of the song reaches; the song cannot be shorter. */
export function lastUsedBar(doc: MusicDocument): number {
  let last = 0;
  for (const track of doc.tracks) for (const clip of track.clips) last = Math.max(last, clipSpan(track, clip).to);
  return last;
}
