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
- **Create:** `create_asset` makes a sound effect (`kind: "sfx"`, from a generator `category` and `seed`, or from `layers`) or a song (`kind: "music"` with `bpm`, `key`, `bars` and `tracks`). Profile defaults fill what is left out.
- **Edit:** `apply_operations` runs an atomic batch with `expectedRevision` and a unique `requestId`. Sound effects: `patch_params` with dotted paths (`{"amp.decay": 0.3}`), `set_instrument`, `update_layer`, `add_layer`, `sfx_generate`, `sfx_mutate`, `set_master`. Songs: `add_pattern`, `write_notes`, `write_drums`, `arrange`, `edit_notes`, `transform_notes`, `add_track`, `update_track`, `song_settings`. The compact response returns the new revision, the changed bars per track and the validation.
- **Notation:** melodic lines such as `"A4:4 C5:4 E5:8 | [A3 C4 E4]:16"` (pitch:steps, `r` rest, `_` hold, `@velocity`), drum lanes such as `{"kick": "x---x---x---x---"}`, sequences such as `"A _ B _ | A A . ."`. Every bar must add up; a wrong bar is rejected with line, bar and count. `read_notes` returns a pattern in the same notation.
- **Scope:** `editScope` names writable layers or tracks, song `bars`, and allows instrument, mix, structure and song-setting changes one by one. An edit to a pattern that is placed several times sounds on all of its bars; a scope violation names those bars and the way to keep the edit local.
- **Inspect:** `inspect_asset` renders the revision and returns a PNG plus the analysis: levels and loudness, silence, spectrum bands, for sound effects attack, decay, noisiness and pitch contour, for songs chords per bar, key fit and clashes (read from the notes of pitched tracks; noise textures and drums do not count), a table per track and the loop seam. `compareTo` adds the before and after of every number that changed. `includeAudio` adds a short WAV for clients whose model can listen. `validate_asset` reports the same findings without images.
- **Runs:** `start_run`, `record_review` and `finish_run` record the task. Any edit clears the inspection; `completed` needs an inspection of the current revision without technical errors and a review without open issues. `list_runs` and `resume_run` continue work after a restart.
- **Export:** `export_asset` writes `wav`, `ogg`, `stems`, `midi` or `json` to `data/exports` or straight into a game folder with `outputDir`; `loop: "wrap"` makes a song repeat seamlessly in any engine.

Sonator renders what an agent writes; it generates no audio with a model, and an agent judges sound from analysis only. Reviews say so, and a person should listen before a sound ships.
