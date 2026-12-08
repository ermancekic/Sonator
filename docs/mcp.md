# Connect MCP

`npm start` must be running and the MCP server switched on (the MCP button at the top right of the editor).

## Codex and Claude Code

```powershell
codex mcp add sonator --url http://127.0.0.1:4318/mcp
claude mcp add --transport http sonator http://127.0.0.1:4318/mcp --scope user
```

## Antigravity

The repository ships [`.agents/mcp_config.json`](../.agents/mcp_config.json) for the workspace. For a global entry, add this to the raw MCP config and keep your other servers:

```json
{ "mcpServers": { "sonator": { "serverUrl": "http://127.0.0.1:4318/mcp" } } }
```

## Stdio bridge

For clients that only start local commands, or when a session is lost after a restart or five idle minutes, use the bridge. It forwards stdio to the running service and opens a new session on its own when the old one has ended:

```powershell
claude mcp add sonator -- cmd /c npm --prefix C:\path\to\Sonator run -s mcp:stdio
```

`-s` keeps npm's own output off the protocol stream; `cmd /c` is needed on Windows. `SONATOR_URL` points the bridge at another local address.

## Tools for agents

- **Start with `get_workflow`.** It returns the Sound Artist skill ([skills/sound-artist/SKILL.md](../skills/sound-artist/SKILL.md)), the Sound Guide with reference ranges and review checklists, the preset names, every patch parameter with its range, the notation grammar and the limits. `list_presets` describes profiles, instruments, kits and generator categories; with `name` it returns a full patch.
- **Create:** `create_asset` makes a sound effect (`kind: "sfx"`, from a generator `category` and `seed`, or from `layers`) or a song (`kind: "music"` with `bpm`, `key`, `bars` and `tracks`). Profile defaults fill what is left out. `sfx_search` ranks generator seeds or mutations against a description with a local CLAP model (about 155 MB, downloaded on first use into `data/models`). `find_idioms` returns worked examples (grooves, fills, bass lines, arpeggios, comping, motifs, progressions, sound-effect recipes) with the operation to paste; `save_idiom` keeps a pattern in the project.
- **Plan and harmony:** `set_plan` records sections with an energy, roles with registers and notes; `set_chords` writes the chord track as chord symbols or Roman numerals (`"i | VI | III | VII"`). Patterns with `follow` (`chord`, `scale`, `root`) play along with it, so one figure serves every chord; `write_notes` with `relativeTo: "chord"` takes chord tones as numbers.
- **Edit:** `apply_operations` runs an atomic batch with `expectedRevision` and a unique `requestId`. Sound effects: `patch_params` with dotted paths (`{"amp.decay": 0.3}`), `set_instrument`, `update_layer`, `add_layer`, `sfx_generate`, `sfx_mutate` (with `lock`), `set_master`. Songs: `add_pattern`, `write_notes`, `write_drums`, `arrange` (`A+5` transposes a placement), `edit_notes`, `transform_notes` (also scale steps, inversion, rotation, strum, arpeggio, legato, echo, humanize), `add_track`, `update_track` (with `intensity`), `song_settings`, `set_automation`, `set_inserts` (EQ, compressor, sidechain ducking). The compact response returns the new revision, the changed bars per track and the validation. `normalize_loudness` and `balance_mix` set levels by measurement in one revision; when nothing changes they make none and reply `changed: false` with the head's `revisionId`, and a stale `expectedRevision` is a `REVISION_CONFLICT`. `apply_mix_preset` sets sends, inserts and master effects of a style and then balances and normalizes.
- **Notation:** melodic lines such as `"A4:4 C5:4 E5:8 | [A3 C4 E4]:16"` (pitch:steps, `r` rest, `_` hold, `@velocity`) with macros (`C4:2!4`, `(A4:2 C5:2)!4`, triplets `(C5 D5 E5):4`, alternation `<C5 D5>`, chance `?0.3`), articulation (`~` glide, `'` staccato, `v` vibrato, `^-2` bend, `*3` retrigger) and chord symbols in braces (`{Am7}:16`); drum lanes such as `{"kick": "x(3,8)x(3,8)"}` with flams, rolls and groups; sequences such as `"A _ B+2 _ | A A . ."`. Every bar must add up; a wrong bar is rejected with line, bar and count. `read_notes` returns a pattern in the same notation, `read_score` every track bar by bar as it sounds.
- **Scope:** `editScope` names writable layers or tracks, song `bars`, and allows instrument, mix, structure and song-setting changes one by one. An edit to a pattern that is placed several times sounds on all of its bars; a scope violation names those bars and the way to keep the edit local.
- **Inspect:** `inspect_asset` renders the revision and returns images plus the analysis: levels and loudness, silence, spectrum bands, sharpness, for sound effects attack, decay, noisiness and pitch contour, for songs chords and Roman numerals per bar, key fit, clashes, a table per track, audibility per track, the loop seam, the plan check (chords not played, section levels, registers) and a critic of the composition with concrete fixes. Songs longer than 16 bars add an overview image. `compareTo` adds the before and after of every number that changed (`analysis.delta`) and, for songs, the bars per track whose notes changed (`changedBars`). `includeAudio` adds a short WAV for clients whose model can listen. `validate_asset` reports the same findings without images.
- **Listening:** people leave listening notes in the editor; `get_feedback` reads them and `resolve_feedback` answers them. `listen` asks an audio model for a second opinion, only when the user configured one (see below).
- **Runs:** `start_run`, `record_review` and `finish_run` record the task. Any edit clears the inspection; `completed` needs an inspection of the current revision without technical errors, a review without open issues and no open listening note. `list_runs` and `resume_run` continue work after a restart.
- **Families and material:** `create_variant`, `create_variant_set`, `morph_assets`; `import_midi` turns a MIDI file into a song with one tempo and time signature (those that last longest; a pickup moves onto the bar grid, notes within 3 ticks of the sixteenth or triplet grid are snapped, General MIDI drums land on the kit lanes) and reports the changes and adjustments, `import_sample` adds a WAV (with source and license) that oscillators play with wave `sample`; `list_samples`, `update_sample`.
- **Export:** `export_asset` writes `wav`, `ogg` (loop points as `LOOPSTART`/`LOOPLENGTH`), `stems`, `midi` (a General MIDI program per track, modes as a text event beside the parallel key signature, a second port past 15 melodic tracks), `json` or `adaptive` (sections, stingers, intensity layers, a manifest and a Godot set-up script) to `data/exports` or straight into a game folder with `outputDir`; `loop: "wrap"` makes a song repeat seamlessly in any engine and `metadata: true` adds a `.meta.json` with tempo, beats and loop points (for a cut or wrapped loop counted from the loop start). The reply lists the length and loop points of every audio file. `export_sprite` packs sound effects into one file with a Howler.js map.

## Optional listener

`listen` sends a mono excerpt to an audio model and returns its answer as an opinion. It is off unless Sonator starts with one of these:

```powershell
$env:SONATOR_LISTENER = "gemini"; $env:GEMINI_API_KEY = "…"            # Google Gemini
$env:SONATOR_LISTENER = "openai"; $env:SONATOR_LISTENER_URL = "http://127.0.0.1:8000/v1"; $env:SONATOR_LISTENER_MODEL = "…"   # an OpenAI-compatible server, e.g. a local Qwen-Omni
```

`SONATOR_LISTENER_KEY` and `SONATOR_LISTENER_MODEL` override key and model. With Gemini the audio leaves your computer.

Sonator renders what an agent writes; it generates no audio with a model, and an agent judges sound from analysis only. Reviews say so, and a person should listen before a sound ships.
