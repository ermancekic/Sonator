# Sonator

Local sound-effect and music studio with MCP for Codex, Claude and Antigravity, the audio sibling of [Pixelator](https://github.com/ermancekic/Pixelator). Requires Node.js **24.13 or newer**.

![What an agent sees when it inspects a song: piano roll, chords per bar and the level of every bar](docs/assets/inspect-score.png)

## Features

- Projects with sound profiles: sample rate, loudness targets, song defaults, allowed waveforms, instrument bank
- Deterministic synthesizer: two oscillators, FM, envelopes, pitch envelope, arpeggio, LFO, filter, drive, bitcrush, chorus
- Sound effects from layers, with generators (coin, laser, explosion, power-up, hit, jump, blip, click, alarm), mutate and variants
- Music with tracks, reusable patterns on a bar grid, piano roll, drum step grid, drum kits, instrument presets, swing and loop region
- Mixer with volume, pan, reverb and delay sends and a master limiter
- Live playback in the browser that follows edits while it plays
- Analysis for agents that cannot hear: levels, loudness, spectrum, pitch contour, chords per bar, key, clashes, per-track levels and labelled images
- Compact music notation with checked bar lines for agents
- Revisions, undo and redo, edit scopes and locks
- Export: WAV with loop points, Ogg Vorbis, seamless loops, stems, MIDI and project files
- English and German interface
- MCP runs with an inspect-before-finish gate, agent status and a stdio bridge

## Start

```powershell
npm install
npm run build
npm start
```

[Open the editor](http://127.0.0.1:4318). Keep the terminal open while you work. Sonator uses port 4318, so it runs next to Pixelator on 4317.

## Connect MCP

With the app running and the MCP server switched on:

```powershell
# Codex
codex mcp add sonator --url http://127.0.0.1:4318/mcp

# Claude Code
claude mcp add --transport http sonator http://127.0.0.1:4318/mcp --scope user
```

**Antigravity:** add this under **MCP Servers → Manage MCP Servers → View raw config** and keep your existing servers:

```json
{ "mcpServers": { "sonator": { "serverUrl": "http://127.0.0.1:4318/mcp" } } }
```

Then reload the MCP connection in the client. [More details](docs/mcp.md) · [Editor](docs/editor.md) · [Tests](docs/testing.md) · [Verification](docs/verification.md)

Data lives in `data/`. For backups, stop the app and copy the folder.

[MIT License](LICENSE)
