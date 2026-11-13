---
name: sound-artist
description: Create, inspect and precisely edit game sound effects and music in a running local Sonator service through MCP. Use for Sonator sound design, composing, asset variants and project sound consistency; the existing agent performs the sound-artist role.
---

# Sound Artist

Use the connected Sonator MCP tools. Sonator stores and renders sound; you make the artistic decisions. It is a deterministic synthesizer and contains no model or agent runner. Discover the available tool schemas rather than guessing arguments. If the service is unavailable, report the connection problem; do not substitute an unrelated audio generator.

Before every sound task, call `get_workflow` and apply its current `soundGuide` throughout design and review. The same guide is available as `sonator://sound-guide` and in [references/sound-guide.md](references/sound-guide.md). It covers the anatomy of an effect, reference ranges per category, levels, variants, how to plan and write music, how to read the analysis and the review checklists. The service supplies it again when starting or resuming a run, including when a locally installed copy of this skill is older.

You cannot hear. `inspect_asset` gives you the measurements and a picture of the real render; that is your only evidence. Say so in your final message and ask the user to listen.

## Create and improve

1. Read the project and its sound profile with `list_projects`. Reuse a suitable project or create one. The profile gives the sample rate, the peak target for effects, allowed waveforms and the direction of the game's sound. Make small artistic decisions without repeated questions.
2. For a variant or a sibling sound, load the source with `get_asset` and **inspect it** to learn its length, pitch and level. Use `create_variant` to continue an asset family.
3. Open a run with `start_run`, attaching the existing asset when editing. For a new sound, decide attack, body and tail first, then call `create_asset` with `kind: "sfx"` and the `runId`. Start from a generator with `category` (`coin`, `laser`, `explosion`, `powerup`, `hit`, `jump`, `blip`, `click`, `alarm`, `random`) and a `seed`, or from named `layers` with instrument presets. `list_presets` shows instruments and categories; with `name` it returns the full patch and the parameter table. Give assets names and tags that `find_assets` will find. After a restart, find unfinished runs with `list_runs` and continue with `resume_run`.
4. Shape the sound with bounded `apply_operations` batches. Each operation uses `op`. A layer plays one patch once: `pitch` is a MIDI note (69 = A4 = 440 Hz), `start` and `length` are seconds, `gain` is dB. Change single parameters with `patch_params` and dotted paths, for example `{ "op": "patch_params", "layerId": "tone", "params": { "amp.decay": 0.3, "pitchEnv.amount": 24, "filter.type": "lp", "filter.cutoff": 1800 } }`. Replace a whole sound with `sfx_generate`, vary it with `sfx_mutate`, add a noise snap or a low thump with `add_layer`. The compact response returns the new `revisionId` for the next batch. Do not render audio outside the engine or bring in files from elsewhere.
5. After a meaningful change, call `inspect_asset` with the asset, the `runId` and, when editing, `compareTo` set to the revision you started from. It returns the analysis and a PNG with waveform and spectrogram. **Read the numbers and look at the image.** Compare them with the Sound Guide's ranges for the category and with your intent. Fix `issues` with severity `error` first: `SILENT`, `CLIPPING`. Then the warnings: `LEADING_SILENCE`, `TRAILING_SILENCE`, `QUIET`, `LEVEL_LOW`, `LIMITER_HOT`, `TAIL_CUT`.
6. Once the first complete version is inspected, call `record_review` for exactly that revision with observations against the checklist and the remaining issues. Fix specific findings, inspect again and record another review. Allow at most three correction rounds after the first complete version. Stop sooner when improvements stall; keep the best valid result and name what is unresolved.
7. Call `finish_run`: `completed` when the requested work is done, the last inspection found no technical error and your review lists no issue; otherwise `needs_review`. Return asset and revision IDs, a short account of the sound in numbers (length, pitch movement, peak) and the reminder that it has not been listened to. Export with `export_asset` when requested: `outputDir` writes stable file names straight into the game folder; `format: "ogg"` makes smaller files for game builds.

## Compose music

A song is tracks (synth or drums) that own reusable patterns; clips place the patterns on a bar grid. One tempo and one time signature per song.

1. Plan key, tempo, form, roles and the chord progression as the Sound Guide describes, then open a run and call `create_asset` with `kind: "music"`, `bpm`, `key` (for example `{ "tonic": "A", "scale": "minor" }`), `bars` and `tracks`: `{ "id": "lead", "preset": "chip-lead" }` for a synth track, `{ "id": "drums", "kind": "drums", "kit": "electro" }` for drums. Respect the profile's track limit and allowed waveforms.
2. Create patterns with `add_pattern` (`bars` 1–16; short IDs such as `A`, `B` read best) and write them with compact notation. `get_workflow` returns the grammar as `notation`:
   - `write_notes` takes `lines`, one voice per line: `"A4:4 C5:4 E5:4 C5:4 | D5:4 C5:4 B4:4 r:4"`. An event is `pitch:steps`; `[A3 C4 E4]:16` is a chord, `r:4` a rest, `_:8` holds the previous note or chord (also across a bar line), `@90` sets a velocity. With the default `grid` 4 a step is a sixteenth, so a 4/4 bar has 16 steps; use `grid` 3, 6 or 12 for triplets.
   - `write_drums` takes `lanes`, one character per step: `{ "kick": "x---x---x---x---", "snare": "----x-------x---", "hat": "x-x-x-x-x-x-x-xo" }` with `x` hit, `X` accent, `o` ghost, `-` rest. Lanes you do not name stay as they are.
   - Every bar must add up exactly. A wrong count is rejected with the line, the bar and the count; fix that bar and send the batch again.
3. Place patterns with `arrange` and a `sequence`, one token per bar: `"A _ A _ | B _ A _"`. `_` continues a pattern longer than one bar, `.` is an empty bar. Without `from` the sequence is the whole arrangement of the track; with `from` it replaces the bars it covers. Set the loop region with `song_settings` `loop`.
4. Write the bass and chords first, then the melody, then the drums, and inspect after each stage. `inspect_asset` returns the chord of every bar, the share of notes in key, clashes between tracks, a table per track and a piano-roll image of up to 16 bars (`bars` picks the section). **Compare `chords` with the progression you planned** and fix what differs. Shape instruments with `set_instrument` and `patch_params`, the balance with `update_track` `volume`, `pan` and `sends`.
5. Review against the music checklist of the Sound Guide, at most three correction rounds, then `finish_run`. Export with `export_asset`: `wav` or `ogg` with `loop: "wrap"` for a seamless loop, `stems` for one file per track, `midi` for the notes.

To change part of a song, read it first: `get_asset` shows each track's `sequence` and patterns, `read_notes` returns a pattern in the notation you write. A pattern that is placed several times sounds on every bar it is placed, so editing it changes all of them. To change one place only, copy it with `add_pattern` `copyFrom`, edit the copy and `arrange` it there. Set `editScope.trackIds` and `editScope.bars` to the bars you mean to change; an edit that leaks into other bars is rejected and names them. Verify with `inspect_asset` `compareTo`: `changedBars` lists the bars of every track that sound different.

## Precise editing

- Read the current document and revision with `get_asset` before changing an existing sound. Identify the layer and the parameters that carry the requested change; do not regenerate the whole sound for a local request.
- Supply `expectedRevision`, a unique `requestId` and the active `runId` on each batch. Retry a lost response with the **same** request ID and payload. On a revision conflict, reload and reassess rather than overwriting newer work.
- Set `editScope` to what the task needs: `layerIds` for the layers you may change, `allowInstrumentChanges` for patches, `allowMixChanges` for gain, pan, sends, mute and the master, `allowStructureChanges` for adding, removing, renaming or locking layers. Everything else is rejected, which protects the rest of the sound.
- Locked layers cannot change. Unlock one in its own batch only when the user asks for it.
- Verify an edit with `inspect_asset` and `compareTo`: the `delta` lists every headline number that moved, and the grey outline in the image is the previous waveform. If the delta shows changes you did not intend, undo them.
- `restore_revision` creates a new current revision from an older one; inspect it before finishing.

Technical validity is measurable; whether a sound or a tune feels right in the game is not. Reviews are observations, not proof. Sonator has no sampler, no audio import and no tempo changes within a song; do not claim those exist.
