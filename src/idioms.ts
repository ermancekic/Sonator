// Browser-safe. A library of idiomatic snippets in Sonator's notation: drum grooves and fills, bass lines, arpeggios
// and comping written as chord tones that follow the chord track, melodic motifs in scale degrees, chord progressions
// as Roman numerals and layer recipes for sound effects. Agents start from these instead of inventing every pattern.
//
// Drum lanes use the lane IDs every built-in kit shares (kick, snare, clap, rim, hat, openhat, tom-low, tom-mid,
// tom-high, crash, ride, cowbell, shaker). With relativeTo 'chord' a number is a tone of the chord being played:
// 1 root, 3 third, 5 fifth, 7 seventh, 2/4/6 the scale steps between, 8 the root an octave up, 9 the ninth, 10 and 12
// the third and fifth above the octave, -5 the fifth below the root. With relativeTo 'scale' it is a scale degree of
// the key (pentatonic and blues keys count the steps of their major or minor scale). b and # read against the major
// scale unless the key or chord already alters that step, as Roman numerals do: b3 is a minor third and b7 a minor
// seventh in every key, #7 the leading tone in minor, b2 the flat second. Roman numerals count the key's own scale steps.

export type IdiomKind = 'groove' | 'bass' | 'arp' | 'comping' | 'melody' | 'fill' | 'transition' | 'progression' | 'sfx';

export interface Idiom {
  /** Unique kebab-case ID. */
  id: string;
  kind: IdiomKind;
  name: string;
  /** What it is, when to use it, what to vary (1-2 sentences). */
  description: string;
  /** Genres and moods, lower case. */
  tags: string[];
  bpm?: [number, number];
  /** Default [4, 4]. */
  timeSignature?: [number, number];
  /** Length of the pattern or progression in bars; 0 for sound-effect recipes. */
  bars: number;
  /** write_drums lanes. */
  drums?: Record<string, string>;
  /** write_notes lines. */
  lines?: string[];
  grid?: number;
  /** Numbers in lines are chord tones or scale degrees. */
  relativeTo?: 'chord' | 'scale';
  /** Octave of degree 1. */
  octave?: number;
  /** What add_pattern or update_pattern should set so the pattern plays along with the chord track. */
  follow?: 'chord' | 'scale' | 'root';
  /** set_chords text for kind progression: Roman numerals, so it fits any key. */
  progression?: string;
  /** The scale a progression or melody is meant for (major, minor, dorian ...). */
  scale?: string;
  /** Kind sfx: layers whose params are patch_params dotted paths, applied to a fresh layer. */
  layers?: { id: string; name: string; pitch: number; start?: number; length: number; gain?: number; params: Record<string, number | string | boolean | number[]> }[];
}

// ---------------------------------------------------------------------------------------------------------------------
// Drum grooves
// ---------------------------------------------------------------------------------------------------------------------

const GROOVES: Idiom[] = [
  {
    id: 'rock-beat', kind: 'groove', name: 'Rock beat',
    description: 'Kick on 1 and 3 with a push on the "and" of 3, snare on 2 and 4, accented eighth hats; the second bar opens the hat into the loop. The default for rock, chiptune action and overworld themes; double the hats to sixteenths for more drive.',
    tags: ['rock', 'pop', 'chiptune', 'synthwave', 'overworld', 'heroic', 'adventure', 'driving'], bpm: [100, 150], bars: 2,
    drums: {
      kick: 'x-------x-x-----|x-------x-x---x-',
      snare: '----x-------x---|----x-------x---',
      hat: 'X-x-X-x-X-x-X-x-|X-x-X-x-X-x-X---',
      openhat: '----------------|--------------x-',
    },
  },
  {
    id: 'half-time', kind: 'groove', name: 'Half-time',
    description: 'Snare only on beat 3, kick on 1 with pushes around it: heavy and spacious. Slow (70-95 bpm) it is a brooding rock or cinematic beat; at 140-170 bpm it is the half-time feel of trap, dubstep and boss intros.',
    tags: ['rock', 'cinematic', 'tense', 'boss', 'dark', 'heavy', 'trap'], bpm: [70, 95], bars: 2,
    drums: {
      kick: 'x-----x---x-----|x---------x---x-',
      snare: '--------X-------|--------X------o',
      hat: 'X-x-X-x-X-x-X-x-|X-x-X-x-X-x-X-x-',
    },
  },
  {
    id: 'four-on-the-floor', kind: 'groove', name: 'Four on the floor (house)',
    description: 'Kick on every beat, clap on 2 and 4, open hats on the off-beats and soft sixteenth hats between them. House, disco and upbeat menus; drop the kick for a breakdown.',
    tags: ['house', 'disco', 'dance', 'edm', 'menu', 'upbeat', 'party'], bpm: [118, 128], bars: 1,
    drums: {
      kick: 'x---x---x---x---',
      clap: '----x-------x---',
      hat: 'xo-oxo-oxo-oxo-o',
      openhat: '--x---x---x---x-',
    },
  },
  {
    id: 'techno-drive', kind: 'groove', name: 'Techno drive',
    description: 'Four-on-the-floor kick, off-beat open hat, ghosted sixteenth hats and a Euclidean rim pattern (5 hits over 16 steps, rotated) for hypnotic syncopation. Change the rotation or the hit count every eight bars to keep it moving.',
    tags: ['techno', 'edm', 'tense', 'cyber', 'chase', 'battle', 'dark', 'club'], bpm: [125, 138], bars: 1,
    drums: {
      kick: 'x---x---x---x---',
      clap: '----x-------x---',
      hat: '[oo-o]!4',
      openhat: '--x---x---x---x-',
      rim: 'x(5,16,2)',
    },
  },
  {
    id: 'breakbeat', kind: 'groove', name: 'Breakbeat (amen feel)',
    description: 'Syncopated kick, snare on 2 and 4 with ghost notes around it and an eighth-note ride: the amen-style break. At 160-175 bpm it drives jungle and drum and bass, at 90-110 bpm big beat and action scenes.',
    tags: ['breakbeat', 'jungle', 'dnb', 'funk', 'action', 'chase', 'retro'], bpm: [160, 175], bars: 2,
    drums: {
      kick: 'x-x-------xx----|--xx------x-----',
      snare: '----x--o-o--x--o|-o--x--o-o----x-',
      ride: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-x-',
    },
  },
  {
    id: 'dnb-two-step', kind: 'groove', name: 'Drum and bass two-step',
    description: 'Kick on 1 and the "and" of 3, snare on 2 and 4 at 170+ bpm, with ghost snares in the second bar. Pair it with a reese or sub bass; add a ride or shaker in sixteenths for the busier sections.',
    tags: ['dnb', 'jungle', 'chase', 'battle', 'action', 'tense', 'cyber'], bpm: [170, 178], bars: 2,
    drums: {
      kick: 'x---------x-----|x-x-------x-----',
      snare: '----x-------x---|----x--o----x--o',
      hat: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-xx',
    },
  },
  {
    id: 'trap-rolls', kind: 'groove', name: 'Trap with hat rolls',
    description: 'Half-time clap on beat 3, syncopated 808 kicks and eighth hats with 32nd-note rolls (r) in the second bar. Move the rolls around and add more of them in later bars; pair with the trap 808 bass.',
    tags: ['trap', 'hiphop', 'dark', 'tense', 'boss', 'urban'], bpm: [130, 150], bars: 2,
    drums: {
      kick: 'x------x--x-----|x-----x--x----x-',
      clap: '--------X-------|--------X-------',
      hat: 'x-x-x-x-x-x-x-x-|x-x-x-x-rrrrx-rr',
    },
  },
  {
    id: 'boom-bap', kind: 'groove', name: 'Boom-bap / lo-fi',
    description: 'Laid-back hip-hop beat: kick on 1 and the "a" of 1, snare on 2 and 4 with a ghost before beat 3, eighth hats. Set song swing to 0.2-0.4 for the lazy lo-fi feel and use the lofi kit.',
    tags: ['lofi', 'hiphop', 'jazz', 'cozy', 'chill', 'town', 'menu', 'rain'], bpm: [78, 96], bars: 2,
    drums: {
      kick: 'x--x------x-----|x--x-----xx-----',
      snare: '----x--o----x---|----x--o----x--o',
      hat: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-xo',
    },
  },
  {
    id: 'funk-ghosts', kind: 'groove', name: 'Funk with ghost notes',
    description: 'Sixteenth hats that open briefly before beats 3 and 4, syncopated kick and a snare full of ghost notes (o) around accented backbeats, in the spirit of the funky drummer. Keep the bass locked to the kick.',
    tags: ['funk', 'soul', 'disco', 'groovy', 'town', 'shop', 'upbeat'], bpm: [92, 115], bars: 1,
    drums: {
      kick: 'x-x-------x--x--',
      snare: '----X--o-o-oX--o',
      hat: 'xxxxxxx-xxx-xxxx',
      openhat: '-------x---x----',
    },
  },
  {
    id: 'bossa-nova', kind: 'groove', name: 'Bossa nova',
    description: 'Surdo-like kick on 1, the "and" of 2, 3 and the "and" of 4, the bossa clave on the rim over two bars and a soft eighth-note shaker. For cafés, beaches and relaxed shops; keep the harmony jazzy (major sevenths, ii-V).',
    tags: ['bossa', 'latin', 'jazz', 'cozy', 'town', 'shop', 'beach', 'lounge', 'menu'], bpm: [120, 145], bars: 2,
    drums: {
      kick: 'x-----x-x-----x-|x-----x-x-----x-',
      rim: 'x-----x-----x---|----x-----x-----',
      shaker: 'x-o-x-o-x-o-x-o-|x-o-x-o-x-o-x-o-',
    },
  },
  {
    id: 'reggaeton-dembow', kind: 'groove', name: 'Reggaeton dembow',
    description: 'Four-on-the-floor kick under the dembow snare (the "a" of 1, "and" of 2, "a" of 3, "and" of 4) with an accented eighth shaker. Beach, party and urban scenes; a minor key with i-VI-III-VII fits.',
    tags: ['reggaeton', 'latin', 'dance', 'beach', 'party', 'urban', 'upbeat'], bpm: [88, 100], bars: 1,
    drums: {
      kick: 'x---x---x---x---',
      snare: '---x--x----x--x-',
      shaker: '[xo]!8',
    },
  },
  {
    id: 'waltz', kind: 'groove', name: 'Waltz (3/4)',
    description: 'Oom-pah-pah in 3/4: kick on 1, hats on 2 and 3, with a pickup at the end of the second bar. Set timeSignature [3, 4]; for town squares, ballrooms, fairy tales and carnivals.',
    tags: ['waltz', 'town', 'cozy', 'ballroom', 'fairy', 'carnival', 'orchestral', 'castle'], bpm: [84, 160], timeSignature: [3, 4], bars: 2,
    drums: {
      kick: 'x-----------|x-----------',
      hat: '----x---x---|----x---x-o-',
    },
  },
  {
    id: 'shuffle-6-8', kind: 'groove', name: '6/8 shuffle',
    description: 'Two dotted-quarter beats per 6/8 bar written in eighths (grid 2): kick on the first, snare on the second, accented hats on every eighth. Taverns, sea shanties, jigs and rolling adventure themes.',
    tags: ['shuffle', 'folk', 'celtic', 'tavern', 'sea', 'adventure', 'town'], bpm: [100, 150], timeSignature: [6, 8], grid: 2, bars: 2,
    drums: {
      kick: 'x-----|x----x',
      snare: '---x--|---x--',
      hat: 'XxxXxx|XxxXxx',
    },
  },
  {
    id: 'triplet-shuffle', kind: 'groove', name: 'Triplet shuffle',
    description: 'Blues and swing shuffle on a triplet grid (grid 3): hats on the first and third triplet of each beat, kick on 1 and 3, snare on 2 and 4, a kick pickup at the end. Taverns, retro towns and boogie bass lines.',
    tags: ['shuffle', 'blues', 'swing', 'jazz', 'tavern', 'town', 'retro'], bpm: [90, 140], grid: 3, bars: 2,
    drums: {
      kick: 'x-----x-----|x-----x----x',
      snare: '---x-----x--|---x-----x--',
      hat: 'x-xx-xx-xx-x|x-xx-xx-xx-x',
    },
  },
  {
    id: 'chiptune-march', kind: 'groove', name: 'Chiptune march',
    description: 'Boom-chick march for the chip kit: kick on 1 and 3, a flammed snare (f) on 2 with a pickup, eighth hats, and a sixteenth flourish into the next phrase. Overworld and castle themes, military or heroic.',
    tags: ['chiptune', 'march', 'overworld', 'heroic', 'adventure', 'castle', 'retro'], bpm: [120, 150], bars: 2,
    drums: {
      kick: 'x-------x-------|x-------x-------',
      snare: '----f--x----x---|----f--x----xxxx',
      hat: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-x-',
    },
  },
  {
    id: 'battle-drive', kind: 'groove', name: 'Battle drive (gallop)',
    description: 'Galloping kick (eighth plus two sixteenths on every beat) under accented backbeats and a crash on the downbeat, ending in a snare pickup. Boss fights and chases; drop the gallop to eighths for the calmer half of the loop.',
    tags: ['battle', 'boss', 'action', 'metal', 'rock', 'tense', 'heroic', 'chase'], bpm: [150, 180], bars: 2,
    drums: {
      kick: '[x-xx]!4|[x-xx]!4',
      snare: '----X-------X---|----X-------X-XX',
      crash: 'X---------------|----------------',
      hat: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-x-',
    },
  },
  {
    id: 'ambient-sparse', kind: 'groove', name: 'Ambient pulse',
    description: 'Barely there: one soft kick per bar, a lonely rim and a shaker whose ghost notes drop out at random (o?0.6 skips each one with a 60% chance), so the two bars differ. For caves, space and exploration; leave it out entirely in the quietest sections.',
    tags: ['ambient', 'cave', 'mysterious', 'calm', 'space', 'exploration', 'night'], bpm: [60, 90], bars: 2,
    drums: {
      kick: 'o---------------|--------o-------',
      rim: '----------x-----|------x---------',
      shaker: '[o?0.6-]!8|[o?0.6-]!8',
    },
  },
  {
    id: 'hard-techno', kind: 'groove', name: 'Hard techno',
    description: 'Kick on every beat, open hat on every off-beat, driving sixteenth hats around it and a clap on 2 and 4. Use the techno kit with the kick on a track of its own, add the rumble bass under it and take the clap out for sixteen bars to build.',
    tags: ['techno', 'hard-techno', 'rave', 'club', 'dark', 'driving', 'boss', 'chase'], bpm: [142, 160], bars: 1,
    drums: {
      kick: 'x---x---x---x---',
      clap: '----x-------x---',
      hat: '[Xo-o]!4',
      openhat: '--x---x---x---x-',
    },
  },
  {
    id: 'schranz', kind: 'groove', name: 'Schranz loop',
    description: 'Relentless and percussive: kick on every beat, an eighth-note ride, ghosted sixteenth hats and a rolling low-tom figure that repeats against the bar, with a snare pickup into the loop. Fast hard techno; mute the toms or the ride for eight bars to breathe.',
    tags: ['techno', 'hard-techno', 'schranz', 'industrial', 'dark', 'driving', 'relentless'], bpm: [150, 165], bars: 2,
    drums: {
      kick: 'x---x---x---x---|x---x---x---x---',
      ride: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-x-',
      hat: '-o-o-o-o-o-o-o-o|-o-o-o-o-o-o-o-o',
      clap: '----x-------x---|----x-------x---',
      'tom-low': '--x--x-o--x--x-o|--x--x-o--x--xxx',
      snare: '----------------|--------------oX',
    },
  },
  {
    id: 'rave-breakbeat', kind: 'groove', name: 'Rave breakbeat',
    description: 'Early-nineties hardcore: a four-on-the-floor kick with a breakbeat on top, snare on 2 and 4 with ghost notes running into it and eighth hats. Pair it with rave stabs and a hoover riff; drop the kick for the breakdown and keep the break.',
    tags: ['rave', 'hardcore', 'breakbeat', 'techno', 'jungle', 'retro', 'party', 'chase'], bpm: [140, 160], bars: 2,
    drums: {
      kick: 'x---x---x-x-x---|x---x---x-x-x-x-',
      snare: '----X--o-o--X---|----X--o-o--X-oo',
      hat: 'x-x-x-x-x-x-x-x-|x-x-x-x-x-x-x-x-',
      openhat: '--------------x-|------x-------x-',
    },
  },
  {
    id: 'gabber', kind: 'groove', name: 'Gabber',
    description: 'As fast and hard as it gets: the distorted kick on every beat with a double hit before the bar line, open hat on the off-beats, an eighth-note ride and a clap on 2 and 4. Use the techno kit and raise the drive of its kick; boss rushes and escapes.',
    tags: ['gabber', 'hardcore', 'hard-techno', 'rave', 'fast', 'aggressive', 'boss'], bpm: [170, 200], bars: 1,
    drums: {
      kick: 'x---x---x---x-x-',
      clap: '----x-------x---',
      openhat: '--x---x---x---x-',
      ride: 'x-x-x-x-x-x-x-x-',
    },
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Fills and transitions
// ---------------------------------------------------------------------------------------------------------------------

const FILLS: Idiom[] = [
  {
    id: 'tom-fill', kind: 'fill', name: 'One-bar tom fill',
    description: 'Groove for two beats, then sixteenths down the toms from high to low. Place it in the last bar of a phrase and put a crash with the kick on the next downbeat.',
    tags: ['rock', 'pop', 'chiptune', 'overworld', 'battle', 'heroic'], bars: 1,
    drums: {
      kick: 'x-------x-------',
      snare: '----x-----------',
      hat: 'x-x-x-x---------',
      'tom-high': '--------xx------',
      'tom-mid': '----------xx----',
      'tom-low': '------------xxxx',
    },
  },
  {
    id: 'snare-fill', kind: 'fill', name: 'Snare pickup fill',
    description: 'The groove plays on and the last beat becomes four sixteenth snares that grow into accents. The smallest fill; use it every fourth bar so a loop does not feel mechanical.',
    tags: ['rock', 'pop', 'funk', 'chiptune', 'overworld'], bars: 1,
    drums: {
      kick: 'x-------x-------',
      hat: 'x-x-x-x-x-x-----',
      snare: '----x-------xxXX',
    },
  },
  {
    id: 'linear-fill', kind: 'fill', name: 'Snare and tom linear fill',
    description: 'Half a bar of groove, then snare and low tom alternate in sixteenths (never together) for a rolling "da-dum da-dum". Funky and less bombastic than a full tom fill.',
    tags: ['funk', 'rock', 'pop', 'groovy', 'town'], bars: 1,
    drums: {
      kick: 'x---------------',
      hat: 'x-x-x-x---------',
      snare: '----x---x-x-x-x-',
      'tom-low': '---------x-x-x-x',
    },
  },
  {
    id: 'turnaround-fill', kind: 'fill', name: 'Loop turnaround',
    description: 'For the last bar of a loop: the groove keeps going, an open hat and a ghost-then-accent snare pickup lead back into bar 1 without a crash, so the seam stays smooth.',
    tags: ['rock', 'pop', 'chiptune', 'loop', 'overworld', 'town'], bars: 1,
    drums: {
      kick: 'x-------x-x-----',
      snare: '----x-------x-oX',
      hat: 'x-x-x-x-x-x-x---',
      openhat: '--------------x-',
    },
  },
  {
    id: 'chip-noise-fill', kind: 'fill', name: 'Chip noise roll',
    description: 'NES-style fill for the noise channel: groove for three beats, then snare hits alternating with 32nd rolls (r). Short and bright; works with every kit.',
    tags: ['chiptune', 'retro', 'overworld', 'battle', 'upbeat'], bars: 1,
    drums: {
      kick: 'x-------x-------',
      hat: 'x-x-x-x-x-x-----',
      snare: '----x-------xrxr',
    },
  },
  {
    id: 'snare-roll-build', kind: 'transition', name: 'Snare roll build',
    description: 'Four-bar build: snare in quarters, then eighths, then sixteenths, then 32nd rolls, growing from ghost notes to accents while the kick drops out in the last bar; the rolls play at normal velocity, so automate volume "1:-9 5:0" for a crescendo. Before a drop or a boss phase; add a riser on a noise track and a crash on the downbeat after it.',
    tags: ['edm', 'house', 'techno', 'trance', 'build', 'riser', 'tense', 'boss'], bpm: [120, 140], bars: 4,
    drums: {
      snare: 'o---o---o---o---|o-o-o-o-x-x-x-x-|xxxxxxxxXXXXXXXX|rrrrrrrrrrrrrrrr',
      kick: 'x---x---x---x---|x---x---x---x---|x---x---x---x---|----------------',
    },
  },
  {
    id: 'crash-and-drop', kind: 'transition', name: 'Crash and drop',
    description: 'One accented crash with the kick on the downbeat, then silence: the hit that ends a build, or the stop before a breakdown. Mute or thin the other tracks in the same bar for the full effect.',
    tags: ['edm', 'rock', 'cinematic', 'drop', 'boss', 'battle', 'stinger'], bars: 1,
    drums: {
      crash: 'X---------------',
      kick: 'X---------------',
    },
  },
  {
    id: 'noise-riser', kind: 'transition', name: 'Noise riser (reverse feel)',
    description: 'Two-bar note for a noise track that ends exactly on the next section\'s downbeat: on a slow-attack noise patch (noise-sweep) it swells like a reversed cymbal, and with lfsr noise or filter.keyTrack 1 the bend sweeps its colour up an octave. Place it in the two bars before a drop.',
    tags: ['edm', 'cinematic', 'riser', 'build', 'transition', 'tense', 'boss'], bars: 2,
    lines: ['C4:16^+12 | _:16'],
  },
  {
    id: 'stutter-build', kind: 'transition', name: 'Stutter build',
    description: 'One hit retriggered 2, 4, 6 and finally 8 times per beat while it grows louder, for a noise or percussion synth track. Ends on the bar line: let the next section start on the downbeat after it.',
    tags: ['edm', 'house', 'trance', 'build', 'riser', 'chiptune', 'tense'], bpm: [110, 140], bars: 2,
    lines: ['C4:4*2@60!2 C4:4*4@80!2 | C4:4*6@100!2 C4:4*8@120!2'],
  },
  {
    id: 'pickup-run', kind: 'transition', name: 'Pickup run into the downbeat',
    description: 'A five-note sixteenth run up the scale at the end of the bar that lands on the tonic on the next downbeat. Leads a melody into a new section; start the run on another degree to land on 3 or 5 instead.',
    tags: ['melody', 'chiptune', 'orchestral', 'heroic', 'overworld', 'pickup'], bars: 2, relativeTo: 'scale', octave: 4,
    lines: ['r:11 3:1 4:1 5:1 6:1 7:1 | 8:4 r:12'],
  },
  {
    id: 'kick-roll-drop', kind: 'transition', name: 'Kick roll into the drop',
    description: 'Two bars that wind up the kick: quarters, then eighths, sixteenths and a 32nd roll, while the clap marks the last beats and everything else is silent. The hard-techno way back in after a breakdown; automate the kick volume up over the roll and put a crash on the next downbeat.',
    tags: ['techno', 'hard-techno', 'rave', 'build', 'drop', 'tense', 'boss'], bpm: [140, 165], bars: 2,
    drums: {
      kick: 'x---x---x---x---|x-x-x-x-xxxxrrrr',
      clap: '----------------|--------x---x-x-',
    },
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Bass lines (chord tones that follow the chord track)
// ---------------------------------------------------------------------------------------------------------------------

const BASS: Idiom[] = [
  {
    id: 'bass-root-fifth', kind: 'bass', name: 'Root and fifth',
    description: 'Root on the downbeat with an eighth pickup, the fifth on beat 3: the safest bass under any progression. Swap the fifth for the fifth below (-5) for a march or country feel.',
    tags: ['pop', 'rock', 'country', 'march', 'chiptune', 'overworld', 'town'], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:6 1:2 5:6 5:2'],
  },
  {
    id: 'bass-octave-pump', kind: 'bass', name: 'Octave pump',
    description: 'Eighth notes jumping between the root and its octave: the disco and synthwave engine. Keep it short and plucky (pluck, square-bass); at high tempo it suits chiptune racing themes.',
    tags: ['disco', 'synthwave', 'house', 'chiptune', 'upbeat', 'dance', 'chase'], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['(1:2 8:2)!4'],
  },
  {
    id: 'bass-eighth-drive', kind: 'bass', name: 'Driving eighths',
    description: 'Straight eighth notes on the root with accents on the beats: rock and synthwave drive that locks with the kick. Raise the gate or add drive for punk energy.',
    tags: ['rock', 'punk', 'synthwave', 'battle', 'driving', 'chase', 'heroic'], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['(1:2@112 1:2@84 1:2@100 1:2@84)!2'],
  },
  {
    id: 'bass-walking', kind: 'bass', name: 'Walking bass',
    description: 'Quarter notes stepping up from the root (1 2 3 5) and down from the octave in the second bar, one bar per chord. Jazz, swing and lo-fi; the quarters stay even, so let the drums carry the swing (triplet shuffle), and use a round bass (fm-bass, sub-bass).',
    tags: ['jazz', 'swing', 'lofi', 'town', 'shop', 'cozy', 'lounge'], bpm: [80, 160], bars: 2, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:4 2:4 3:4 5:4 | 8:4 5:4 3:4 2:4'],
  },
  {
    id: 'bass-boogie', kind: 'bass', name: 'Boogie-woogie walk',
    description: 'Straight eighths up and down the chord with the sixth (1 3 5 6 8 6 5 3): rock and roll and boogie over major or dominant chords. Song swing leaves eighths straight; with the triplet shuffle use the shuffle boogie instead.',
    tags: ['blues', 'boogie', 'rock', 'swing', 'tavern', 'retro', 'town'], bpm: [100, 170], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord', scale: 'major',
    lines: ['1:2 3:2 5:2 6:2 8:2 6:2 5:2 3:2'],
  },
  {
    id: 'bass-boogie-shuffle', kind: 'bass', name: 'Shuffle boogie',
    description: 'The boogie walk (1 3 5 6 8 6 5 3) in shuffled eighths, long-short on the triplet grid (grid 3): the left hand of boogie-woogie piano and the blues bass. Lock it with the triplet shuffle over the 12-bar blues.',
    tags: ['blues', 'boogie', 'shuffle', 'swing', 'tavern', 'retro', 'town'], bpm: [90, 160], bars: 1, grid: 3, relativeTo: 'chord', octave: 2, follow: 'chord', scale: 'major',
    lines: ['1:2 3:1 5:2 6:1 8:2 6:1 5:2 3:1'],
  },
  {
    id: 'bass-funk', kind: 'bass', name: 'Syncopated funk bass',
    description: 'Sixteenth syncopation: a long root, a ghosted pickup, short octave pops (staccato) and a 5-b7-8 run into the next pop. Lock it with the funk groove; mute single notes to make room for the kick.',
    tags: ['funk', 'disco', 'soul', 'groovy', 'town', 'shop', 'upbeat'], bpm: [92, 118], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ["1:3 1:1@70 8:2' 1:1 1:1@70 r:2 5:1 b7:1 8:2' b7:1 5:1"],
  },
  {
    id: 'bass-acid-303', kind: 'bass', name: 'Acid 303 line',
    description: 'Sixteenth acid line with octave jumps, accents (@120) and slides (~) on the third, fifth and minor seventh. Use the acid-glide instrument and automate its cutoff for the squelch build.',
    tags: ['acid', 'techno', 'house', 'rave', 'tense', 'cyber', 'cave'], bpm: [120, 138], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:1@120 1:1 8:1 1:1 r:1 1:1@120 ~3:1 1:1 8:1@120 1:1 ~5:1 1:1 r:1 8:1 ~b7:1@120 5:1'],
  },
  {
    id: 'bass-dnb-reese', kind: 'bass', name: 'Drum and bass reese',
    description: 'Long held roots with a syncopated re-attack, then a drop to the fifth below that slides back up. Use a detuned saw patch with a slow filter wobble (lfo.cutoff) at 170-178 bpm.',
    tags: ['dnb', 'jungle', 'tense', 'chase', 'dark', 'cyber', 'night'], bpm: [170, 178], bars: 2, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:12 r:2 1:2 | 1:8 -5:4 ~1:4'],
  },
  {
    id: 'bass-trap-808', kind: 'bass', name: 'Trap 808 slides',
    description: 'Long sub notes that slide (~) up to the octave and back, then drop to the fifth below and slide back up, leaving gaps for the kick; use a sine sub patch with glide (sub-bass) and the trap groove. Written in octave 2: chords up to a fifth below the tonic and the fifth below them still stay above 30 Hz in every key.',
    tags: ['trap', 'hiphop', 'dark', 'boss', 'tense', 'urban'], bpm: [130, 150], bars: 2, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:7 r:1 1:2 ~8:4 ~1:2 | 1:6 r:2 -5:4 ~1:4'],
  },
  {
    id: 'bass-waltz', kind: 'bass', name: 'Waltz bass',
    description: 'The "oom" of a waltz: the root on beat 1, the fifth below on beat 1 of the next bar, for chords that last two bars (set_chords "i | _ | VI | _"); when the chord changes every bar, play 1:4 r:8 in both bars. Set timeSignature [3, 4]; add the waltz oom-pah comping for the "pah".',
    tags: ['waltz', 'town', 'cozy', 'ballroom', 'fairy', 'orchestral'], timeSignature: [3, 4], bars: 2, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:4 r:8 | -5:4 r:8'],
  },
  {
    id: 'bass-chip-gallop', kind: 'bass', name: 'Chiptune gallop bass',
    description: 'Triangle-channel bass that gallops between root, fifth and octave in eighths and sixteenths. NES overworld and battle themes; use chip-triangle.',
    tags: ['chiptune', 'overworld', 'battle', 'upbeat', 'adventure', 'retro'], bpm: [120, 170], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:2 8:1 1:1 5:2 8:1 5:1 1:2 8:1 1:1 5:2 8:2'],
  },
  {
    id: 'bass-synthwave-sixteenths', kind: 'bass', name: 'Synthwave sixteenth pulse',
    description: 'Sixteenth notes on the root with an accent on every beat: the pulsing italo and synthwave bass that drives night drives and chases. Use a short pluck or square-bass and sidechain it to the kick (duck).',
    tags: ['synthwave', 'italo', 'night', 'chase', 'driving', 'retro', 'cyber'], bpm: [95, 125], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['(1:1@112 1:1@72 1:1@92 1:1@72)!4'],
  },
  {
    id: 'bass-sustained', kind: 'bass', name: 'Sustained roots',
    description: 'The root held for three beats, then the fifth below as a pickup into the next chord. For ballads, ambient pieces and sad scenes, under pads; use sub-bass or a soft triangle.',
    tags: ['ambient', 'ballad', 'sad', 'calm', 'cinematic', 'cave'], bars: 1, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:12 -5:4'],
  },
  {
    id: 'bass-rumble', kind: 'bass', name: 'Hard-techno rumble',
    description: 'Three rolling sixteenths of the root after every kick, each softer than the last, and nothing on the beat itself: the rumble that fills the gap between hard-techno kicks. Use the rumble-bass instrument an octave or two below the riff and duck it 12 dB under the kick.',
    tags: ['techno', 'hard-techno', 'rave', 'rumble', 'dark', 'club', 'industrial'], bpm: [140, 165], bars: 1, relativeTo: 'chord', octave: 1, follow: 'chord',
    lines: ['(r:1 1:1@105 1:1@85 1:1@65)!4'],
  },
  {
    id: 'bass-offbeat-techno', kind: 'bass', name: 'Off-beat techno bass',
    description: 'A short root on every off-beat eighth, answering the kick, with the fifth on the last one: the simplest bass that makes four-on-the-floor bounce. Any short bass patch; duck it under the kick and swap the last note for the flat seventh every fourth bar.',
    tags: ['techno', 'trance', 'rave', 'house', 'club', 'driving', 'bounce'], bpm: [128, 155], bars: 1, relativeTo: 'chord', octave: 1, follow: 'chord',
    lines: ["(r:2 1:2')!3 r:2 5:2'"],
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Arpeggios (chord tones that follow the chord track)
// ---------------------------------------------------------------------------------------------------------------------

const ARPS: Idiom[] = [
  {
    id: 'arp-up-eighths', kind: 'arp', name: 'Up arpeggio in eighths',
    description: 'Root, third, fifth and octave rising in eighths, twice per bar: a calm, steady harmony part for pads and plucks. Move it up an octave for sparkle or switch to sixteenths for drive.',
    tags: ['synthwave', 'pop', 'ambient', 'menu', 'calm', 'town'], bars: 1, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ['(1:2 3:2 5:2 8:2)!2'],
  },
  {
    id: 'arp-down-sixteenths', kind: 'arp', name: 'Down arpeggio in sixteenths',
    description: 'Octave, fifth, third, root falling in sixteenths: urgent and restless. Synthwave chases and tense menus; add delay on the track for a rolling cascade.',
    tags: ['synthwave', 'trance', 'chase', 'night', 'tense', 'cyber'], bars: 1, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ['(8:1 5:1 3:1 1:1)!4'],
  },
  {
    id: 'arp-up-down', kind: 'arp', name: 'Up-down arpeggio',
    description: 'Sixteenths from the root up to the tenth and back down (1 3 5 8 10 8 5 3): a flowing figure for dreamy and pop sections. Thin it to eighths for slower songs.',
    tags: ['synthwave', 'pop', 'ambient', 'menu', 'dreamy', 'upbeat'], bars: 1, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ['(1:1 3:1 5:1 8:1 10:1 8:1 5:1 3:1)!2'],
  },
  {
    id: 'arp-broken-chord', kind: 'arp', name: 'Broken chord (piano)',
    description: 'Eighths that open the chord over an octave and a fifth and come back (1 5 8 10 12 10 8 5): the piano accompaniment of ballads and sad scenes. Use e-piano or marimba, one bar per chord.',
    tags: ['piano', 'ballad', 'sad', 'emotional', 'orchestral', 'town', 'calm'], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ['1:2 5:2 8:2 10:2 12:2 10:2 8:2 5:2'],
  },
  {
    id: 'arp-alberti', kind: 'arp', name: 'Alberti bass',
    description: 'Low-high-middle-high in eighths (1 5 3 5): the classical-era accompaniment under a singing melody. Castles, menus and gentle towns; marimba, e-piano or organ.',
    tags: ['classical', 'orchestral', 'castle', 'town', 'cozy', 'menu'], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ['(1:2 5:2 3:2 5:2)!2'],
  },
  {
    id: 'arp-chip-triplets', kind: 'arp', name: 'Chiptune triplet arpeggio',
    description: 'Root, third and fifth in sixteenth-note triplets (grid 6): the fast NES arpeggio that makes one pulse channel sound like a chord. Use chip-pulse-12 or chip-pulse-25. The chip-arp instrument blurs even more but always plays a major triad, so keep it for major chords.',
    tags: ['chiptune', 'overworld', 'battle', 'upbeat', 'retro', 'adventure'], bars: 1, grid: 6, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ['(1:1 3:1 5:1)!8'],
  },
  {
    id: 'arp-trance-gate', kind: 'arp', name: 'Trance gate arpeggio',
    description: 'Sixteenths that keep returning to the root between octave, fifth and tenth: the pumping trance and synthwave figure. Euphoric with saw-lead and delay; mute every fourth step for a gated feel.',
    tags: ['trance', 'edm', 'synthwave', 'chase', 'night', 'euphoric', 'upbeat'], bpm: [120, 140], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ['(1:1 1:1 8:1 1:1 5:1 1:1 10:1 8:1)!2'],
  },
  {
    id: 'arp-ambient-ninths', kind: 'arp', name: 'Ambient ninth shimmer',
    description: 'Four chord tones with the ninth (1 5 9 10) cycling over eighth-note triplets (grid 3), so the figure drifts against the beat. Caves, space and dreams; use glass-pad or bell with reverb. Over iii in major or v in minor the key makes the 9 a harsh minor ninth: write that chord as m9 (Em9) or play 8 there.',
    tags: ['ambient', 'dreamy', 'space', 'mysterious', 'cave', 'calm'], bars: 1, grid: 3, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ['(1:1 5:1 9:1 10:1)!3'],
  },
  {
    id: 'arp-pedal', kind: 'arp', name: 'Pedal-point arpeggio',
    description: 'The root returns on every other sixteenth while the upper voice climbs octave, tenth, twelfth (Bach-like). Organs, castles and baroque boss themes; tense in minor.',
    tags: ['baroque', 'classical', 'organ', 'castle', 'boss', 'tense'], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ['(1:1 8:1 1:1 10:1 1:1 12:1 1:1 10:1)!2'],
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Comping (chord tones that follow the chord track)
// ---------------------------------------------------------------------------------------------------------------------

const COMPING: Idiom[] = [
  {
    id: 'comp-offbeat-skank', kind: 'comping', name: 'Off-beat skank',
    description: 'Short triads on the "and" of every beat: the reggae and ska skank. Islands, beaches and easy-going towns; keep the bass on the downbeats.',
    tags: ['reggae', 'ska', 'beach', 'island', 'cozy', 'upbeat', 'town'], bars: 1, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ["(r:2 [1 3 5]:2')!4"],
  },
  {
    id: 'comp-lofi-rhodes', kind: 'comping', name: 'Lo-fi Rhodes comping',
    description: 'Open seventh voicings (1 5 7 10) and rootless ninths (3 7 9) with short re-hits and a lazy anticipation on the "a" of 1, laid back under swing 0.2-0.4. Use e-piano with a little chorus over ii-V-I or the lofi turnaround; over iii write the chord as m9 (Em9), or the key makes its 9 a minor ninth.',
    tags: ['lofi', 'jazz', 'chill', 'cozy', 'rain', 'study', 'town', 'shop'], bpm: [70, 95], bars: 2, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ["[1 5 7 10]:6 [1 5 7 10]:2' r:4 [3 7 9]:3 r:1 | r:3 [1 5 7 10]:4' r:5 [3 7 9]:2' r:2"],
  },
  {
    id: 'comp-power-stabs', kind: 'comping', name: 'Power chord stabs',
    description: 'Root, fifth and octave hit short on beats 1 and 2, then syncopated on the "and" of 3 and just after 4: rock and metal stabs for battles and bosses. Double it with a distorted saw (fx.drive) and land the kick with the first stab.',
    tags: ['rock', 'metal', 'battle', 'boss', 'heroic', 'action'], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ["[1 5 8]:2' r:2 [1 5 8]:2' r:4 [1 5 8]:2' r:1 [1 5 8]:3"],
  },
  {
    id: 'comp-pad-sevenths', kind: 'comping', name: 'Seventh-chord pad',
    description: 'A close seventh chord held for the whole bar: the simplest harmony bed. Ambient, sad or calm scenes with warm-pad, string-pad or phaser-pad; leave the top free for the melody.',
    tags: ['ambient', 'pad', 'calm', 'sad', 'cave', 'dreamy', 'cinematic'], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ['[1 3 5 7]:16'],
  },
  {
    id: 'comp-house-stabs', kind: 'comping', name: 'House piano stabs',
    description: 'First-inversion triads in a 3-3-2 rhythm with a breath: the classic house piano or organ riff. Bright menus and parties; organ or e-piano, and shorter gates for a tighter groove.',
    tags: ['house', 'dance', 'edm', 'upbeat', 'menu', 'party'], bpm: [118, 128], bars: 1, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ["[3 5 8]:3' [3 5 8]:3' [3 5 8]:2' r:2 [3 5 8]:3' [3 5 8]:3'"],
  },
  {
    id: 'comp-charleston', kind: 'comping', name: 'Charleston comping',
    description: 'Jazz shell voicing (root, seventh, tenth) on beat 1 and the "and" of 2: the Charleston rhythm. Swing and jazz towns, shops and lounges; vary by moving the second hit to beat 4.',
    tags: ['jazz', 'swing', 'lofi', 'town', 'shop', 'cozy', 'lounge'], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ["[1 7 10]:6 [1 7 10]:2' r:8"],
  },
  {
    id: 'comp-waltz-oom-pah', kind: 'comping', name: 'Waltz oom-pah-pah',
    description: 'Bass on beat 1 (root, then the fifth below) and short chords on beats 2 and 3, in two voices of one pattern, for chords that last two bars; with a new chord every bar, keep the root in both bars. Set timeSignature [3, 4]; for town squares, carnivals and fairy tales.',
    tags: ['waltz', 'town', 'cozy', 'ballroom', 'fairy', 'carnival', 'orchestral'], timeSignature: [3, 4], bars: 2, relativeTo: 'chord', octave: 2, follow: 'chord',
    lines: ['1:4 r:8 | -5:4 r:8', "r:4 [10 12 15]:4' [10 12 15]:4' | r:4 [10 12 15]:4' [10 12 15]:4'"],
  },
  {
    id: 'comp-strum-eighths', kind: 'comping', name: 'Strummed eighths',
    description: 'Full chords in eighths with a strummed accent pattern (strong, soft, medium, soft): the acoustic guitar of pop and folk. Travel, towns and upbeat menus; spread it with transform_notes strum.',
    tags: ['pop', 'folk', 'acoustic', 'town', 'travel', 'upbeat'], bars: 1, relativeTo: 'chord', octave: 3, follow: 'chord',
    lines: ['([1 3 5 8]:2@110 [1 3 5 8]:2@75 [1 3 5 8]:2@95 [1 3 5 8]:2@75)!2'],
  },
  {
    id: 'comp-rave-stabs', kind: 'comping', name: 'Rave stabs',
    description: 'Short full triads that dodge the beat: a single stab, a longer one, then a double hit, all on off-beats. The riff of rave and hardcore; use the rave-stab instrument over one minor chord for bars on end and open its filter (cutoff automation) towards the drop.',
    tags: ['rave', 'hardcore', 'techno', 'hard-techno', 'party', 'club', 'tense'], bpm: [135, 165], bars: 1, relativeTo: 'chord', octave: 4, follow: 'chord',
    lines: ["r:2 [1 3 5]:1' r:1 [1 3 5]:2' r:2 [1 3 5]:1' [1 3 5]:1' r:2 [1 3 5]:2' r:2"],
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Melodic motifs (scale degrees)
// ---------------------------------------------------------------------------------------------------------------------

const MELODIES: Idiom[] = [
  {
    id: 'melody-heroic', kind: 'melody', name: 'Heroic motif',
    description: 'A dotted rising fourth (5 to 8) that climbs to the third above and falls back to the fifth: a call to adventure that ends open. Repeat it, then answer it with a phrase that lands on 8.',
    tags: ['heroic', 'adventure', 'overworld', 'orchestral', 'chiptune', 'triumphant'], bpm: [100, 150], bars: 2, relativeTo: 'scale', octave: 4, scale: 'major',
    lines: ['5:3 5:1 8:4 9:2 10:2 9:4 | 8:6 7:2 5:4 r:4'],
  },
  {
    id: 'melody-sad', kind: 'melody', name: 'Sad motif',
    description: 'A slow stepwise fall from the fifth to the tonic that stops on the second degree, then a lone subtonic leading back: a sigh. Use a soft lead (soft-lead, e-piano) at 60-90 bpm.',
    tags: ['sad', 'melancholy', 'ballad', 'rain', 'gameover', 'piano'], bpm: [60, 90], bars: 2, relativeTo: 'scale', octave: 4, scale: 'minor',
    lines: ['5:6 4:2 3:4 2:2 1:2 | 2:8 r:4 -7:4'],
  },
  {
    id: 'melody-mysterious', kind: 'melody', name: 'Mysterious motif',
    description: 'A half-step neighbour on the fifth (5 6 5) and the exotic augmented second of harmonic minor (6 to 7) rising to the octave. Temples, deserts and puzzles; bell or chip-wave with reverb.',
    tags: ['mysterious', 'cave', 'desert', 'temple', 'puzzle', 'magic', 'tense'], bpm: [70, 110], bars: 2, relativeTo: 'scale', octave: 4, scale: 'harmonic-minor',
    lines: ['5:4 6:2 5:2 r:2 6:2 7:4 | 8:6 7:2 6:4 r:4'],
  },
  {
    id: 'melody-cozy', kind: 'melody', name: 'Cozy motif',
    description: 'Gentle pentatonic eighths around the sixth (3 5 6 5 3 2) settling on the third: warm and unhurried. Towns, homes and shops; marimba, e-piano or soft-lead.',
    tags: ['cozy', 'town', 'village', 'home', 'calm', 'lofi', 'shop'], bpm: [80, 115], bars: 2, relativeTo: 'scale', octave: 4, scale: 'major',
    lines: ['3:2 5:2 6:4 5:2 3:2 2:4 | 1:2 2:2 3:4 r:8'],
  },
  {
    id: 'melody-tense', kind: 'melody', name: 'Tense motif',
    description: 'Short repeated tonics nagged by the half step above (b2, the Phrygian flat second) and a drop to the subtonic. Stealth, danger and boss approaches; staccato square or pluck, over a drone or pedal bass.',
    tags: ['tense', 'danger', 'stealth', 'boss', 'battle', 'horror', 'dark'], bpm: [90, 150], bars: 2, relativeTo: 'scale', octave: 4, scale: 'minor',
    lines: ["1:2' 1:2' b2:2' 1:2' r:4 1:2' 1:2' | b2:4 1:4 -7:4 r:4"],
  },
  {
    id: 'melody-triumphant', kind: 'melody', name: 'Triumphant fanfare',
    description: 'Three quick pickups on the fifth leap to the tonic, then the third and a long top fifth: the victory fanfare. End of levels and boss wins; brass-like saw-lead or square, slower for a coronation.',
    tags: ['triumphant', 'victory', 'fanfare', 'heroic', 'levelup', 'orchestral', 'chiptune'], bpm: [100, 140], bars: 2, relativeTo: 'scale', octave: 4, scale: 'major',
    lines: ['5:2 5:1 5:1 8:4 r:2 10:2 8:2 10:2 | 12:12 r:4'],
  },
  {
    id: 'melody-battle-riff', kind: 'melody', name: 'Battle riff',
    description: 'A sixteenth ostinato hammering the tonic with octave jumps, then descending 7 6 5 and climbing back 3 4 5: a driving riff for fights. Double it an octave up with a second lead, or give it to the bass.',
    tags: ['battle', 'boss', 'action', 'rock', 'metal', 'tense', 'chiptune'], bpm: [140, 180], bars: 2, relativeTo: 'scale', octave: 3, scale: 'minor',
    lines: ['(1:1 1:1 8:1 1:1)!2 1:1 1:1 7:1 1:1 6:2 5:2 | (1:1 1:1 8:1 1:1)!2 3:2 4:2 5:2 r:2'],
  },
  {
    id: 'melody-hoover-riff', kind: 'melody', name: 'Hoover riff',
    description: 'Long tonic notes that slide to the flat second and back, then a fall from the octave through the seventh and fifth: the menacing swoop of a rave hoover. Use the hoover instrument with one voice; every ~ is a slide, and the rests let the kick through.',
    tags: ['rave', 'hardcore', 'techno', 'hard-techno', 'dark', 'menacing', 'boss'], bpm: [138, 165], bars: 2, relativeTo: 'scale', octave: 3, scale: 'minor',
    lines: ['1:6 ~b2:2 ~1:4 r:4 | 8:3 ~7:1 ~5:4 ~b2:4 r:4'],
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Chord progressions
// ---------------------------------------------------------------------------------------------------------------------

const PROGRESSIONS: Idiom[] = [
  {
    id: 'minor-epic-loop', kind: 'progression', name: 'i-VI-III-VII (minor epic)',
    description: 'The minor loop behind countless battle and adventure themes (Am F C G in A minor). Works at any tempo; the VII at the end pulls back to i.',
    tags: ['epic', 'heroic', 'adventure', 'battle', 'boss', 'rock', 'synthwave', 'chiptune'], bars: 4, scale: 'minor',
    progression: 'i | VI | III | VII',
  },
  {
    id: 'pop-axis', kind: 'progression', name: 'I-V-vi-IV (pop axis)',
    description: 'Bright and hopeful major loop (C G Am F in C). Good for overworld, menus and victory screens; start it on vi for a more wistful colour.',
    tags: ['pop', 'upbeat', 'overworld', 'menu', 'hopeful', 'heroic', 'chiptune'], bars: 4, scale: 'major',
    progression: 'I | V | vi | IV',
  },
  {
    id: 'vi-iv-i-v', kind: 'progression', name: 'vi-IV-I-V (emotional pop)',
    description: 'The pop axis started on the minor chord (Am F C G in C): hopeful and sad at once. Emotional cutscenes, credits and farewells. It starts on vi and ends on V, so the key check may read the loop as A minor: end the song on I, or set the relative minor if the melody rests on A.',
    tags: ['pop', 'emotional', 'sad', 'hopeful', 'ballad', 'credits'], bars: 4, scale: 'major',
    progression: 'vi | IV | I | V',
  },
  {
    id: 'jazz-ii-v-i', kind: 'progression', name: 'ii7-V7-Imaj7 (jazz cadence)',
    description: 'The jazz cadence with sevenths (Dm7 G7 Cmaj7 in C), resolving and resting for a bar. Shops, lounges and lo-fi; comp it with shell voicings and walk the bass.',
    tags: ['jazz', 'lofi', 'swing', 'shop', 'cozy', 'town', 'lounge'], bars: 4, scale: 'major',
    progression: 'ii7 | V7 | Imaj7 | Imaj7',
  },
  {
    id: 'lofi-turnaround', kind: 'progression', name: 'ii7-V7-Imaj7-vi7 (lo-fi turnaround)',
    description: 'A ii-V-I that turns around through vi7 (Dm7 G7 Cmaj7 Am7 in C), so it loops forever. The lo-fi study loop; use e-piano comping and swing.',
    tags: ['lofi', 'jazz', 'chill', 'study', 'cozy', 'rain', 'loop'], bars: 4, scale: 'major',
    progression: 'ii7 | V7 | Imaj7 | vi7',
  },
  {
    id: 'town-cozy', kind: 'progression', name: 'Imaj7-vi7-IVmaj7-V7 (cozy town)',
    description: 'The I-vi-IV-V doo-wop loop softened with sevenths (Cmaj7 Am7 Fmaj7 G7 in C): warm, nostalgic and safe. Towns, homes and item shops.',
    tags: ['cozy', 'town', 'village', 'shop', 'lofi', 'warm', 'nostalgic'], bars: 4, scale: 'major',
    progression: 'Imaj7 | vi7 | IVmaj7 | V7',
  },
  {
    id: 'minor-cadence', kind: 'progression', name: 'i-iv-v-i (minor cadence)',
    description: 'All minor chords in natural minor (Am Dm Em Am): dark, old and folk-like. Caves, ruins and medieval villages; write V instead of v for a stronger classical pull back to i.',
    tags: ['sad', 'folk', 'dark', 'cave', 'medieval', 'mysterious'], bars: 4, scale: 'minor',
    progression: 'i | iv | v | i',
  },
  {
    id: 'minor-circle', kind: 'progression', name: 'i-iv-VII-III (minor circle)',
    description: 'Descending fifths in minor (Am Dm G C): melancholic but moving forward, like a journey. Travel, memories and bittersweet towns; continue with VI-ii°-V-i for the full circle.',
    tags: ['sad', 'nostalgic', 'adventure', 'ballad', 'travel', 'town'], bars: 4, scale: 'minor',
    progression: 'i | iv | VII | III',
  },
  {
    id: 'dorian-vamp', kind: 'progression', name: 'i-IV dorian vamp',
    description: 'Minor tonic and a major IV (Dm G in D dorian): the raised sixth makes minor sound cool rather than sad. Funk, lo-fi and mysterious exploration; vamp it for a whole section.',
    tags: ['dorian', 'funk', 'lofi', 'mysterious', 'adventure', 'cool', 'jazz'], bars: 4, scale: 'dorian',
    progression: 'i | IV | i | IV',
  },
  {
    id: 'mixolydian-rock', kind: 'progression', name: 'I-bVII-IV (mixolydian rock)',
    description: 'Major tonic, the flat seventh chord and IV (G F C in G mixolydian; bVII and VII are the same chord here, since the mode\'s seventh step is already flat). Rock, celtic and open-world adventure.',
    tags: ['mixolydian', 'rock', 'adventure', 'heroic', 'overworld', 'celtic'], bars: 4, scale: 'mixolydian',
    progression: 'I | bVII | IV | I',
  },
  {
    id: 'andalusian', kind: 'progression', name: 'i-VII-VI-V (Andalusian cadence)',
    description: 'Descending minor bass line ending on a major V (Am G F E in A minor): Spanish, dramatic and fateful. Deserts, duels and flamenco; the V leads straight back to i.',
    tags: ['spanish', 'flamenco', 'desert', 'dramatic', 'tense', 'latin', 'mysterious'], bars: 4, scale: 'minor',
    progression: 'i | VII | VI | V',
  },
  {
    id: 'boss-tension', kind: 'progression', name: 'i-bII (Phrygian tension)',
    description: 'The tonic against the major chord a half step above (Am Bb in A phrygian, where the second step is already flat; in a minor key write bII). Bosses, villains and horror.',
    tags: ['boss', 'tense', 'dark', 'horror', 'villain', 'battle', 'phrygian'], bars: 4, scale: 'phrygian',
    progression: 'i | II | i | II',
  },
  {
    id: 'epic-sus', kind: 'progression', name: 'i-VI-III-VIIsus4-VII (epic)',
    description: 'The minor epic loop with a suspended fourth that resolves on the last chord (Am F C Gsus4 G): cinematic and wide. Title screens, trailers and final battles; slow pads, big drums.',
    tags: ['epic', 'cinematic', 'heroic', 'boss', 'orchestral', 'title'], bars: 4, scale: 'minor',
    progression: 'i | VI | III | VIIsus4 VII',
  },
  {
    id: 'battle-loop', kind: 'progression', name: 'i-VII-VI-VII (battle loop)',
    description: 'Minor rock loop that rocks between VI and VII without resolving (Am G F G): restless energy for fights. Pair with the battle drive groove and power stabs.',
    tags: ['battle', 'boss', 'rock', 'metal', 'action', 'heroic', 'tense'], bars: 4, scale: 'minor',
    progression: 'i | VII | VI | VII',
  },
  {
    id: 'canon', kind: 'progression', name: 'Canon progression',
    description: 'Pachelbel\'s eight chords, two per bar (C G Am Em F C F G in C): stately and emotional. Castles, weddings, credits and calm towns.',
    tags: ['classical', 'emotional', 'castle', 'wedding', 'credits', 'town', 'orchestral'], bars: 4, scale: 'major',
    progression: 'I V | vi iii | IV I | IV V',
  },
  {
    id: 'blues-12-bar', kind: 'progression', name: '12-bar blues',
    description: 'The twelve-bar blues with dominant sevenths and a turnaround on V7 (C7 F7 C7 C7 F7 F7 C7 C7 G7 F7 C7 G7 in C). Taverns, saloons and retro rock; shuffle boogie bass and triplet shuffle.',
    tags: ['blues', 'rock', 'boogie', 'swing', 'tavern', 'retro'], bars: 12, scale: 'major',
    progression: 'I7 | IV7 | I7 | I7 | IV7 | IV7 | I7 | I7 | V7 | IV7 | I7 | V7',
  },
  {
    id: 'phrygian-techno', kind: 'progression', name: 'i-i-i-II (phrygian techno)',
    description: 'Three bars on the tonic, then one on the flat second that leans back into it (Am Am Am Bb): hard techno and rave barely change chord, the tension is that half step. Keep the bass on the root and let stabs or the hoover take the II.',
    tags: ['techno', 'hard-techno', 'rave', 'dark', 'tense', 'industrial', 'boss'], bars: 4, scale: 'phrygian',
    progression: 'i | i | i | II',
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Sound-effect recipes (patch_params on a fresh layer)
// ---------------------------------------------------------------------------------------------------------------------

const BUZZ = {
  'osc1.wave': 'saw', 'osc1.level': 0.7, 'osc2.wave': 'square', 'osc2.level': 0.5, 'osc2.semi': 6, 'filter.type': 'lp', 'filter.cutoff': 1800,
  'amp.attack': 0, 'amp.decay': 0.1, 'amp.sustain': 0.8, 'amp.release': 0.03, gain: -8,
};

const SFX: Idiom[] = [
  {
    id: 'sfx-door-open', kind: 'sfx', name: 'Door opening',
    description: 'A double latch click, a creaking hinge (a saw that wobbles at random in pitch and level through a band-pass while it slowly rises) and the soft air of the swing. Change the creak pitch and length per door; leave the creak out for a well-oiled one.',
    tags: ['door', 'creak', 'interaction', 'dungeon', 'castle', 'horror', 'rpg'], bars: 0,
    layers: [
      { id: 'latch', name: 'Latch', pitch: 84, length: 0.05, params: { 'osc1.duty': 0.25, 'filter.type': 'bp', 'filter.cutoff': 2500, 'filter.resonance': 0.3, 'pitchEnv.amount': 12, 'pitchEnv.time': 0.01, 'seq.volume': [1, 0, 0, 0.7, 0], 'seq.rate': 100, 'amp.attack': 0, 'amp.decay': 0.015, 'amp.sustain': 0.3, 'amp.release': 0.01, gain: -4 } },
      { id: 'creak', name: 'Creak', pitch: 47, start: 0.04, length: 0.55, params: { 'osc1.wave': 'saw', 'filter.type': 'bp', 'filter.cutoff': 900, 'filter.resonance': 0.5, 'lfo.shape': 'random', 'lfo.rate': 22, 'lfo.pitch': 2, 'lfo.amp': 0.7, 'pitchEnv.amount': -2, 'pitchEnv.target': 3, 'pitchEnv.time': 0.55, 'pitchEnv.curve': 1, 'amp.attack': 0.03, 'amp.decay': 0.3, 'amp.sustain': 0.7, 'amp.release': 0.1, gain: 5 } },
      { id: 'swing', name: 'Swing air', pitch: 60, start: 0.05, length: 0.45, params: { 'osc1.wave': 'pink', 'filter.type': 'lp', 'filter.cutoff': 700, 'amp.attack': 0.15, 'amp.decay': 0.3, 'amp.sustain': 0, 'amp.release': 0.1, gain: -14 } },
    ],
  },
  {
    id: 'sfx-coin-sparkle', kind: 'sfx', name: 'Coin with sparkle tail',
    description: 'The classic two-note coin (B5 then E6) followed by a quiet, fast FM-bell arpeggio that twinkles out. For rare pickups and gems; shorten the sparkle for common coins.',
    tags: ['coin', 'pickup', 'reward', 'gem', 'chiptune', 'platformer', 'ui'], bars: 0,
    layers: [
      { id: 'coin', name: 'Coin', pitch: 83, length: 0.3, params: { 'arp.steps': [0, 5], 'arp.rate': 14, 'amp.attack': 0, 'amp.decay': 0.35, 'amp.sustain': 0, 'amp.release': 0.1, gain: -3 } },
      { id: 'sparkle', name: 'Sparkle', pitch: 88, start: 0.07, length: 0.45, params: { 'osc1.wave': 'sine', 'osc2.semi': 19, fm: 1.5, 'arp.steps': [0, 7, 12, 16], 'arp.rate': 24, 'arp.loop': true, 'amp.attack': 0, 'amp.decay': 0.4, 'amp.sustain': 0, 'amp.release': 0.2, 'fx.chorus': 0.4, gain: -11 } },
    ],
  },
  {
    id: 'sfx-sword-hit-heavy', kind: 'sfx', name: 'Heavy sword hit',
    description: 'Metal on metal: an inharmonic FM clang that rings, a short noise burst for the impact and a low distorted thump for weight. Raise the clang pitch for daggers, lengthen its decay for a shield block.',
    tags: ['sword', 'combat', 'hit', 'metal', 'impact', 'rpg', 'action'], bars: 0,
    layers: [
      { id: 'clang', name: 'Clang', pitch: 76, length: 0.8, params: { 'osc1.wave': 'sine', 'osc2.semi': 7, 'osc2.detune': 31, 'osc2.level': 0.15, fm: 5, 'filter.type': 'hp', 'filter.cutoff': 500, 'amp.attack': 0, 'amp.decay': 0.5, 'amp.sustain': 0, 'amp.release': 0.3, gain: -10 } },
      { id: 'impact', name: 'Impact', pitch: 60, length: 0.04, params: { 'osc1.wave': 'noise', 'filter.type': 'lp', 'filter.cutoff': 4500, 'amp.attack': 0, 'amp.decay': 0.07, 'amp.sustain': 0, 'amp.release': 0.04, gain: -7 } },
      { id: 'thump', name: 'Thump', pitch: 38, length: 0.08, params: { 'osc1.wave': 'sine', 'pitchEnv.amount': 14, 'pitchEnv.time': 0.06, 'amp.attack': 0, 'amp.decay': 0.16, 'amp.sustain': 0, 'amp.release': 0.06, 'fx.drive': 0.4, gain: -7 } },
    ],
  },
  {
    id: 'sfx-heal', kind: 'sfx', name: 'Heal and regenerate',
    description: 'A soft major arpeggio in triangle tones with chorus, a sine glow that swells and slides up an octave with a gentle tremolo, and airy noise. For potions, healing spells and save points; slow the arpeggio for regeneration over time.',
    tags: ['heal', 'magic', 'potion', 'regen', 'rpg', 'calm', 'ui'], bars: 0,
    layers: [
      { id: 'chime', name: 'Chime', pitch: 72, length: 0.6, params: { 'osc1.wave': 'triangle', 'osc2.level': 0.3, 'osc2.semi': 12, 'arp.steps': [0, 4, 7, 12, 16], 'arp.rate': 10, 'amp.attack': 0.005, 'amp.decay': 0.4, 'amp.sustain': 0.5, 'amp.release': 0.4, 'fx.chorus': 0.4, gain: -3 } },
      { id: 'glow', name: 'Glow', pitch: 84, start: 0.1, length: 0.7, params: { 'osc1.wave': 'sine', 'pitchEnv.amount': -12, 'pitchEnv.time': 0.7, 'pitchEnv.curve': 1, 'lfo.rate': 7, 'lfo.amp': 0.4, 'amp.attack': 0.25, 'amp.decay': 0.4, 'amp.sustain': 0.6, 'amp.release': 0.4, gain: -11 } },
      { id: 'air', name: 'Air', pitch: 60, length: 0.7, params: { 'osc1.wave': 'noise', 'filter.type': 'hp', 'filter.cutoff': 7000, 'amp.attack': 0.2, 'amp.decay': 0.5, 'amp.sustain': 0, 'amp.release': 0.3, 'fx.phaser': 0.6, 'fx.phaserRate': 2, gain: -24 } },
    ],
  },
  {
    id: 'sfx-error-buzz', kind: 'sfx', name: 'Error buzzer',
    description: 'Two low, harsh buzzes, each a saw with a square a tritone above, the second one longer: the "not allowed" of menus and locked doors. Lower the pitch for more severity, shorten both for a lighter deny.',
    tags: ['error', 'ui', 'deny', 'buzzer', 'menu', 'locked', 'wrong'], bars: 0,
    layers: [
      { id: 'buzz1', name: 'Buzz 1', pitch: 45, length: 0.12, params: BUZZ },
      { id: 'buzz2', name: 'Buzz 2', pitch: 45, start: 0.17, length: 0.2, params: BUZZ },
    ],
  },
  {
    id: 'sfx-level-up', kind: 'sfx', name: 'Level-up chime',
    description: 'A tracker-style fanfare (seq macros: three re-articulated arpeggio notes, then the octave held), a bell an octave above on the top note and a shimmering arpeggio tail. For level-ups and unlocks; change the seq.pitch steps for another melody.',
    tags: ['levelup', 'reward', 'unlock', 'fanfare', 'chiptune', 'rpg', 'triumphant'], bars: 0,
    layers: [
      { id: 'fanfare', name: 'Fanfare', pitch: 72, length: 0.75, params: { 'osc1.duty': 0.25, 'seq.pitch': [0, 0, 4, 4, 7, 7, 12], 'seq.volume': [1, 0.6, 1, 0.6, 1, 0.6, 1], 'seq.rate': 14, 'amp.attack': 0, 'amp.decay': 0.4, 'amp.sustain': 0.6, 'amp.release': 0.3, gain: -7 } },
      { id: 'bell', name: 'Bell', pitch: 96, start: 0.43, length: 0.9, params: { 'osc1.wave': 'sine', 'osc2.semi': 19, 'osc2.detune': 14, fm: 2.5, 'amp.attack': 0, 'amp.decay': 0.7, 'amp.sustain': 0, 'amp.release': 0.4, gain: -14 } },
      { id: 'shimmer', name: 'Shimmer', pitch: 84, start: 0.43, length: 0.5, params: { 'osc1.wave': 'triangle', 'arp.steps': [0, 4, 7, 12], 'arp.rate': 20, 'arp.loop': true, 'amp.attack': 0.01, 'amp.decay': 0.5, 'amp.sustain': 0, 'amp.release': 0.2, gain: -16 } },
    ],
  },
  {
    id: 'sfx-charge-up', kind: 'sfx', name: 'Charge-up',
    description: 'A pulse tone that rises an octave and a fifth on an accelerating curve (pitchEnv target 19, curve 0.5) under fast repeated chirps (pitchEnv.repeat) and a phaser. For charging weapons and spells; it swells, so start it ahead of the release.',
    tags: ['charge', 'weapon', 'magic', 'spell', 'scifi', 'buildup', 'action'], bars: 0,
    layers: [
      { id: 'hum', name: 'Hum', pitch: 48, length: 1, params: { 'osc1.duty': 0.25, 'pitchEnv.target': 19, 'pitchEnv.time': 1, 'pitchEnv.curve': 0.5, 'filter.type': 'lp', 'filter.cutoff': 1200, 'filter.keyTrack': 0.5, 'amp.attack': 0.05, 'amp.decay': 0.2, 'amp.sustain': 0.9, 'amp.release': 0.08, 'fx.phaser': 0.5, 'fx.phaserRate': 3, gain: -8 } },
      { id: 'chirps', name: 'Chirps', pitch: 79, length: 1, params: { 'osc1.wave': 'sine', 'pitchEnv.amount': -12, 'pitchEnv.time': 0.08, 'pitchEnv.repeat': 10, 'pitchEnv.curve': 1, 'amp.attack': 0.4, 'amp.decay': 0.2, 'amp.sustain': 0.9, 'amp.release': 0.06, gain: -16 } },
    ],
  },
  {
    id: 'sfx-wood-knock', kind: 'sfx', name: 'Knock on wood',
    description: 'Two knuckle knocks on a door or crate: a few milliseconds of noise set a wooden body ringing, with a soft thump for the weight of the hand. Raise body.freq for a thin board, lower it and lengthen body.decay for a barrel or a hollow chest.',
    tags: ['knock', 'door', 'wood', 'impact', 'foley', 'rpg', 'adventure'], bars: 0,
    layers: [
      { id: 'knock1', name: 'Knock 1', pitch: 60, length: 0.02, gain: 6, params: { 'osc1.wave': 'noise', 'osc1.level': 1, 'filter.type': 'lp', 'filter.cutoff': 5000, 'amp.attack': 0, 'amp.decay': 0.005, 'amp.sustain': 0, 'amp.release': 0.005, 'body.material': 'wood', 'body.mix': 1, 'body.freq': 310, 'body.decay': 0.14, 'body.tone': 0.5, gain: 2 } },
      { id: 'knock2', name: 'Knock 2', pitch: 60, start: 0.17, length: 0.02, gain: 5, params: { 'osc1.wave': 'noise', 'osc1.level': 1, 'filter.type': 'lp', 'filter.cutoff': 4200, 'amp.attack': 0, 'amp.decay': 0.005, 'amp.sustain': 0, 'amp.release': 0.005, 'body.material': 'wood', 'body.mix': 1, 'body.freq': 295, 'body.decay': 0.15, 'body.tone': 0.45, gain: 2 } },
      { id: 'thump', name: 'Thump', pitch: 43, length: 0.05, gain: -6, params: { 'osc1.wave': 'sine', 'osc1.level': 1, 'pitchEnv.amount': 6, 'pitchEnv.time': 0.03, 'amp.attack': 0.001, 'amp.decay': 0.06, 'amp.sustain': 0, 'amp.release': 0.04, gain: -6 } },
    ],
  },
  {
    id: 'sfx-metal-clang', kind: 'sfx', name: 'Metal clang',
    description: 'A pipe or blade struck hard: a noise burst rings a dense metal body, a smaller piece answers a few milliseconds later out of tune with it, and a short thump gives the blow weight. Shorten body.decay for a clank, raise body.freq for a small tool.',
    tags: ['metal', 'clang', 'impact', 'hit', 'combat', 'industrial', 'foley'], bars: 0,
    layers: [
      { id: 'clang', name: 'Clang', pitch: 60, length: 0.02, gain: 4, params: { 'osc1.wave': 'noise', 'osc1.level': 1, 'filter.type': 'lp', 'filter.cutoff': 8000, 'amp.attack': 0, 'amp.decay': 0.006, 'amp.sustain': 0, 'amp.release': 0.006, 'body.material': 'metal', 'body.mix': 1, 'body.freq': 430, 'body.decay': 1.1, 'body.tone': 0.85, gain: 2 } },
      { id: 'ring', name: 'Ring', pitch: 60, start: 0.012, length: 0.02, gain: 0, params: { 'osc1.wave': 'noise', 'osc1.level': 1, 'filter.type': 'lp', 'filter.cutoff': 10000, 'amp.attack': 0, 'amp.decay': 0.004, 'amp.sustain': 0, 'amp.release': 0.004, 'body.material': 'metal', 'body.mix': 1, 'body.freq': 655, 'body.decay': 0.7, 'body.tone': 0.9, gain: 2 } },
      { id: 'thump', name: 'Thump', pitch: 40, length: 0.05, gain: -5, params: { 'osc1.wave': 'sine', 'osc1.level': 1, 'pitchEnv.amount': 8, 'pitchEnv.time': 0.03, 'amp.attack': 0.001, 'amp.decay': 0.07, 'amp.sustain': 0, 'amp.release': 0.04, 'fx.drive': 0.3, 'fx.driveType': 'tube', gain: -6 } },
    ],
  },
  {
    id: 'sfx-glass-clink', kind: 'sfx', name: 'Glass clink',
    description: 'Two glasses touching: two glass bodies a fourth apart ring one after the other, started by a tiny bright tick. Lower body.freq and lengthen body.decay for a bottle or a bowl, add a third layer for a toast, or shorten everything for a pickup.',
    tags: ['glass', 'clink', 'pickup', 'impact', 'foley', 'tavern', 'ui'], bars: 0,
    layers: [
      { id: 'glass1', name: 'Glass 1', pitch: 60, length: 0.02, gain: 6, params: { 'osc1.wave': 'noise', 'osc1.level': 1, 'filter.type': 'lp', 'filter.cutoff': 11000, 'amp.attack': 0, 'amp.decay': 0.004, 'amp.sustain': 0, 'amp.release': 0.004, 'body.material': 'glass', 'body.mix': 1, 'body.freq': 1850, 'body.decay': 0.55, 'body.tone': 0.6, gain: 2 } },
      { id: 'glass2', name: 'Glass 2', pitch: 60, start: 0.014, length: 0.02, gain: 5, params: { 'osc1.wave': 'noise', 'osc1.level': 1, 'filter.type': 'lp', 'filter.cutoff': 11000, 'amp.attack': 0, 'amp.decay': 0.004, 'amp.sustain': 0, 'amp.release': 0.004, 'body.material': 'glass', 'body.mix': 1, 'body.freq': 2470, 'body.decay': 0.45, 'body.tone': 0.65, gain: 2 } },
      { id: 'tick', name: 'Tick', pitch: 60, length: 0.006, gain: -10, params: { 'osc1.wave': 'noise', 'osc1.level': 0.9, 'filter.type': 'hp', 'filter.cutoff': 6000, 'amp.attack': 0, 'amp.decay': 0.008, 'amp.sustain': 0, 'amp.release': 0.006, gain: -3 } },
    ],
  },
];

export const IDIOMS: Idiom[] = [...GROOVES, ...FILLS, ...BASS, ...ARPS, ...COMPING, ...MELODIES, ...PROGRESSIONS, ...SFX];

// ---------------------------------------------------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------------------------------------------------

/** Lower-case words of a text, with a plural s dropped so "rolls" finds "roll". */
const words = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(word => word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);

/**
 * Idioms of a kind whose tags include every given tag (case-insensitive). With text, only idioms that match at least
 * one of its words (in name, description, tags, ID or kind) are returned, the most matching words first, then those
 * matching in name, tags or ID; ties keep library order. limit caps the result.
 */
export function findIdioms(query: { kind?: IdiomKind; tags?: string[]; text?: string; limit?: number }): Idiom[] {
  const tags = (query.tags ?? []).map(tag => tag.toLowerCase());
  let found = IDIOMS.filter(idiom => (!query.kind || idiom.kind === query.kind) && tags.every(tag => idiom.tags.includes(tag)));
  const wanted = [...new Set(words(query.text ?? ''))];
  if (wanted.length) {
    const scored = found.map((idiom, order) => {
      const strong = new Set(words(`${idiom.id} ${idiom.kind} ${idiom.name} ${idiom.tags.join(' ')}`));
      const all = new Set([...strong, ...words(idiom.description)]);
      // A word matches whole or as the start of a longer word ("arp" finds "arpeggio").
      const has = (set: Set<string>, word: string) => set.has(word) || (word.length >= 3 && [...set].some(entry => entry.startsWith(word)));
      const matched = wanted.filter(word => has(all, word));
      return { idiom, order, score: matched.length, strong: matched.filter(word => has(strong, word)).length };
    }).filter(entry => entry.score > 0);
    scored.sort((a, b) => b.score - a.score || b.strong - a.strong || a.order - b.order);
    found = scored.map(entry => entry.idiom);
  }
  return query.limit !== undefined ? found.slice(0, Math.max(0, query.limit)) : found;
}
