# Sound Guide

Version 2026-11-13.1 · `sonator://sound-guide`

Working rules for sound effects made with Sonator, plus the review checklist that `record_review` expects. Sonator is a deterministic synthesizer: you set notes and parameters, it renders them. You decide what sounds right.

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

## Review checklist

`record_review` takes observations for the inspected revision. Cover every point with the numbers you saw:

1. **Envelope** – `durationSec`, `attackMs`, `decayMs`, leading and trailing silence fit the event.
2. **Pitch** – start, end and contour match the intent; noise where noise is meant.
3. **Tone** – centroid, bands and noisiness fit the size and material; no unintended low rumble, no harshness.
4. **Level** – peak near the project target, no clipping, limiter reduction small.
5. **Fit** – matches the project's direction and allowed waveforms, and its sibling assets.
6. **Edit fidelity** – for an edit, the `compareTo` delta shows the requested change and nothing else.

List what is still wrong as `issues`. An empty list means you found nothing left to fix, not that the sound was heard.

## Sources

- sfxr by Tomas Pettersson, the origin of the category generators: <https://www.drpetter.se/project_sfxr.html>
- ITU-R BS.1770, the loudness measurement behind LUFS: <https://www.itu.int/rec/R-REC-BS.1770>
