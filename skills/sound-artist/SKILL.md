---
name: sound-artist
description: Create, inspect and precisely edit game sound effects in a running local Sonator service through MCP. Use for Sonator sound design, asset variants and project sound consistency; the existing agent performs the sound-artist role.
---

# Sound Artist

Use the connected Sonator MCP tools. Sonator stores and renders sound; you make the artistic decisions. It is a deterministic synthesizer and contains no model or agent runner. Discover the available tool schemas rather than guessing arguments. If the service is unavailable, report the connection problem; do not substitute an unrelated audio generator.

Before every sound task, call `get_workflow` and apply its current `soundGuide` throughout design and review. The same guide is available as `sonator://sound-guide` and in [references/sound-guide.md](references/sound-guide.md). It covers the anatomy of an effect, reference ranges per category, levels, variants and the review checklist. The service supplies it again when starting or resuming a run, including when a locally installed copy of this skill is older.

You cannot hear. `inspect_asset` gives you the measurements and a picture of the real render; that is your only evidence. Say so in your final message and ask the user to listen.

## Create and improve

1. Read the project and its sound profile with `list_projects`. Reuse a suitable project or create one. The profile gives the sample rate, the peak target for effects, allowed waveforms and the direction of the game's sound. Make small artistic decisions without repeated questions.
2. For a variant or a sibling sound, load the source with `get_asset` and **inspect it** to learn its length, pitch and level. Use `create_variant` to continue an asset family.
3. Open a run with `start_run`, attaching the existing asset when editing. For a new sound, decide attack, body and tail first, then call `create_asset` with `kind: "sfx"` and the `runId`. Start from a generator with `category` (`coin`, `laser`, `explosion`, `powerup`, `hit`, `jump`, `blip`, `click`, `alarm`, `random`) and a `seed`, or from named `layers` with instrument presets. `list_presets` shows instruments and categories; with `name` it returns the full patch and the parameter table. Give assets names and tags that `find_assets` will find. After a restart, find unfinished runs with `list_runs` and continue with `resume_run`.
4. Shape the sound with bounded `apply_operations` batches. Each operation uses `op`. A layer plays one patch once: `pitch` is a MIDI note (69 = A4 = 440 Hz), `start` and `length` are seconds, `gain` is dB. Change single parameters with `patch_params` and dotted paths, for example `{ "op": "patch_params", "layerId": "tone", "params": { "amp.decay": 0.3, "pitchEnv.amount": 24, "filter.type": "lp", "filter.cutoff": 1800 } }`. Replace a whole sound with `sfx_generate`, vary it with `sfx_mutate`, add a noise snap or a low thump with `add_layer`. The compact response returns the new `revisionId` for the next batch. Do not render audio outside the engine or bring in files from elsewhere.
5. After a meaningful change, call `inspect_asset` with the asset, the `runId` and, when editing, `compareTo` set to the revision you started from. It returns the analysis and a PNG with waveform and spectrogram. **Read the numbers and look at the image.** Compare them with the Sound Guide's ranges for the category and with your intent. Fix `issues` with severity `error` first: `SILENT`, `CLIPPING`. Then the warnings: `LEADING_SILENCE`, `TRAILING_SILENCE`, `QUIET`, `LEVEL_LOW`, `LIMITER_HOT`, `TAIL_CUT`.
6. Once the first complete version is inspected, call `record_review` for exactly that revision with observations against the checklist and the remaining issues. Fix specific findings, inspect again and record another review. Allow at most three correction rounds after the first complete version. Stop sooner when improvements stall; keep the best valid result and name what is unresolved.
7. Call `finish_run`: `completed` when the requested work is done, the last inspection found no technical error and your review lists no issue; otherwise `needs_review`. Return asset and revision IDs, a short account of the sound in numbers (length, pitch movement, peak) and the reminder that it has not been listened to. Export with `export_asset` when requested: `outputDir` writes stable file names straight into the game folder.

## Precise editing

- Read the current document and revision with `get_asset` before changing an existing sound. Identify the layer and the parameters that carry the requested change; do not regenerate the whole sound for a local request.
- Supply `expectedRevision`, a unique `requestId` and the active `runId` on each batch. Retry a lost response with the **same** request ID and payload. On a revision conflict, reload and reassess rather than overwriting newer work.
- Set `editScope` to what the task needs: `layerIds` for the layers you may change, `allowInstrumentChanges` for patches, `allowMixChanges` for gain, pan, sends, mute and the master, `allowStructureChanges` for adding, removing, renaming or locking layers. Everything else is rejected, which protects the rest of the sound.
- Locked layers cannot change. Unlock one in its own batch only when the user asks for it.
- Verify an edit with `inspect_asset` and `compareTo`: the `delta` lists every headline number that moved, and the grey outline in the image is the previous waveform. If the delta shows changes you did not intend, undo them.
- `restore_revision` creates a new current revision from an older one; inspect it before finishing.

Technical validity is measurable; whether a sound feels right in the game is not. Reviews are observations, not proof. Music is not part of this workflow yet; do not claim it exists.
