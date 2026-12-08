<p align="center">
  <img src="docs/assets/readme-header.png" alt="Sonator – your sound and music studio" width="100%">
</p>

<h1 align="center">Sonator</h1>

<p align="center">
  A local sound-effect and music studio with a built-in MCP server.<br>
  Design sounds and compose songs yourself, or let your AI agents make them.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-e0638d"></a>
  <a href="https://nodejs.org"><img alt="Node.js 24.13 or newer" src="https://img.shields.io/badge/Node.js-24.13%2B-2f9a5c"></a>
  <a href="docs/mcp.md"><img alt="MCP server" src="https://img.shields.io/badge/MCP-server-2a5ea8"></a>
</p>

<p align="center">
  <a href="#connect-mcp"><img alt="Claude Code" src="https://img.shields.io/badge/Claude%20Code-7a4398"></a>
  <a href="#connect-mcp"><img alt="Codex" src="https://img.shields.io/badge/Codex-7a4398"></a>
  <a href="#connect-mcp"><img alt="Antigravity" src="https://img.shields.io/badge/Antigravity-7a4398"></a>
  <a href="docs/editor.md#export"><img alt="Godot" src="https://img.shields.io/badge/Godot-b0683f"></a>
  <a href="docs/editor.md#export"><img alt="MIDI" src="https://img.shields.io/badge/MIDI-b0683f"></a>
  <a href="docs/editor.md#export"><img alt="WAV and Ogg" src="https://img.shields.io/badge/WAV%20%26%20Ogg-b0683f"></a>
  <a href="https://github.com/ermancekic/Modelator"><img alt="Modelator" src="https://img.shields.io/badge/Modelator-b0683f"></a>
  <a href="https://www.typescriptlang.org"><img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-6e7199"></a>
  <a href="https://react.dev"><img alt="React" src="https://img.shields.io/badge/React-6e7199"></a>
</p>

## Features

- Projects with sound profiles: sample rate and loudness targets
- Song defaults and allowed waveforms per project
- Instrument presets and a project instrument bank
- Deterministic synthesizer: two oscillators, FM, unison and wavetables
- Project samples as oscillator sources
- Envelopes, pitch envelope with target and repeat, glide
- Tracker macros, arpeggio, LFO and filter
- Resonating body, drive types, bitcrush, phaser and chorus
- Variation per note
- Sound effects from layers, with 18 generators
- Mutate with locks, variant sets and morphing
- Sound search by description (CLAP)
- Songs from tracks and reusable patterns
- A chord track that patterns follow
- Song plan with sections, energy and roles
- Piano roll and drum step grid
- Drum kits: 808, 909, hard techno and more
- Swing and loop region
- Mixer with volume, pan, sends and automation
- EQ, compressor and sidechain ducking per track
- Hall reverb, master clipper and limiter
- Loudness and mix balance set by measurement
- Mix presets per style
- Live playback in the browser that follows your edits
- Analysis for agents: levels, loudness, sharpness, spectrum, pitch contour
- Chords and Roman numerals per bar, key, clashes, audibility
- Plan check, composition critic and labelled images
- Compact music notation with checked bar lines
- Macros, articulation, chord symbols and degrees in notation
- Library of worked examples
- Listening notes from people that agents resolve
- Optional audio-model listener
- MIDI and WAV sample import
- Revisions, undo and redo, edit scopes and locks
- WAV and Ogg export with loop points and seamless loops
- Export of stems, MIDI, metadata, audio sprites and project files
- Adaptive music bundles with a Godot script
- English and German interface
- MCP runs with an inspect-before-finish gate
- Agent status and a stdio bridge

## Generated example

[![Citadel of Dawn: the overview of all 36 bars, with sections, tracks and the level of every bar](docs/assets/examples/citadel-of-dawn.png)](docs/assets/examples/citadel-of-dawn.ogg)

[Citadel of Dawn](docs/assets/examples/citadel-of-dawn.ogg) (Ogg, 83 s): an epic hybrid-orchestral piece in D minor, composed by Gemini 4 Neon (XHigh) in the Antigravity CLI, working in Sonator over MCP.

## What agents see

![A song as inspect_asset shows it: piano roll, chords per bar and the level of every bar](docs/assets/inspect-score.png)

A song: every track's notes, the chords heard in each bar and the level of every bar.

![A sound effect as inspect_asset shows it: waveform over a spectrogram with the detected pitch](docs/assets/inspect-sound.png)

A coin sound: its waveform over a spectrogram, with the detected pitch in cyan.

The banners at the top and bottom of this README were also made with Sonator.

## Start

Requires Node.js **24.13 or newer**.

```powershell
npm install
npm run build
npm start
```

[Open the editor](http://127.0.0.1:4318). Keep the terminal open while you work. Sonator uses port 4318, so it runs next to [Pixelator](https://github.com/ermancekic/Pixelator) on 4317.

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

![Sonator waveform](docs/assets/readme-footer.png)
