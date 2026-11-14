# Sound Guide

Version 2026-11-14.1 · `sonator://sound-guide`

Working rules for sound effects and music made with Sonator, plus the review checklists that `record_review` expects. Sonator is a deterministic synthesizer: you set notes and parameters, it renders them. You decide what sounds right.

## You cannot hear

You judge a sound by its measurements and its picture, never by ear. Treat that as a real limit:

- Look at every `inspect_asset` result: the analysis numbers first, then the image (waveform on top, spectrogram below, cyan line = detected pitch).
- Do not infer the sound from the operations you sent. Parameters interact; only the render shows what came out.
- Say in your final message that your review is based on analysis and that the user should listen. Never write that something "sounds good".
- When the numbers match the intent but you are unsure about the character, finish as `needs_review` and say what to listen for.

## Anatomy of a sound effect

Every effect has three parts. Decide each one on purpose.

| Part | What it tells the player | Parameters |
|---|---|---|
| Attack | That something happened, right now | `amp.attack`, a noise snap layer, `pitchEnv` |
| Body | What happened: pitch, material, size | waveform, `pitch`, `arp`, `filter`, `fm` |
| Tail | How big and how far away | `amp.decay`, `amp.release`, reverb and delay sends |

- Game effects start on the frame of the event. Keep `silence.leadMs` at 0 and `sfx.attackMs` under 10 ms unless the effect is a swell.
- Short beats long. An effect that plays often (steps, shots, UI) must end quickly so repeats do not pile up.
- One idea per layer: a tone, a noise snap, a low thump. Two or three layers are usually enough.
- Pitch movement carries meaning: rising reads as gain or success, falling as loss, shot or damage.
- Low frequencies read as large and heavy, high ones as small and light.

## Reference ranges by category

Typical values for the classic game categories (compare with the sfxr family of generators). They are starting points, not rules; a deliberate exception is fine when you can say why.

| Category | Length | Pitch | Tone | Notes |
|---|---|---|---|---|
| click | 10–60 ms | 1–4 kHz, short drop | bright, centroid above 1.5 kHz | no tail |
| blip | 40–120 ms | steady 500–1500 Hz, or one step up | tonal, noisiness under 0.2 | for menus and text |
| coin | 150–500 ms | two notes, the second a fourth, fifth or octave higher; starts at 900–1500 Hz | bright and tonal | instant attack, ringing decay |
| jump | 120–300 ms | rises by 7–18 semitones within 150–700 Hz | tonal | fades while rising |
| laser | 80–350 ms | falls by 1.5–3 octaves from 1–3 kHz | tonal to buzzy | instant attack |
| hit | 50–200 ms | low thud at 100–300 Hz that drops a little | thud plus noise snap | distortion helps |
| explosion | 0.6–2.5 s | none (noisiness above 0.4) plus a thump under 100 Hz | dark, centroid under 1 kHz | long decay, some reverb |
| powerup | 0.4–1.2 s | rising run of 3–6 notes or a sweep of an octave or more | bright, sustained | ends higher than it starts |
| alarm | 0.5–1.5 s | wobbles 3–8 times per second | tonal | steady level, loops cleanly |

Reading the analysis:

- `sfx.pitch.startHz` → `endHz` and `contourHz` (eight readings over the audible part) show the pitch movement. `null` means no clear pitch at that point, which is expected for noise.
- `sfx.noisiness` runs from 0 (pure tone) to 1 (noise).
- `spectrum.centroidHz` is the brightness; `spectrum.bandsDb` lists sub, bass, low-mid, mid, high-mid, high.
- `sfx.attackMs` is the time to reach 90 % of the loudest point; `sfx.decayMs` the time from there until the sound has dropped by 20 dB.

## Level

- Aim the peak at the project's `loudness.sfxPeakDb` (usually -3 dBFS). Adjust with `set_master` `gain`: the needed change is target minus `level.peakDb`.
- `level.limiterReductionDb` above 3 dB means layers are too loud together. Lower layer gains instead of leaning on the limiter.
- `level.clippedSamples` must be 0.
- Sounds that belong together (footsteps, a weapon set) should sit within about 3 dB RMS of each other. Compare their analyses.

## Variants

Repeated effects need variation or they sound mechanical. Use `create_variant`, then `sfx_mutate` with a small `amount` (0.05–0.15) and a new `seed`, or change one thing by hand: pitch by a semitone or two, decay by 10–20 %. Keep length and level close to the original.

## Review checklist for sound effects

`record_review` takes observations for the inspected revision. Cover every point with the numbers you saw:

1. **Envelope** – `durationSec`, `attackMs`, `decayMs`, leading and trailing silence fit the event.
2. **Pitch** – start, end and contour match the intent; noise where noise is meant.
3. **Tone** – centroid, bands and noisiness fit the size and material; no unintended low rumble, no harshness.
4. **Level** – peak near the project target, no clipping, limiter reduction small.
5. **Fit** – matches the project's direction and allowed waveforms, and its sibling assets.
6. **Edit fidelity** – for an edit, the `compareTo` delta shows the requested change and nothing else.

List what is still wrong as `issues`. An empty list means you found nothing left to fix, not that the sound was heard.

## Music: plan before you write

Decide these before the first note, and say them in the run prompt or your first message:

- **Key and tempo.** Calm scenes sit around 70–90 bpm, exploring 100–120, action 130–160, a boss fight up to 180. Minor keys read as tense or sad, major as bright, dorian and mixolydian as adventurous.
- **Form.** Game music loops. Eight or sixteen bars in four-bar phrases (A A B A, or A B A C) are enough for a theme; reuse patterns so the listener recognises it.
- **Roles.** One track per job: a lead for the melody, something for harmony (a pad, or an arpeggio), a bass, drums. Four tracks carry most game music; a chiptune profile allows no more.
- **Chords.** Write one chord per bar or half bar first. Reliable progressions: in minor i–VI–III–VII (Am F C G) or i–iv–VII–III; in major I–V–vi–IV (C G Am F) or I–vi–IV–V. Everything else follows from them.

## Music: writing the parts

- **Bass** plays the root of the chord on the first beat, mostly below C3. Simple rhythms that lock with the kick work best; add the fifth or an octave jump for movement.
- **Harmony** holds chord tones in the middle register (C3–C5). Long notes for pads; for chiptune, fast arpeggios of the chord instead (sixteenths, or the `chip-arp` instrument).
- **Melody** sits above the harmony (about C4–C6). Move mostly by step with a few leaps, land on chord tones on strong beats, and give each phrase one high point. Repeat a short motif with small changes rather than inventing new material every bar. Leave rests: a melody needs to breathe.
- **Drums**: kick on beats 1 and 3 (or on every beat for drive), snare or clap on 2 and 4, hats in eighths or sixteenths with accents (`X`) and ghosts (`o`). Change something every fourth bar (an open hat, a fill, a dropped kick) so the loop does not feel mechanical.
- **Registers.** Keep the tracks apart: two parts in the same octave with the same rhythm blur into one. Bass and kick own the range below 250 Hz; nothing else should be loud there.
- **Arc.** Start thinner than you end. Bring the drums in after an intro, drop an instrument for a bar before a new section, thicken the last phrase.
- **Loop.** The last bar must lead back into the first: end on the dominant (V) or with a short run or fill, not on a long final chord. Set `loop` in `song_settings` and export with `loop: "wrap"`.
- **Swing** (0.2–0.5) loosens straight sixteenths for lo-fi, funk and shuffle feels. It delays every second sixteenth at playback; the notation stays on the grid.

Patterns are reusable: a pattern placed four times is written once. Editing it changes every place it is used, which is what you want for a theme and not what you want for a variation. For a variation, copy it with `add_pattern` `copyFrom` and place the copy.

## Music: reading the analysis

`inspect_asset` returns `music` for a song. Harmony, key fit and clashes are read from the notes of pitched synth tracks; levels, energy and the loop seam are measured on the render. Drums and tracks that only play noise (`noise`, `pink`, `lfsr`; marked `unpitched` in `tracks`) do not count for the harmony, so a rain or crackle texture can sit on any note. Check it against your plan:

- `chords` – one entry per bar, named from the notes that actually sound (two names when the harmony changes mid-bar). It must match the progression you intended. Names cover triads, sus, 6, 7, 9, 7b9 and 13 chords; a seventh chord is recognised without its fifth, and richer chords show as a close relative, for example an 11th as a 9th. `?` means the notes form no known chord; a single note name means only one pitch class sounds.
- `inKeyPct` and `outOfKey` – notes outside the key. A few are fine when meant (a raised leading tone in minor, a passing chromatic note); many mean wrong notes or a wrong key setting.
- `clashes` – sustained notes a semitone apart in different tracks. Fix them unless the dissonance is the point.
- `tracks` – per track: note count, `range`, `density` (notes per active bar), `maxPolyphony`, `rmsDb`, `centroidHz`, `bandsDb`, `activeBars`. Lead, bass and drums should be within about 4 dB RMS of each other, pads 6–10 dB below. Two tracks that are both loud in the same band mask each other.
- `energyDb` – the level of every bar: it should follow the arc you planned. `SILENT_BARS` means the song is longer than its content.
- `loopSeam` – the level jump from the last looped bar back to the first.
- `level.lufs` against the project's `loudness.musicLufs`; correct with `set_master` `gain`. Keep `limiterReductionDb` under 3 dB by lowering track volumes, not by leaning on the limiter.

The image is a piano roll of up to 16 bars: one colour per track, bar numbers and chord names on top, lanes for drums and noise-only tracks below, the level per bar at the bottom. Rows of notes outside the key are darker. Use it to check contour, register separation and rhythm at a glance; use `read_notes` for exact pitches.

## Review checklist for music

1. **Harmony** – `chords` equal the intended progression; notes are in key or deliberately not; no unintended clashes.
2. **Melody** – contour, range and repetition from the image and `read_notes`; phrases end on chord tones; there are rests.
3. **Rhythm** – drum pattern, density per track and variation every few bars.
4. **Structure and loop** – sections and `energyDb` follow the plan; no silent bars; the loop seam is clean and the last bar leads back.
5. **Mix and level** – track balance from `tracks`, bands not crowded, LUFS near the project target, limiter reduction small.
6. **Fit** – matches the project's direction, track limit and allowed waveforms.
7. **Edit fidelity** – for an edit, `changedBars` and `delta` show the requested change and nothing else.

## Sources

- sfxr by Tomas Pettersson, the origin of the category generators: <https://www.drpetter.se/project_sfxr.html>
- ITU-R BS.1770, the loudness measurement behind LUFS: <https://www.itu.int/rec/R-REC-BS.1770>
