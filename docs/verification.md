# Verification

## 2026-11-14: noise tracks, richer chords, inspect note

**Automated:** `npm run typecheck` and `npm run build` pass; `npm test` passes 193 tests in 15 files.

**On real songs:** the six songs of a model comparison (two briefs, three agents each) were analysed again from a copy of the database:

- the rain textures of two lo-fi songs are now `unpitched` and no longer feed the chord names; the piano roll of one of them spans A1–C6 instead of reaching up to C8, with the rain drawn as a lane;
- the chords of that song's A section now equal its plan bar by bar: `Fmaj9 | Am7 D9 | Gm7 | C9 | Bbmaj9 | Bbm6 | Am7 D9 | Gm7 C7b9` (before: `Fmaj7 | Am7 D | Gm7 | C | Bbadd9 Bbmaj7 | Bbm6 | Am7 D | Gm7 Bbdim`); its `C9sus4 C7b9` turnaround was read as `Bbadd9/C Bbdim`;
- in the three chiptune songs three bars changed, all towards the planned chord or a reading that covers every note.

**Not verified:** a run through the live MCP endpoint (the service was not running), and how anything sounds.

## 2026-11-13: first version

**Automated:** `npm run typecheck` and `npm run build` pass; `npm test` passes 190 tests in 15 files.

**Through the real MCP endpoint:** a scripted Streamable-HTTP client ran the documented workflow against `npm start`:

- nine sound effects (eight generated, one built from two FM bell layers), each with `get_workflow`, `start_run`, `create_asset`, `inspect_asset`, a level correction verified with `compareTo`, `record_review`, `finish_run` and `export_asset` with `outputDir`; all finished as `completed`;
- a 16-bar song in A minor with lead, arpeggio, triangle bass and chip drums, written in notation; the chords measured per bar matched the planned progression (`Am F C G | Am F C G | F G Em Am-E | Am F C G`), the tracks were balanced from the per-track table and the loudness matched the project target (-16 LUFS); exported as a whole song, as a seamless loop (WAV and Ogg) and as MIDI.

**Independent file checks** with Python's standard library only:

- every WAV opens in the `wave` module with the expected channels, rate and frame count; the loop export is exactly 16 bars (1 282 909 frames at 132 bpm) and its `smpl` loop points cover the whole file;
- the MIDI file parses as format 1 with a tempo of 132 bpm and 682 notes, the sum of the four tracks;
- the Ogg loop has a valid CRC on all 131 pages, a Vorbis identification header with 2 channels at 44.1 kHz and exactly 1 282 909 frames, the same as the WAV loop.

**Stdio bridge:** covered by tests against a fake service and a real one (reconnect after an expired session, wrapped HTTP failures, disconnect on exit, agent shown as connected).

**Interface:** the web shell was checked in headless Chromium while it was ported from Pixelator (menus, dialogs, library, history, undo and redo, live updates from an agent, language switch, narrow widths).

**Not verified:**

- The sound-effect and music editors in a browser. They compile, build and their logic is tested through pure helpers, but they have not been clicked through: the development server was stopped by the system because memory ran low, and was not started again.
- Live playback (worklet streaming, gapless loops, edits while playing) in a browser.
- How anything sounds. The listening samples are in `data/exports/hoerprobe-sfx` and `data/exports/hoerprobe-musik`.
- A session with a real Codex, Claude Code or Antigravity client; only the scripted client and the stdio tests talked to the endpoint.
- Decoding the Ogg file in a browser or game engine.
