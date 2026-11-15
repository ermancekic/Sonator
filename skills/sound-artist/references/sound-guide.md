# Sound Guide

Version 2026-11-15.4 · `sonator://sound-guide`

Working rules for sound effects and music made with Sonator, plus the review checklists that `record_review` expects. Sonator is a deterministic synthesizer: you set notes and parameters, it renders them. You decide what sounds right.

## You cannot hear

You judge a sound by its measurements and its picture, never by ear. Treat that as a real limit:

- Look at every `inspect_asset` result: the analysis numbers first, then the images (waveform over spectrogram for effects; score and overview for songs).
- Do not infer the sound from the operations you sent. Parameters interact; only the render shows what came out.
- The critic, audibility and sharpness are estimates computed from notes and spectra. They catch common problems; they do not replace a listener.
- Say in your final message that your review is based on analysis and that the user should listen. Never write that something "sounds good".
- When the numbers match the intent but you are unsure about the character, finish as `needs_review` and say what to listen for. Listening notes the user leaves (`get_feedback`) outrank every measurement.

## Anatomy of a sound effect

Every effect has three parts. Decide each one on purpose.

| Part | What it tells the player | Parameters |
|---|---|---|
| Attack | That something happened, right now | `amp.attack`, a noise snap layer, `pitchEnv` |
| Body | What happened: pitch, material, size | waveform, `pitch`, `arp`, `seq.*`, `filter`, `fm`, wave `table` |
| Tail | How big and how far away | `amp.decay`, `amp.release`, reverb and delay sends |

- Game effects start on the frame of the event. Keep `silence.leadMs` at 0 and `sfx.attackMs` under 10 ms unless the effect is a swell (whoosh, magic).
- Short beats long. An effect that plays often (steps, shots, UI) must end quickly so repeats do not pile up.
- One idea per layer: a tone, a noise snap, a low thump. Two or three layers are usually enough.
- Pitch movement carries meaning: rising reads as gain or success, falling as loss, shot or damage.
- Low frequencies read as large and heavy, high ones as small and light.
- Pitch motion tools: `pitchEnv` moves from `amount` to `target` over `time` (curve 2 eases out, 1 is a straight slide, below 1 accelerates like the sfxr delta slide; `repeat` restarts it, for sirens and ratchets); `arp` steps through semitones; `seq.pitch` is a tracker pitch macro; `seq.volume` and `seq.duty` step level and pulse width at `seq.rate` (60 Hz is the classic frame rate); `fx.phaser` adds a moving notch.

## Sounds that should not sound synthetic

Plain oscillators through one filter sound like a synthesizer, which suits chip and arcade effects. For objects, creatures of flesh, rooms and played instruments, use what gives a sound a material and a history:

- **A resonating body** (`body.*`) turns a short burst into a struck object. Feed it a few milliseconds of noise (`amp.decay` 0.003–0.01, sustain 0) and set `body.mix` to 1: `body.material` picks the partials (wood dull and short, metal dense and clanging, glass a clear ping, skin a drum head, tube hollow, string harmonic), `body.freq` the size (small things ring high), `body.decay` how long it rings (wood 0.05–0.2 s, glass 0.3–0.9 s, metal 0.5–1.5 s), `body.tone` how bright. A darker burst (`filter` lp 2–5 kHz) is a soft mallet, a bright one a hard strike. At a low `body.mix` (0.15–0.4) it adds a shell or box under a normal sound: a snare, a tom, a kalimba. `body.keyTrack` 1 tunes the body to the note (strings, bars, toms); it follows one note at a time. The generator `impact` and the recipes `sfx-wood-knock`, `sfx-metal-clang` and `sfx-glass-clink` (`find_idioms` kind `sfx`) are worked examples.
- **Differences between notes** (`vary.*`, for instruments and drum lanes): `vary.level` 1–3 dB, `vary.pitch` 3–8 cents, `vary.tone` 2–5 semitones and `vary.time` 0.1–0.2 keep repeated notes from sounding like one recording played again. `filter.velocity` 10–24 makes soft notes duller, as on every struck or plucked instrument, so write velocities that move. A single sound effect is one note: for repeats make a variant set instead.
- **Drive types** (`fx.driveType`): `soft` is the plain saturation; `tube` is warmer and stays clean in the highs; `hard` clips flat; `fold` is metallic. `fx.tone` is a low-pass after the drive: 3–6 kHz takes the fizz off, which reads as "recorded through something".
- **A real room.** The master reverb `type: "hall"` (the default for new assets) has early reflections and a dense tail; `predelay` 0.01–0.03 s keeps the direct sound clear in front of it. `type: "classic"` is the original comb reverb, kept for older assets and for a deliberately metallic ring.
- **Recorded material.** When an effect must be unmistakably real (a voice, water, a specific machine), layer a sample: `import_sample`, then `osc1.wave: "sample"` on one layer for the recognisable part, and synthesize the weight and the tail around it.

Unison (`unison.voices` 3–7, `unison.detune` 15–35) stacks detuned copies of an oscillator: thick leads, pads and basses from one note. It is the opposite of natural, and exactly right for supersaws and hoovers.

## Reference ranges by category

Typical values for game categories (compare with the sfxr family of generators). They are starting points, not rules; a deliberate exception is fine when you can say why.

| Category | Length | Pitch | Tone | Notes |
|---|---|---|---|---|
| click | 10–60 ms | 1–4 kHz, short drop | bright, centroid above 1.5 kHz | no tail |
| blip | 40–120 ms | steady 500–1500 Hz, or one step up | tonal, noisiness under 0.2 | for menus and text |
| confirm | 80–250 ms | two or three rising tones (fifth, major third) | bright, clean | positive, short |
| cancel | 80–250 ms | falling interval or a low double blip | a little darker than confirm | not alarming |
| coin | 150–500 ms | two notes, the second a fourth, fifth or octave higher; starts at 900–1500 Hz | bright and tonal | instant attack, ringing decay |
| jump | 120–300 ms | rises by 7–18 semitones within 150–700 Hz | tonal | fades while rising |
| footstep | 60–180 ms | low thud 80–250 Hz | thud plus filtered scuff; noisiness 0.3–0.7 | varies by surface; make a variant set |
| laser | 80–350 ms | falls by 1.5–3 octaves from 1–3 kHz | tonal to buzzy | instant attack |
| hit | 50–200 ms | low thud at 100–300 Hz that drops a little | thud plus noise snap | distortion helps |
| impact | 0.05–1.3 s | the body's lowest partial: wood 140–520 Hz, metal 180–900 Hz, glass 0.9–2.6 kHz | inharmonic partials of the material; stone only knocks | a struck object: instant attack, the material sets the length |
| whoosh | 0.25–0.8 s | none, or a band sweep | filtered noise, centroid moves | soft attack, longer fade out |
| creature | 0.2–0.7 s | contour up and down, fast vibrato | saw or square through a band-pass | small chirp or large growl |
| glitch | 0.1–0.5 s | stepped jumps | bit-crushed, downsampled | digital stutter |
| explosion | 0.6–2.5 s | none (noisiness above 0.4) plus a thump under 100 Hz | dark, centroid under 1 kHz | long decay, some reverb |
| powerup | 0.4–1.2 s | rising run of 3–6 notes or a sweep of an octave or more | bright, sustained | ends higher than it starts |
| jingle | 0.6–1.5 s | 3–6 notes of a major arpeggio, ends high | bright, ringing | a tiny fanfare |
| magic | 0.5–1.4 s | upward sweep with bell or FM sparkle | bright, chorus or phaser | a little reverb |
| alarm | 0.5–1.5 s | wobbles 3–8 times per second | tonal | steady level, loops cleanly |

Reading the analysis:

- `sfx.pitch.startHz` → `endHz` and `contourHz` (eight readings over the audible part, in Hz with two decimals, from 30 Hz up) show the pitch movement. `null` means no clear pitch at that point, which is expected for noise.
- `sfx.noisiness` runs from 0 (pure tone) to 1 (noise).
- `spectrum.centroidHz` is the brightness; `spectrum.bandsDb` lists sub, bass, low-mid, mid, high-mid, high.
- `sharpness` in acum: about 1–1.6 mellow, 1.6–2.4 bright, above 3 harsh (white noise is about 3). Noise-heavy effects measure high by nature; for tonal effects above 2.5, consider a softer waveform or a lower filter.
- `sfx.attackMs` is the time to reach 90 % of the loudest point; `sfx.decayMs` the time from there until the sound has dropped by 20 dB.

Finding sounds: when you can describe an effect but not its parameters, `sfx_search` renders many generator seeds (or mutations of an asset) and ranks them against your words with CLAP. Take the best candidate's recipe, create it, then shape it by hand and inspect.

## Level

- Aim the peak at the project's `loudness.sfxPeakDb` (usually -3 dBFS). `normalize_loudness` measures and sets the master gain in one step; by hand the change is target minus `level.peakDb`.
- `level.limiterReductionDb` above 3 dB means layers are too loud together. Lower layer gains instead of leaning on the limiter.
- `level.clippedSamples` must be 0.
- Sounds that belong together (footsteps, a weapon set) should sit within about 3 dB RMS of each other. Compare their analyses.

## Variants

Repeated effects need variation or they sound mechanical. `create_variant_set` makes several copies, each mutated by a small amount (0.05–0.15) with its own seed and tagged as a set; `lock` keeps parameters such as `amp` so the set keeps one envelope. By hand: `create_variant`, then `sfx_mutate` or change one thing (pitch by a semitone or two, decay by 10–20 %). Keep length and level close to the original. `export_sprite` packs a set into one file with a map and can record pitch and volume randomization for the engine. `morph_assets` makes in-between sounds (a medium explosion from a small and a large one).

## Review checklist for sound effects

`record_review` takes observations for the inspected revision. Cover every point with the numbers you saw:

1. **Envelope** – `durationSec`, `attackMs`, `decayMs`, leading and trailing silence fit the event.
2. **Pitch** – start, end and contour match the intent; noise where noise is meant.
3. **Tone** – centroid, bands, noisiness and sharpness fit the size and material; no unintended low rumble, no harshness.
4. **Level** – peak near the project target, no clipping, limiter reduction small.
5. **Fit** – matches the project's direction and allowed waveforms, and its sibling assets.
6. **Edit fidelity** – for an edit, the `compareTo` delta shows the requested change and nothing else.

List what is still wrong as `issues`. An empty list means you found nothing left to fix, not that the sound was heard.

## Music: plan before you write, and write the plan down

Decide these before the first note, then record them with `set_plan` and `set_chords` so the analysis can check the music against them. Each `set_plan` field you send replaces that field (`sections`, `roles`, `notes`); fields you leave out stay as they are, and `notes: ""` clears the notes.

- **Key and tempo.** Calm scenes sit around 70–90 bpm, exploring 100–120, action 130–160, a boss fight up to 180. Minor keys read as tense or sad, major as bright, dorian and mixolydian as adventurous. bpm always counts quarter notes, also in 6/8 and 12/8: a dotted-quarter pulse of 80 is bpm 120.
- **Form.** Game music loops. Eight or sixteen bars in four-bar phrases (A A B A, or A B A C) are enough for a theme; reuse patterns so the listener recognises it. Name the sections in the plan with an `energy` from 1 to 5; `inspect_asset` reports when the measured levels do not follow it.
- **Roles and registers.** One track per job: a lead for the melody, something for harmony (a pad, comping or an arpeggio), a bass, drums. Four tracks carry most game music; the chiptune-8bit profile allows no more than four (chiptune-16bit eight). Give each role a register in the plan (`low`, `high`); leaving it is reported.
- **Chords.** Write one chord per bar or half bar into the chord track first. Reliable progressions: in minor i–VI–III–VII (Am F C G) or i–iv–VII–III; in major I–V–vi–IV (C G Am F) or I–vi–IV–V. Roman numerals count the key's own scale, so in A minor `VI` is F; `V7` in minor gives the raised leading tone. `b` and `#` are read against the major scale, the way borrowed chords are written, unless the key already alters that step: `bVII` is C in D major and in D mixolydian, `#vii°` is G#dim in A minor. As in harmony textbooks, a diminished `vii°`, `vii°7` or `vi°` in a minor key is the raised leading tone or sixth (G#dim, G#dim7, F#dim in A minor). Degree numbers take `b` and `#` the same way: `b3` is the minor third and `b7` the minor seventh in every key, `#7` the leading tone in minor. `find_idioms` with kind `progression` lists more by mood.

## Music: writing the parts

- **Accompaniment follows the chords.** Write bass lines, arpeggios and comping once and let them follow the chord track (`add_pattern` with `follow`). `chord` maps chord tones to chord tones (a third stays a third, passing notes keep their scale steps) — the right choice for bass, arpeggios and comping. `scale` moves a figure by scale steps (sequences, riffs that stay in key); `root` moves it in parallel (power chords, chiptune riffs). Write the figure against the tonic chord, or name another with `chordRef`. With `relativeTo: "chord"` numbers are chord tones (`1 3 5 7 8`, `-5` below), which reads well for such patterns. A note the reference chord does not name but its scale adds (the 7 over a plain tonic triad, the 9) becomes the same degree of each new chord, so a seventh stays a seventh (Ab under Bbm7 in F major). A following pattern moves to the first chord's root the nearer way, at most six semitones from the reference root; every later chord takes the octave closest to the chord before, within a fifth of the reference root, so a bass written on C2 plays I–IV–V–I as C2 F2 G2 C2 and C–G–Am–F as C2 G1 A1 F1 (after a bar with no chord it starts over the nearer way). To keep a part in a narrower register, pick a `chordRef` in the middle of the progression (in F major `chordRef: "C7"` keeps a bass written at G1–F2 from climbing). A note that starts at most an eighth before a chord change and is held at least as long into the new chord is a push: it plays the new chord.
- **Pads** can use chord symbols in braces (`{Am7}:16`); they voice themselves within the `voicing` register with the smallest movement from chord to chord. Do not use braces in a following pattern.
- **Bass** plays the root where each chord begins, mostly below C3. Simple rhythms that lock with the kick work best; add the fifth or an octave jump for movement while the chord lasts. A slash chord in the chord track (C/E) asks for its note in the bass: the critic accepts it there, the plan check reports a slash chord whose bass note is not the lowest, and the track the plan names as bass (`set_plan` roles) plays the slash note wherever its following pattern plays the root, in the octave nearest that root: over `C | G/B | Am | C/G` a bass written on C2 plays C2 B1 A1 G1. Other tracks keep the root.
- **Harmony** holds chord tones in the middle register (C3–C5). Long notes for pads; for chiptune, fast arpeggios of the chord instead (sixteenths, or the `chip-arp` instrument).
- **Melody** sits above the harmony (about C4–C6). Move mostly by step with a few leaps, land on chord tones on strong beats, and give each phrase one high point. Repeat a short motif with small changes rather than inventing new material every bar; a transposed clip (`A+2`) or a copy with one change keeps it recognisable. Leave rests: a melody needs to breathe.
- **Articulation** makes synth parts sound played: `~` glides (with polyphony 1 and the patch's `glide` time, a 303-style slide), `'` staccato for bouncy figures, `v` vibrato on long notes, `^-2` bends for falls, `*3` retriggers for chiptune ratchets.
- **Drums**: kick on beats 1 and 3 (or on every beat for drive), snare or clap on 2 and 4, hats in eighths or sixteenths with accents (`X`) and ghosts (`o`). Change something every fourth bar (an open hat, a fill, a dropped kick) so the loop does not feel mechanical. Macros help: `x(3,8)` and `x(5,8)` give tresillo and cinquillo feels, `f` flams, `r` rolls for build-ups, `x?0.3` adds seeded variation. `find_idioms` with kind `groove` or `fill` has genre patterns.
- **Registers.** Keep the tracks apart: two parts in the same octave with the same rhythm blur into one. Bass and kick own the range below 250 Hz; nothing else should be loud there.
- **Arc.** Start thinner than you end. Bring the drums in after an intro, drop an instrument for a bar before a new section, thicken the last phrase. Automation shapes it further: a volume fade-in (`"1:-24 3:0"`), a filter opening over a build (`cutoff` `"9:-24 13:0"`), a reverb swell before a drop.
- **Loop.** The last bar must lead back into the first: end on the dominant (V) or with a short run or fill, not on a long final chord. Set `loop` in `song_settings` and export with `loop: "wrap"`.
- **Swing** (0.2–0.5) delays the second and fourth sixteenth of every beat at playback; the notation stays on the grid. It loosens sixteenth-note parts for lo-fi, funk and hip-hop. With `swingUnit: 8` in `song_settings` it delays the off-beat eighth instead, for jazz, blues and shuffle from straight eighths (0.33 is the triplet feel). Notes on the triplet grid (grid 3, long-short as 2+1, as the triplet-shuffle and shuffle-boogie idioms write it) are never moved.

Patterns are reusable: a pattern placed four times is written once. Editing it changes every place it is used, which is what you want for a theme and not what you want for a variation. For a variation, copy it with `add_pattern` `copyFrom` and place the copy.

## Music: mixing

Balance by role, measured on each track's own RMS (`tracks[].rmsDb`), relative to the melody:

| Role | dB against the melody |
|---|---|
| melody, bass, drums | 0, -1, -1 |
| counter-melody | -4 |
| arpeggio, percussion | -6 |
| harmony / comping | -7 |
| pad | -9 |
| texture (rain, noise beds) | -12 |

`balance_mix` applies this table (roles from the plan, else guessed) and normalizes the master to the project's LUFS target in one revision; afterwards adjust single tracks by a dB or two where the music needs it. `apply_mix_preset` starts a mix in a style (chiptune dry, synthwave wide with ducking, lofi dark and breathing, orchestral hall, rock punchy, edm pumping, techno ducked deep under the kick and clipped loud, ambient floating) and then balances and normalizes the same way.

Insert effects (`set_inserts`) solve the common mix problems:

- **Low-end hygiene:** EQ `lowGain` -12 at `lowFreq` 150–250 Hz on pads, keys and leads that crowd the bass band (the critic reports `LOW_END_CROWD`).
- **Masking:** when `audibility` of a lead falls under about 25 %, raise it, cut the masking track's band (EQ `midGain` -3 to -6 dB around the lead's centroid), or move one part by an octave.
- **Sidechain ducking:** `duck` {source: the drum track, amount 4–8 dB, release 0.1–0.2 s} on pads or bass gives the pumping of house, synthwave and lo-fi and keeps the kick clear. Ducking follows the level of its source: it reaches the full `amount` when the source track peaks at -12 dBFS or above, track volume included, and less below that. So do not turn the drum track down to make room; keep it near its own level and balance the others against it (`balance_mix` with `reference` set to that track).
- **Compression:** `comp` {threshold -24 to -12, ratio 2–4} evens out a part with big velocity swings; heavier settings flatten it.
- **Lo-fi colour:** EQ `highGain` -6 to -12 above 5–8 kHz, plus `fx.bits`/`fx.downsample` on the patch.
- **Loudness without pumping:** `set_master` `clip` 3–8 dB pushes the mix into a soft clipper before the limiter. Peaks are shaved instead of turned down, so the mix gets louder and denser while `limiterReductionDb` stays near 0. Use it for club music with a loud target (-10 LUFS and above); leave it at 0 for quiet, dynamic music.

## Music: hard techno and rave

The genre is a kick, what happens between the kicks, and loudness. Harmony barely moves; energy comes from adding and removing parts and from filters opening.

- **Setup.** 145–160 bpm (gabber 170–200), a minor or phrygian key, the `techno` project profile (-9 LUFS). Grooves: `hard-techno`, `schranz`, `rave-breakbeat`, `gabber`; the way back in after a breakdown: `kick-roll-drop`.
- **Kick on its own track.** Use the `techno` kit twice: one drum track with only the kick (role `drums`, first in the track list), a second with clap, hats, ride and toms (role `percussion`). Everything else ducks under the kick track. The kick is a sine clipped hard (`fx.driveType: "hard"`, `fx.drive` 0.8–0.95): more drive holds its body longer and squarer, `amp.decay` sets how far it reaches into the beat, `fx.tone` 3–6 kHz how much click is left, and `osc1.semi` tunes it (it sits on G1, 49 Hz; move it to the tonic or fifth of the key within 45–55 Hz). Set these with `patch_params` on the kick lane (`trackId` plus `laneId: "kick"`).
- **Rumble.** The space between the kicks is filled by the `rumble-bass` instrument playing `bass-rumble` (three falling sixteenths after every kick) on the root one or two octaves below the riff, ducked 12–14 dB under the kick. Its `fx.tone` (150–250 Hz) sets how much growl comes through. An off-beat bass (`bass-offbeat-techno`) is the lighter alternative.
- **Riffs.** `acid-glide` or `acid-screech` with `bass-acid-303` and a `cutoff` automation that opens over 8 or 16 bars; `rave-stab` with `comp-rave-stabs` on one minor chord; `hoover` with one voice and `melody-hoover-riff`, slides written as `~`; `supersaw` for the breakdown. `phrygian-techno` (`i | i | i | II`) is all the harmony it needs.
- **Arrangement.** Sixteen- or thirty-two-bar blocks: kick and rumble, add hats, add the clap, bring in the riff with its filter closed, open it, break down (drop the kick and rumble, keep stabs or a pad and a riser from `noise-sweep`), then `kick-roll-drop` back in. Automate `cutoff` and `volume` rather than writing new notes.
- **Mix.** `apply_mix_preset` `techno`: the kick keeps its volume and has no compressor, everything else is balanced against it (the rumble level with the kick before it ducks, the lead 4 dB under it, percussion and acid 7, stabs 8) and ducks deep under it, with a short dark hall and `clip` 6. When you rebalance later, use `balance_mix` with `reference` set to the kick track. Check the result: the kick track should be the loudest stem by several dB, `bandsDb` strongest in sub and bass, `limiterReductionDb` under 2 dB with the clipper doing the work. If the limiter still works hard, lower track volumes or raise `clip`, not the master gain.

You cannot hear whether a kick hits. Read its stem: fundamental at 45–55 Hz, sub and bass bands within a few dB of each other, lower mids 8–12 dB down, and a length that ends before the next beat (0.4 s at 150 bpm). Then ask the user to listen.

## Music: reading the analysis

`inspect_asset` returns `music` for a song. Harmony, key fit, clashes, the plan check and the critic are read from the notes of pitched synth tracks as they sound (chords followed, clips transposed); levels, energy, audibility, sharpness and the loop seam are measured on the render. Drums and tracks that only play noise do not count for the harmony.

- `chords` and `romans` – one entry per bar, named from the notes that actually sound (two names when the harmony changes on a beat inside the bar: in the middle of 4/4, after one or two beats of 3/4, on the second dotted quarter of 6/8; a power chord or a third counts as a chord), and the same as Roman numerals of the key.
- `plan.chords` – planned chords the notes do not play (bar, planned, heard): the root is missing, other notes outweigh the chord tones, the other third, seventh or fifth outweighs the planned one (C7 for Cmaj7, Bm for Bdim, C for Caug), or a slash chord's bass note is not the lowest (planned C/E, heard C). In the score image those chord names are red. Fix the notes, or the chord track if your plan changed.
- `plan.sections` – the measured level of each planned section; `PLAN_ENERGY` warns when a section planned louder is not.
- `plan.registers` – tracks that leave their planned register.
- `critic.findings` – composition problems, each with the fix: `MELODY_LEAPS`, `MELODY_STATIC`, `MELODY_LARGE_LEAPS`, `STRONG_BEAT_NONCHORD`, `NO_BREATH` (no rest of a quarter note or longer for five bars or more), `MOTIF_NONE` (no recurring rhythm or shape), `BASS_ROOT` (the bass is not on the root where chords begin), `BASS_HIGH`, `NO_VARIATION` (the same bar eight times or more), `MONOTONE_RHYTHM`, `REGISTER_CLASH` (two parts in one register with one rhythm; two lines in parallel thirds or sixths are one harmonised line), `RANGE_EXTREME`, `LOW_END_CROWD`, `LOOP_CADENCE` (the loop ends on a chord on the tonic root with a held note), `ENERGY_FLAT`. `critic.metrics` gives the numbers behind them (stepPct, strongBeatChordTonePct, longestPhraseBars, motifReusePct, bassRootPct, roles). Fix them or keep one on purpose and say why.
- `inKeyPct` and `outOfKey` – notes outside the key. A few are fine when meant (a raised leading tone in minor, a passing chromatic note); many mean wrong notes or a wrong key setting.
- `KEY_MISMATCH` – the notes clearly point to another key, which the warning names. Most often it is the relative minor or major: the notes are the same, but the first or last bar or a cadence (G7 to C) rests on the other tonic, and none on the set one (Am F C G with the key set to C major). Set the key with `song_settings`, or let the music start or end on the tonic you mean.
- `clashes` – sustained notes a semitone apart in different tracks. Fix them unless the dissonance is the point.
- `tracks` – per track: note count, `range`, `density` (notes per active bar), `maxPolyphony`, `rmsDb`, `centroidHz`, `bandsDb`, `sharpness`, `activeBars`.
- `audibility` – per track the share of its sound that stays above the rest of the mix, and `maskedBy`. A melody needs about 40 % or more; under 25 % `TRACK_MASKED` warns.
- `energyDb` – the level of every bar: it should follow the arc you planned. `SILENT_BARS` means the song is longer than its content.
- `loopSeam` – `jumpDb` is the level step where the loop jumps back, measured as looping playback plays it; `typicalJumpDb` is the median step between bars inside the loop; `clickDb` of 6 or more means a click. The seam is fine when it is no bigger than the loop's own biggest steps between bars (at least 9, at most 18 dB).
- `level.lufs` against the project's `loudness.musicLufs`; correct with `normalize_loudness` or `balance_mix`. Keep `limiterReductionDb` under 3 dB by lowering track volumes, not by leaning on the limiter.

The score image is a piano roll of up to 16 bars: one colour per track, bar numbers and chord names on top (red where they depart from the plan), lanes for drums and noise-only tracks below, the level per bar at the bottom. Rows of notes outside the key are darker. Songs longer than 16 bars also get an overview image: sections, where every track plays and how busy it is, chords and levels for the whole song. `read_score` gives every track's notes bar by bar as text; `read_notes` gives exact pattern notes to edit.

## Review checklist for music

1. **Harmony** – `chords` equal the chord track (`plan.chords` empty or explained); notes are in key or deliberately not; no unintended clashes.
2. **Melody** – contour, range and repetition from the image, `read_score` and the critic metrics; phrases end on chord tones; there are rests.
3. **Rhythm** – drum pattern, density per track and variation every few bars; no `NO_VARIATION` or `MONOTONE_RHYTHM` left by accident.
4. **Structure and loop** – sections and `energyDb` follow the planned energy; no silent bars; the loop seam is clean and the last bar leads back.
5. **Mix and level** – track balance by role, audibility of the melody, bands not crowded, sharpness not harsh, LUFS near the project target, limiter reduction small.
6. **Fit** – matches the project's direction, track limit and allowed waveforms.
7. **Edit fidelity** – for an edit, `changedBars` (top level of the `inspect_asset` result with `compareTo`; note changes only) and `analysis.delta` (levels and every other headline number, including mix changes) show the requested change and nothing else.
8. **Listening notes** – every open note of the user is dealt with and resolved.

## Adaptive music

Interactive game music needs parts an engine can switch and stack. Plan them in the song: sections that loop on their own (exploration, combat), short `stinger` and `transition` sections (victory, alarm, a fill into the next part), and tracks tagged with `intensity` 1–4 (1: the base that always plays, higher numbers join as the action rises). Each section should start and end so it can loop back into itself. Export with `format: "adaptive"`: the files, a manifest with bars, beats and loop points, and a Godot script that sets up bar-synced transitions and synchronized layers.

## Sources

- sfxr by Tomas Pettersson, the origin of the category generators: <https://www.drpetter.se/project_sfxr.html>
- ITU-R BS.1770, the loudness measurement behind LUFS: <https://www.itu.int/rec/R-REC-BS.1770>
- DIN 45692:2009, the measurement of psychoacoustic sharpness that the sharpness values approximate.
