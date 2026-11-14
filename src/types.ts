// Shared domain types. Browser-safe: no Node APIs, no imports with side effects.

export type AssetKind = 'sfx' | 'music';

// ---------------------------------------------------------------------------------------------------------------------
// Synth voice
// ---------------------------------------------------------------------------------------------------------------------

export type Wave = 'sine' | 'triangle' | 'saw' | 'square' | 'noise' | 'pink' | 'lfsr';
export type LfoShape = 'sine' | 'triangle' | 'square' | 'random';
export type FilterType = 'off' | 'lp' | 'hp' | 'bp';

/** One oscillator. level 0..1, semi in semitones, detune in cents, duty 0.05..0.95 (square only). */
export interface Osc { wave: Wave; level: number; semi: number; detune: number; duty: number }
/** Times in seconds, sustain as a level 0..1. */
export interface Adsr { attack: number; decay: number; sustain: number; release: number }

/**
 * One synth voice definition. SFX layers, track instruments and drum lanes all use it.
 * Every numeric field has a range, default and unit in PATCH_PARAMS (src/patch.ts).
 */
export interface Patch {
  osc1: Osc;
  osc2: Osc;
  /** Phase modulation of osc1 by osc2 (index); 0 turns it off. */
  fm: number;
  amp: Adsr;
  /** Pitch offset in semitones at note start that eases to 0 within time seconds. */
  pitchEnv: { amount: number; time: number };
  /** One LFO with four destinations: pitch in semitones, amp 0..1, cutoff in semitones, duty 0..0.45. */
  lfo: { shape: LfoShape; rate: number; delay: number; pitch: number; amp: number; cutoff: number; duty: number };
  /** Chip arpeggio: semitone offsets stepped at rate Hz; [] turns it off; without loop the last step is held. */
  arp: { steps: number[]; rate: number; loop: boolean };
  filter: { type: FilterType; cutoff: number; resonance: number; envAmount: number; keyTrack: number; env: Adsr };
  /** drive 0..1, bits 1..16 (16 = off), downsample 1..64 (1 = off), chorus 0..1. */
  fx: { drive: number; bits: number; downsample: number; chorus: number };
  /** Output gain in dB. */
  gain: number;
}

export interface Sends { reverb: number; delay: number }
export interface Master {
  /** dB */
  gain: number;
  reverb: { size: number; damp: number; level: number };
  /** time in seconds */
  delay: { time: number; feedback: number; level: number };
  limiter: boolean;
}

// ---------------------------------------------------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------------------------------------------------

/**
 * One layer of a sound effect: a patch played once. pitch is a MIDI note number (69 = A4, fractions allowed),
 * start and length (gate time) are seconds, velocity 1..127, gain in dB, pan -1..1.
 */
export interface SfxLayer {
  id: string; name: string; muted: boolean; locked: boolean;
  patch: Patch;
  pitch: number; start: number; length: number; velocity: number;
  gain: number; pan: number; sends: Sends;
}
/** The length of a sound effect is derived: last release plus the effect tail, at most SFX_MAX_SECONDS. */
export interface SfxDocument { kind: 'sfx'; schemaVersion: 1; seed: number; layers: SfxLayer[]; master: Master }

/** Ticks per quarter note. */
export const PPQ = 96;
/** start and length in ticks from the pattern start; pitch is a MIDI note number; velocity 1..127. (start, pitch) is unique per pattern. */
export interface Note { start: number; length: number; pitch: number; velocity: number }
export interface Pattern { id: string; name: string; bars: number; notes: Note[] }
/** A pattern placed on its track; bar is 1-based. */
export interface Clip { bar: number; patternId: string }
/**
 * One sound of a drum kit. Drum notes address a lane by its midi number (General MIDI percussion key).
 * pitch is the MIDI note the patch is played at, length the gate time in seconds; choke names a lane this hit cuts off.
 */
export interface DrumLane { id: string; name: string; midi: number; patch: Patch; pitch: number; length: number; gain: number; pan: number; choke?: string }
export interface DrumKit { lanes: DrumLane[] }
interface TrackBase {
  id: string; name: string;
  /** dB */
  volume: number;
  pan: number; muted: boolean; locked: boolean; sends: Sends;
  patterns: Pattern[]; clips: Clip[];
}
export type SynthTrack = TrackBase & { kind: 'synth'; patch: Patch; polyphony: number };
export type DrumTrack = TrackBase & { kind: 'drums'; kit: DrumKit };
export type Track = SynthTrack | DrumTrack;
export interface SongKey { tonic: string; scale: string }
export interface MusicDocument {
  kind: 'music'; schemaVersion: 1; seed: number;
  bpm: number;
  timeSignature: [number, number];
  key: SongKey;
  /** 0..0.6: every second sixteenth is delayed by this fraction of a sixteenth. Playback only. */
  swing: number;
  bars: number;
  /** Inclusive 1-based bar range that repeats; null plays once. */
  loop: { from: number; to: number } | null;
  tracks: Track[];
  master: Master;
}
export type AudioDocument = SfxDocument | MusicDocument;

// ---------------------------------------------------------------------------------------------------------------------
// Projects and assets
// ---------------------------------------------------------------------------------------------------------------------

export type ProfilePreset = 'chiptune-8bit' | 'chiptune-16bit' | 'synthwave' | 'lofi' | 'custom';
/** The sound profile of a project: the audio counterpart of a visual style guide. */
export interface SoundProfile {
  preset: ProfilePreset;
  sampleRate: 44100 | 48000;
  loudness: { musicLufs: number; sfxPeakDb: number };
  defaults: { bpm: number; key: SongKey; timeSignature: [number, number] };
  /** Hard errors only when locked; warnings otherwise. */
  constraints: { allowedWaves?: Wave[]; maxTracks?: number; locked: boolean };
  /** Project instruments, addressable by name wherever a preset is accepted. */
  bank: { name: string; patch: Patch }[];
  /** Free text: mood, references, what the game needs. */
  direction: string;
}
/** What GET /api/presets and list_presets offer: built-in profiles, instruments, drum kits and SFX generators. */
export interface PresetInfo { name: string; group: string; description: string }
export interface PresetCatalog {
  profiles: Record<ProfilePreset, SoundProfile>;
  instruments: PresetInfo[];
  kits: PresetInfo[];
  sfxCategories: { id: SfxCategory; description: string }[];
}
export interface Project { id: string; name: string; profile: SoundProfile; createdAt: string }
/** A project with what its overview card shows. */
export interface ProjectOverview extends Project { assetCount: number; updatedAt: string; previews: { id: string; name: string; headRevisionId: string }[] }
/** Cheap facts about the head revision, shown in lists without rendering. */
export interface AssetInfo { durationSec: number; layers?: number; tracks?: number; bars?: number; bpm?: number; key?: string; notes?: number }
export interface Asset {
  id: string;
  projectId: string;
  name: string;
  kind: AssetKind;
  tags: string[];
  headRevisionId: string;
  sourceAssetId?: string;
  info: AssetInfo;
  createdAt: string;
  updatedAt: string;
}
export interface Issue { code: string; severity: 'error' | 'warning'; message: string; layerId?: string; trackId?: string; patternId?: string; bar?: number }
/** Structural validation of a document. Audio-level findings (clipping, silence) come from the analysis of a render. */
export interface ValidationReport { valid: boolean; issues: Issue[]; info: AssetInfo }
/**
 * What an edit changed. content lists changed layers (SFX) or changed tracks with the song bars that sound different
 * (music, on the flattened timeline, so an edit to a reused pattern lists every bar it is placed on).
 */
export interface AudioDiff {
  content: { id: string; bars?: string; notesAdded: number; notesRemoved: number }[];
  instruments: string[];
  mix: string[];
  settings: string[];
  structure: string[];
}
export interface Revision {
  id: string;
  assetId: string;
  parentId: string | null;
  document: AudioDocument;
  label: string;
  actor: 'human' | 'agent' | 'import';
  runId?: string;
  operations: Operation[];
  validation: ValidationReport;
  createdAt: string;
}
export type RevisionSummary = Pick<Revision, 'id' | 'assetId' | 'parentId' | 'label' | 'actor' | 'createdAt'>;
export interface AssetDetail { asset: Asset; revision: Revision }

// ---------------------------------------------------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------------------------------------------------

export interface EditScope {
  /** Writable SFX layers; omitted means every layer. */
  layerIds?: string[];
  /** Writable tracks; omitted means every track. */
  trackIds?: string[];
  /** Writable song bars (inclusive, 1-based); omitted means every bar. */
  bars?: { from: number; to: number };
  /** Adding, removing or reordering layers, tracks and patterns, and changing the arrangement. */
  allowStructureChanges?: boolean;
  /** Patches, kits and their parameters. */
  allowInstrumentChanges?: boolean;
  /** Gains, pans, sends, mutes and the master bus. */
  allowMixChanges?: boolean;
  /** Tempo, time signature, key, swing, song length and loop. */
  allowSongSettings?: boolean;
}

export type SfxCategory = 'coin' | 'laser' | 'explosion' | 'powerup' | 'hit' | 'jump' | 'blip' | 'click' | 'alarm' | 'random';
export type PatchValue = number | string | boolean | number[];
/** layerId for SFX; trackId for a synth track; trackId and laneId for one drum sound. */
export interface PatchTarget { layerId?: string; trackId?: string; laneId?: string }

export type Operation =
  // shared
  | { op: 'set_master'; gain?: number; reverb?: Partial<Master['reverb']>; delay?: Partial<Master['delay']>; limiter?: boolean }
  | (PatchTarget & { op: 'set_instrument'; preset?: string; patch?: Patch; kit?: string })
  | (PatchTarget & { op: 'patch_params'; params: Record<string, PatchValue> })
  // sound effects
  | { op: 'sfx_generate'; category: SfxCategory; seed?: number }
  | { op: 'sfx_mutate'; amount?: number; seed?: number; layerIds?: string[] }
  | { op: 'add_layer'; id: string; name?: string; copyFrom?: string; preset?: string; patch?: Patch; pitch?: number; start?: number; length?: number; velocity?: number; gain?: number; pan?: number }
  | { op: 'update_layer'; layerId: string; name?: string; muted?: boolean; locked?: boolean; pitch?: number; start?: number; length?: number; velocity?: number; gain?: number; pan?: number; sends?: Partial<Sends> }
  | { op: 'remove_layer'; layerId: string }
  // music structure
  | { op: 'song_settings'; bpm?: number; timeSignature?: [number, number]; key?: SongKey; swing?: number; bars?: number; loop?: { from: number; to: number } | null }
  | { op: 'add_track'; id: string; name?: string; kind?: 'synth' | 'drums'; copyFrom?: string; preset?: string; patch?: Patch; kit?: string; index?: number }
  | { op: 'update_track'; trackId: string; name?: string; volume?: number; pan?: number; muted?: boolean; locked?: boolean; sends?: Partial<Sends>; polyphony?: number }
  | { op: 'remove_track'; trackId: string }
  | { op: 'reorder_tracks'; trackIds: string[] }
  | { op: 'add_pattern'; trackId: string; id: string; name?: string; bars?: number; copyFrom?: string }
  | { op: 'update_pattern'; trackId: string; patternId: string; name?: string; bars?: number }
  | { op: 'remove_pattern'; trackId: string; patternId: string }
  | { op: 'arrange'; trackId: string; sequence?: string; clips?: Clip[]; from?: number }
  // music notes
  | { op: 'write_notes'; trackId: string; patternId: string; lines: string[]; grid?: number; mode?: 'replace' | 'merge'; fromBar?: number; velocity?: number }
  | { op: 'write_drums'; trackId: string; patternId: string; lanes: Record<string, string>; grid?: number; mode?: 'replace' | 'merge'; fromBar?: number }
  | { op: 'edit_notes'; trackId: string; patternId: string; remove?: { start: number; pitch: number }[]; add?: Note[] }
  | { op: 'transform_notes'; trackId: string; patternId: string; bars?: { from: number; to: number }; transpose?: number; shift?: number; velocityScale?: number; velocityAdd?: number };

export interface ApplyRequest {
  expectedRevision: string;
  requestId: string;
  label?: string;
  actor?: 'human' | 'agent';
  runId?: string;
  editScope: EditScope;
  operations: Operation[];
}
export interface ApplyResult { asset: Asset; revision: Revision; diff: AudioDiff }

export interface CreateAssetInput {
  projectId: string;
  name: string;
  kind: AssetKind;
  tags?: string[];
  /** SFX: start from a generated sound instead of one empty layer. */
  category?: SfxCategory;
  seed?: number;
  layers?: { id: string; name?: string; preset?: string }[];
  /** Music: song settings, defaulting to the project profile. */
  bpm?: number;
  key?: SongKey;
  timeSignature?: [number, number];
  bars?: number;
  tracks?: { id: string; name?: string; kind?: 'synth' | 'drums'; preset?: string; kit?: string }[];
  sourceAssetId?: string;
  runId?: string;
}

// ---------------------------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------------------------

export interface Review { revisionId: string; observations: string; issues: string[]; createdAt: string }
export interface SoundRun {
  id: string;
  projectId: string;
  assetId?: string;
  prompt: string;
  status: 'active' | 'completed' | 'needs_review' | 'cancelled' | 'interrupted';
  reviews: Review[];
  inspectedRevisionId?: string;
  /** Technical errors the latest inspection of inspectedRevisionId found in the rendered audio. */
  inspectionErrors?: number;
  batchCount: number;
  createdAt: string;
  updatedAt: string;
}
export type McpAgent = 'claude' | 'codex' | 'antigravity';
export interface McpAgentStatus { connected: boolean; sessions: number; lastSeenAt: string | null }
export interface McpStatus {
  running: boolean;
  endpoint: string;
  startedAt: string | null;
  requests: number;
  toolCalls: number;
  activeRequests: number;
  lastRequestAt: string | null;
  agents: Record<McpAgent, McpAgentStatus>;
}

// ---------------------------------------------------------------------------------------------------------------------
// Analysis of rendered audio
// ---------------------------------------------------------------------------------------------------------------------

/** Band order everywhere: sub (<60 Hz), bass (60–250), low-mid (250–500), mid (500–2k), high-mid (2k–6k), high (>6k). */
export const BAND_NAMES = ['sub', 'bass', 'lowMid', 'mid', 'highMid', 'high'] as const;
export interface TrackStats {
  id: string; notes: number; range: [string, string] | null;
  /** Set on synth tracks that only play noise: they do not count for chords, key fit or clashes. */
  unpitched?: boolean;
  density: number; maxPolyphony: number;
  peakDb: number; rmsDb: number; centroidHz: number; bandsDb: number[]; activeBars: string;
}
export interface AnalysisReport {
  sampleRate: number;
  durationSec: number;
  /** false when an issue has severity error */
  valid: boolean;
  issues: Issue[];
  level: { peakDb: number; rmsDb: number; lufs: number | null; clippedSamples: number; limiterReductionDb: number };
  silence: { leadMs: number; tailMs: number };
  spectrum: { centroidHz: number; bandsDb: number[] };
  sfx?: {
    attackMs: number; decayMs: number;
    /** 0 = pure tone, 1 = noise */
    noisiness: number;
    pitch: { startHz: number | null; endHz: number | null; contourHz: (number | null)[] };
  };
  music?: {
    chords: string[];
    energyDb: number[];
    inKeyPct: number;
    outOfKey: { trackId: string; bar: number; note: string }[];
    clashes: { bar: number; beat: number; a: string; b: string; beats: number }[];
    tracks: TrackStats[];
    loopSeam: { jumpDb: number; ok: boolean } | null;
  };
  /** With compareTo: [before, after] per changed headline number. */
  delta?: Record<string, [number, number]>;
}

/** Pull-based renderer: fills left/right with the next frames and returns how many it wrote (less than asked at the end). */
export interface Renderer {
  /** null for a looping song, which never ends */
  readonly totalFrames: number | null;
  process(left: Float32Array, right: Float32Array, frames: number): number;
  /** Music only: jump to a tick on the song timeline. */
  seek(tick: number): void;
}
