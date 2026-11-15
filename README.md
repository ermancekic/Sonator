# Sonator

Local sound-effect and music studio with MCP for Codex, Claude and Antigravity, the audio sibling of [Pixelator](https://github.com/ermancekic/Pixelator). Requires Node.js **24.13 or newer**.

![What an agent sees when it inspects a song: piano roll, chords per bar and the level of every bar](docs/assets/inspect-score.png)

## Features

- Projects with sound profiles: sample rate, loudness targets, song defaults, allowed waveforms, instrument bank
- Deterministic synthesizer: two oscillators, unison, wavetables, samples, FM, envelopes, pitch envelope with target and repeat, glide, tracker macros, arpeggio, LFO, filter, resonating body, drive types, bitcrush, phaser, chorus, variation per note
- Sound effects from layers, with 18 generators, mutate with locks, variant sets, morphing and search by description (CLAP)
- Music with tracks, reusable patterns, a chord track that patterns follow, a song plan, piano roll, drum step grid, drum kits (808, 909, hard techno and more), instrument presets, swing and loop region
- Mixer with volume, pan, sends, automation, EQ, compressor, sidechain ducking, hall reverb, level and balance by measurement, master clipper and limiter
- Live playback in the browser that follows edits while it plays
- Analysis for agents that cannot hear: levels, loudness, sharpness, spectrum, pitch contour, chords and Roman numerals per bar, key, clashes, audibility per track, plan check, composition critic and labelled images
- Compact music notation with checked bar lines, macros, articulation, chord symbols and degrees, plus a library of worked examples
- Listening notes from people that agents resolve, and an optional audio-model listener
- MIDI and WAV sample import
- Revisions, undo and redo, edit scopes and locks
- Export: WAV and Ogg with loop points, seamless loops, stems, MIDI, metadata, adaptive bundles with a Godot script, audio sprites and project files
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
