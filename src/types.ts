// Shared domain types. Browser-safe: no Node APIs, no imports with side effects.

export type AssetKind = 'sfx' | 'music';

// ---------------------------------------------------------------------------------------------------------------------
// Synth voice
// ---------------------------------------------------------------------------------------------------------------------

export type Wave = 'sine' | 'triangle' | 'saw' | 'square' | 'noise' | 'pink' | 'lfsr' | 'table' | 'sample';
export type LfoShape = 'sine' | 'triangle' | 'square' | 'random';
export type FilterType = 'off' | 'lp' | 'hp' | 'bp';
/** soft: plain tanh. tube: asymmetric and warm. hard: clipping. fold: wavefolding. All but soft are oversampled. */
export type DriveType = 'soft' | 'tube' | 'hard' | 'fold';
/** The material of the resonating body: it sets which partials ring and how fast the upper ones die. */
export type BodyMaterial = 'wood' | 'metal' | 'glass' | 'skin' | 'tube' | 'string';
/** classic: the original comb reverb. hall: early reflections into a dense, smooth tail. */
export type ReverbType = 'classic' | 'hall';

/**
 * One oscillator. level 0..1, semi in semitones, detune in cents, duty 0.05..0.95 (square only).
 * table: a single-cycle waveform (-1..1, 2-64 steps) played by wave 'table'. sample: the ID of a project sample
 * played by wave 'sample'; its root note sounds at the played pitch.
 */
export interface Osc { wave: Wave; level: number; semi: number; detune: number; duty: number; table: number[]; sample: string }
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
  /**
   * Pitch offset in semitones that moves from amount at note start to target within time seconds; curve shapes the
   * move (2 eases out like the classic drop, 1 is a straight line, below 1 accelerates); repeat (Hz) restarts it.
   */
  pitchEnv: { amount: number; time: number; target: number; curve: number; repeat: number };
  /** Portamento in seconds for notes marked as glides (~ in the notation). */
  glide: number;
  /**
   * Tracker-style instrument macros stepped at rate Hz: volume levels 0..1, pitch offsets in semitones and pulse
   * widths, each [] when unused. While the note is held the steps loop from index loop (-1 holds the last step);
   * at the note's end they jump to index release (-1 keeps going).
   */
  seq: { volume: number[]; pitch: number[]; duty: number[]; rate: number; loop: number; release: number };
  /** One LFO with four destinations: pitch in semitones, amp 0..1, cutoff in semitones, duty 0..0.45. */
  lfo: { shape: LfoShape; rate: number; delay: number; pitch: number; amp: number; cutoff: number; duty: number };
  /** Chip arpeggio: semitone offsets stepped at rate Hz; [] turns it off; without loop the last step is held. */
  arp: { steps: number[]; rate: number; loop: boolean };
  /** velocity: semitones the cutoff drops for the softest notes, so soft notes are darker. */
  filter: { type: FilterType; cutoff: number; resonance: number; envAmount: number; keyTrack: number; env: Adsr; velocity: number };
  /**
   * drive 0..1 with driveType, bits 1..16 (16 = off), downsample 1..64 (1 = off), tone: a low-pass in Hz after drive
   * and bit reduction (20000 = off), chorus 0..1, phaser 0..1 at phaserRate Hz.
   */
  fx: { drive: number; bits: number; downsample: number; chorus: number; phaser: number; phaserRate: number; driveType: DriveType; tone: number };
  /** Output gain in dB. */
  gain: number;
  /** Stacked copies of every tonal oscillator (1 = off), spread by up to detune cents: supersaw, hoover, thick basses. */
  unison: { voices: number; detune: number };
  /**
   * A resonating body after the voices: mix 0..1 (0 = off), freq the lowest partial in Hz, decay its ring time in
   * seconds, tone how strongly the upper partials sound, keyTrack how far freq follows the most recent note.
   */
  body: { material: BodyMaterial; mix: number; freq: number; decay: number; tone: number; keyTrack: number };
  /**
   * Seeded differences from note to note, so repeats do not sound identical: pitch in cents, level in dB (only
   * quieter), tone in semitones of cutoff, time as a share of decay and release, phase as the share of a cycle the
   * oscillators may start at.
   */
  vary: { pitch: number; level: number; tone: number; time: number; phase: number };
}

export interface Sends { reverb: number; delay: number }
export interface Master {
  /** dB */
  gain: number;
  /** predelay in seconds before the reverb answers. */
  reverb: { size: number; damp: number; level: number; type: ReverbType; predelay: number };
  /** time in seconds */
  delay: { time: number; feedback: number; level: number };
  limiter: boolean;
  /** dB the mix is pushed into a soft clipper before the limiter: louder and denser without pumping; 0 is off. */
  clip: number;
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
/**
 * start and length in ticks from the pattern start; pitch is a MIDI note number; velocity 1..127. (start, pitch) is
 * unique per pattern. Optional articulation: glide slides in from the previous note (patch glide time), vib adds
 * vibrato of that depth in semitones, bend moves the pitch by that many semitones over the note, ret retriggers the
 * note that many times within its length (rolls, ratchets), flam adds a soft grace hit just before it.
 */
export interface Note { start: number; length: number; pitch: number; velocity: number; glide?: boolean; vib?: number; bend?: number; ret?: number; flam?: boolean }
/**
 * How a pattern follows the song's chord track. chord: chord tones map to the same chord tones of the sounding chord
 * (a third stays a third), other notes move by scale steps with them. scale: the pattern moves by scale steps from
 * its reference root to the chord's root. root: the pattern moves in parallel by the root interval.
 */
export type FollowMode = 'chord' | 'scale' | 'root';
/** follow and chordRef: the pattern is written against chordRef (default: the tonic chord of the key) and follows the chord track. */
export interface Pattern { id: string; name: string; bars: number; notes: Note[]; follow?: FollowMode; chordRef?: string }
/** A pattern placed on its track; bar is 1-based; transpose (semitones) shifts this placement only. */
export interface Clip { bar: number; patternId: string; transpose?: number }
/**
 * One sound of a drum kit. Drum notes address a lane by its midi number (General MIDI percussion key).
 * pitch is the MIDI note the patch is played at, length the gate time in seconds; choke names a lane this hit cuts off.
 */
export interface DrumLane { id: string; name: string; midi: number; patch: Patch; pitch: number; length: number; gain: number; pan: number; choke?: string }
export interface DrumKit { lanes: DrumLane[] }

/**
 * Track parameters that can change over the song. volume: dB added to the track volume; pan: -1..1 replacing the
 * track pan; cutoff: semitones added to every filter cutoff; pitch: semitones added to every note; reverb and delay:
 * send levels 0..1 replacing the track sends.
 */
export type AutomationParam = 'volume' | 'pan' | 'cutoff' | 'pitch' | 'reverb' | 'delay';
/** bar is a song position counted from 1 (2.5 = the middle of bar 2). */
export interface AutomationPoint { bar: number; value: number }
/** Before the first point and after the last one the value holds. linear ramps between points, step jumps at them. */
export interface Automation { param: AutomationParam; points: AutomationPoint[]; curve: 'linear' | 'step' }
/** Three-band EQ: shelves below lowFreq and above highFreq, a peak at midFreq (gains in dB, q 0.3..8). */
export interface EqInsert { lowGain: number; lowFreq: number; midGain: number; midFreq: number; midQ: number; highGain: number; highFreq: number }
/** Compressor: threshold in dBFS, ratio n:1, attack and release in seconds, makeup gain in dB. */
export interface CompInsert { threshold: number; ratio: number; attack: number; release: number; makeup: number }
/** Sidechain ducking: the track drops by up to amount dB while source is loud and recovers within release seconds. */
export interface DuckInsert { source: string; amount: number; release: number }
export interface Inserts { eq?: EqInsert; comp?: CompInsert; duck?: DuckInsert }

interface TrackBase {
  id: string; name: string;
  /** dB */
  volume: number;
  pan: number; muted: boolean; locked: boolean; sends: Sends;
  patterns: Pattern[]; clips: Clip[];
  automation?: Automation[];
  inserts?: Inserts;
  /** Adaptive music: the intensity layer (1-4) from which this track sounds; untagged tracks belong to layer 1. */
  intensity?: number;
}
export type SynthTrack = TrackBase & { kind: 'synth'; patch: Patch; polyphony: number };
export type DrumTrack = TrackBase & { kind: 'drums'; kit: DrumKit };
export type Track = SynthTrack | DrumTrack;
export interface SongKey { tonic: string; scale: string }

/** One chord of the chord track: it starts at beat (1-based, fractions allowed) of bar and lasts until the next one. "." is no chord. */
export interface ChordSlot { bar: number; beat: number; symbol: string }
export type SectionKind = 'section' | 'stinger' | 'transition';
/** A named part of the song. energy 1-5 is the planned intensity; stingers and transitions are exported as one-shots. */
export interface PlanSection { name: string; from: number; to: number; energy?: number; kind?: SectionKind }
export type TrackRole = 'melody' | 'counter' | 'harmony' | 'pad' | 'arp' | 'bass' | 'drums' | 'percussion' | 'texture' | 'fx';
/** What a track is for, and the register it should stay in (note names such as C3). */
export interface PlanRole { trackId: string; role: TrackRole; low?: string; high?: string }
/** The composer's plan, kept with the song so the analysis can report where the music departs from it. */
export interface SongPlan { sections: PlanSection[]; roles: PlanRole[]; notes?: string }

export interface MusicDocument {
  kind: 'music'; schemaVersion: 1; seed: number;
  bpm: number;
  timeSignature: [number, number];
  key: SongKey;
  /** 0..0.6: the off-beat swingUnit note of every beat is delayed by this fraction of that note. Playback only. */
  swing: number;
  /** The note value swing delays: 16 (default) the second and fourth sixteenth of each beat, 8 the off-beat eighth. */
  swingUnit?: 8 | 16;
  bars: number;
  /** Inclusive 1-based bar range that repeats; null plays once. */
  loop: { from: number; to: number } | null;
  tracks: Track[];
  master: Master;
  /** The chord track: chord symbols or Roman numerals, sorted by position. Following patterns play along with it. */
  chords?: ChordSlot[];
  plan?: SongPlan;
}
export type AudioDocument = SfxDocument | MusicDocument;

// ---------------------------------------------------------------------------------------------------------------------
// Projects and assets
// ---------------------------------------------------------------------------------------------------------------------

export type ProfilePreset = 'chiptune-8bit' | 'chiptune-16bit' | 'synthwave' | 'lofi' | 'techno' | 'custom';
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

export type SfxCategory =
  | 'coin' | 'laser' | 'explosion' | 'powerup' | 'hit' | 'jump' | 'blip' | 'click' | 'alarm'
  | 'footstep' | 'confirm' | 'cancel' | 'whoosh' | 'creature' | 'glitch' | 'jingle' | 'magic' | 'impact' | 'random';
export type PatchValue = number | string | boolean | number[];
/** layerId for SFX; trackId for a synth track; trackId and laneId for one drum sound. */
export interface PatchTarget { layerId?: string; trackId?: string; laneId?: string }

export type Operation =
  // shared
  | { op: 'set_master'; gain?: number; reverb?: Partial<Master['reverb']>; delay?: Partial<Master['delay']>; limiter?: boolean; clip?: number }
  | (PatchTarget & { op: 'set_instrument'; preset?: string; patch?: Patch; kit?: string })
  | (PatchTarget & { op: 'patch_params'; params: Record<string, PatchValue> })
  // sound effects
  | { op: 'sfx_generate'; category: SfxCategory; seed?: number }
  /** lock lists patch parameters (dotted paths) the mutation must leave alone. */
  | { op: 'sfx_mutate'; amount?: number; seed?: number; layerIds?: string[]; lock?: string[] }
  | { op: 'add_layer'; id: string; name?: string; copyFrom?: string; preset?: string; patch?: Patch; pitch?: number; start?: number; length?: number; velocity?: number; gain?: number; pan?: number }
  | { op: 'update_layer'; layerId: string; name?: string; muted?: boolean; locked?: boolean; pitch?: number; start?: number; length?: number; velocity?: number; gain?: number; pan?: number; sends?: Partial<Sends> }
  | { op: 'remove_layer'; layerId: string }
  // music structure
  | { op: 'song_settings'; bpm?: number; timeSignature?: [number, number]; key?: SongKey; swing?: number; swingUnit?: 8 | 16; bars?: number; loop?: { from: number; to: number } | null }
  | { op: 'add_track'; id: string; name?: string; kind?: 'synth' | 'drums'; copyFrom?: string; preset?: string; patch?: Patch; kit?: string; index?: number }
  | { op: 'update_track'; trackId: string; name?: string; volume?: number; pan?: number; muted?: boolean; locked?: boolean; sends?: Partial<Sends>; polyphony?: number; intensity?: number | null }
  | { op: 'remove_track'; trackId: string }
  | { op: 'reorder_tracks'; trackIds: string[] }
  | { op: 'add_pattern'; trackId: string; id: string; name?: string; bars?: number; copyFrom?: string; follow?: FollowMode | 'off'; chordRef?: string }
  | { op: 'update_pattern'; trackId: string; patternId: string; name?: string; bars?: number; follow?: FollowMode | 'off'; chordRef?: string | null }
  | { op: 'remove_pattern'; trackId: string; patternId: string }
  | { op: 'arrange'; trackId: string; sequence?: string; clips?: Clip[]; from?: number }
  // harmony, plan and production
  | { op: 'set_chords'; progression: string; from?: number }
  | { op: 'set_plan'; sections?: PlanSection[]; roles?: PlanRole[]; notes?: string; chords?: string }
  | { op: 'set_automation'; trackId: string; param: AutomationParam; points?: string | AutomationPoint[]; curve?: 'linear' | 'step'; clear?: boolean }
  | { op: 'set_inserts'; trackId: string; eq?: Partial<EqInsert> | null; comp?: Partial<CompInsert> | null; duck?: Partial<DuckInsert> | null }
  // music notes
  | {
    op: 'write_notes'; trackId: string; patternId: string; lines: string[]; grid?: number; mode?: 'replace' | 'merge'; fromBar?: number; velocity?: number;
    /** Numbers in the lines are chord tones (1 3 5 7 9, 8 = root an octave up) or scale degrees instead of note names. */
    relativeTo?: 'chord' | 'scale';
    /** The octave of degree 1 for relativeTo (default 4). */
    octave?: number;
    /** Register for chord symbols in braces such as {Am7}: lowest and highest note names and the number of voices. */
    voicing?: { low?: string; high?: string; voices?: number };
  }
  | { op: 'write_drums'; trackId: string; patternId: string; lanes: Record<string, string>; grid?: number; mode?: 'replace' | 'merge'; fromBar?: number }
  | { op: 'edit_notes'; trackId: string; patternId: string; remove?: { start: number; pitch: number }[]; add?: Note[] }
  | {
    op: 'transform_notes'; trackId: string; patternId: string; bars?: { from: number; to: number }; transpose?: number; shift?: number; velocityScale?: number; velocityAdd?: number;
    /** Diatonic transposition by scale steps of the song key. */
    scaleSteps?: number;
    /** Mirror the pitches around this note (for example "E4"), staying in the key. */
    invert?: string;
    /** Play the selection backwards. */
    reverse?: boolean;
    /** Shift the order of the pitches by this many notes while the rhythm stays. */
    rotate?: number;
    /** Gate as a share of the time to the next note: 1 = legato, 0.5 = staccato. */
    legato?: number;
    /** Spread every chord: each next note starts this many ticks later (negative strums downwards). */
    strum?: number;
    /** Copies that repeat each note later and quieter. */
    echo?: { count: number; delay: number; decay?: number };
    /** Seeded random timing (ticks) and velocity changes, so repeats do not sound mechanical. */
    humanize?: { timing?: number; velocity?: number; seed?: number };
    /** Turn every chord into an arpeggio of rate ticks per note. */
    arpeggiate?: { rate: number; style?: 'up' | 'down' | 'updown' | 'random'; seed?: number };
  };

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
  /** RMS over the bars the track plays in: the level while it sounds; rmsDb averages the whole song. Balance with this. */
  activeRmsDb?: number;
  /** Sharpness of the track on its own in acum. */
  sharpness?: number | null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Listening notes and samples
// ---------------------------------------------------------------------------------------------------------------------

/** A note a person leaves while listening: what to change, where, and whether the agent has dealt with it. */
export interface Feedback {
  id: string; projectId: string; assetId: string;
  /** The revision that was playing when the note was written. */
  revisionId: string;
  text: string;
  rating?: 'up' | 'down';
  /** Song position (1-based bar) or sound-effect time in seconds the note refers to. */
  bar?: number; timeSec?: number;
  trackId?: string; layerId?: string;
  status: 'open' | 'resolved';
  /** What the agent changed in response, and in which revision. */
  resolution?: string; resolvedRevisionId?: string;
  createdAt: string; updatedAt: string;
}
/**
 * An imported audio sample of a project, played by oscillators with wave 'sample'. Edits are kept as settings, never
 * baked into the audio: trim (frames), fades (seconds), gain (dB), root (MIDI note the recording sounds at) and an
 * optional loop (frames within the trimmed region). source and license record where the audio came from.
 */
export interface SampleInfo {
  id: string; projectId: string; name: string;
  sampleRate: number; frames: number;
  root: number;
  trim: { start: number; end: number };
  loop: { start: number; end: number } | null;
  fadeIn: number; fadeOut: number; gain: number;
  source: string; license: string;
  createdAt: string;
}
/** A sample ready to play: trimmed, faded and scaled mono audio. */
export interface SampleData { data: Float32Array; sampleRate: number; root: number; loopStart: number; loopEnd: number }
/** A musical observation of the critic, phrased as the change that would fix it. */
export interface CriticFinding { code: string; trackId?: string; bars?: string; message: string }
export interface PlanReport {
  /** Planned chords that the notes do not play (only mismatches). */
  chords: { bar: number; beat: number; planned: string; heard: string }[];
  /** Every planned section with its measured level. */
  sections: { name: string; from: number; to: number; energy?: number; energyDb: number }[];
  /** Planned registers that tracks leave (only tracks with notes outside); an empty planned bound is open. */
  registers: { trackId: string; role: TrackRole; planned: [string, string]; actual: [string, string]; outside: number }[];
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
  /** Psychoacoustic sharpness of the whole render in acum (about 1-1.6 mellow, 1.6-2.4 bright, above 3 harsh, white noise is about 3); null when silent. */
  sharpness?: number | null;
  sfx?: {
    attackMs: number; decayMs: number;
    /** 0 = pure tone, 1 = noise */
    noisiness: number;
    pitch: { startHz: number | null; endHz: number | null; contourHz: (number | null)[] };
  };
  music?: {
    chords: string[];
    /** The chord of every bar as a Roman numeral of the key ("?" when it fits none). */
    romans?: string[];
    energyDb: number[];
    inKeyPct: number;
    outOfKey: { trackId: string; bar: number; note: string }[];
    clashes: { bar: number; beat: number; a: string; b: string; beats: number }[];
    tracks: TrackStats[];
    /**
     * jumpDb: the level step at the seam; typicalJumpDb: the median step between neighbouring bars inside the song;
     * clickDb: how far the sample step at the seam exceeds every step of the music around it (6 dB or more is a click).
     */
    loopSeam: { jumpDb: number; ok: boolean; typicalJumpDb?: number; clickDb?: number } | null;
    plan?: PlanReport;
    critic?: { metrics: Record<string, number | string | null>; findings: CriticFinding[] };
    /** Share of each track that stays audible above the rest of the mix, and the track that masks it most. */
    audibility?: { id: string; audibilityPct: number; maskedBy: string | null }[];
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
