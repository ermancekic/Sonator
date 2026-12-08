// The colours and type the note editors paint with. Canvas cannot read CSS custom properties cheaply, so these are
// copies: THEME of the studio tokens in studio.css, DATA of Sonator's data colours at the top of styles.css. Keep the
// values equal when either file changes.

export const THEME = {
  surfaceSunken: '#0e1416',
  surfaceBase: '#12171a',
  surfacePanel: '#161b1e',
  surfaceRaised: '#1e262a',
  surfaceHover: '#262f34',
  surfaceActive: '#2d373c',
  lineSoft: '#20262a',
  line: '#282f33',
  lineHover: '#46525a',
  textStrong: '#e9eef0',
  text: '#d3dade',
  textMuted: '#9cacb5',
  accent: '#c2e79b',
} as const;

export const DATA = {
  /** Synth notes: the family green; a selected note is lighter. */
  synth: THEME.accent,
  synthSelected: '#eaf8d6',
  /** Drum hits: amber; accented hits lighter, ghost notes faded. */
  drums: '#e8b270',
  drumsAccent: '#fbe2bd',
  drumsGhost: 'rgb(232 178 112 / 0.45)',
  /** The selection rectangle follows the play position colour. */
  marquee: '#e8b270',
  /** Darkens rows outside the song key, and the area after the end of a pattern. */
  outOfKey: 'rgb(0 0 0 / 0.28)',
  outside: 'rgb(8 11 13 / 0.62)',
  /** The dark left edge that separates touching notes. */
  noteEdge: 'rgb(17 21 24 / 0.75)',
} as const;

/** studio.css registers DM Sans as 'DM Sans Variable'; the plain name only matches a locally installed copy. */
export const CANVAS_FONT = '"DM Sans Variable", "DM Sans", system-ui, sans-serif';
