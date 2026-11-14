# Verification

## 2026-11-15: quality test with two composing agents

**Automated:** `npm run typecheck` and `npm run build` pass; `npm test` passes 359 tests in 26 files.

**Quality test:** two agents composed the two briefs of the earlier model comparison again with the new tools: *Wolkenpass* (overworld theme, D mixolydian, 48 bars, chiptune-16bit) and *Laternencafé* (hub theme, F major, 32 bars, lofi). All eight songs were analysed with the current analysis:

| | Batches | Critic findings | Melody audible | LUFS from target | Planned chords missed |
|---|---|---|---|---|---|
| Six earlier songs (three models) | 5–19 | 1–3 | 56–95 % | within 0.2 dB | not planned |
| Wolkenpass, new | 11 | 0 | 96 % | +0.1 dB | 0 |
| Laternencafé, new | 14 | 0 | 96 % | 0.0 dB | 0 |

No clashes in any song; two earlier songs carried a `TRACK_HARSH` warning, the new ones none. The range from the quietest to the loudest bar is wider in the new songs (13–14 dB against 7–13 dB), and their section levels follow the planned energies (no `PLAN_ENERGY` warning); the earlier songs had no plan to check against.

**Fixed from the agents' reports:** a seventh the reference chord takes from the key followed the key under borrowed chords (A instead of Ab under Bbm7 in F major); `set_automation` accepted `clear` together with `points` and dropped the points; `balance_mix` measured each track over the whole song instead of the bars it plays; `normalize_loudness` committed revisions that changed nothing; `read_score` dropped strummed notes without a trace; held notes were missing from `activeBars` and the overview; `meta.json` of a loop export counted bars from the song start; a bass walking inside a chord split its bar into two chord names; overview labels were dropped or crossed by bar lines. Missing descriptions (drive raises the level, kit lanes, `set_plan` keeps fields left out, where `changedBars` and `delta` are, follow range, `arrange` `clips`, correction rounds) are added.

**Not verified:** how the songs sound; nobody has listened to them yet. The earlier songs were made before the critic and the plan check existed, while the new agents could fix what these report, so the table shows that the tools work as a feedback loop, not that the music sounds better. Chromatic notes in read-outs are still spelled with the key's accidentals (F# appears as Gb in F major).

## 2026-11-14: chord track, critic, production tools, adaptive export, listening notes

**Automated:** `npm run typecheck` and `npm run build` pass; `npm test` passes 356 tests in 26 files (new: composition, features, search, io, ears, content, idioms and four editor-helper files).

**Through the real MCP endpoint:** a scripted Streamable-HTTP client composed a 32-bar overworld theme against a running service with a temporary data folder, in about 15 seconds:

- the song was built with `set_plan` (sections with energy, roles with registers) and `set_chords` with Roman numerals, a bass and an arpeggio written once as chord tones that follow the chord track, a melody with a glide, vibrato and a transposed clip, drums with a roll fill, `apply_mix_preset` chiptune, `inspect_asset`, `read_score` and an adaptive export (8 files);
- it found four faults that are fixed: `bVII` in D mixolydian resolved to B instead of C (accidentals now count against the major scale unless the key already alters the step, and named Roman numerals read back to the same root); the critic flagged the ostinato of bass and arpeggio as monotonous (now only melody, counter-melody and long comping); the plain chip square lead counted as harsh (threshold now above white noise); a downbeat at the seam nearly counted as a click (the seam step is now compared with the largest step around it);
- after the fixes the planned chords equal what sounds, the critic names melody notes off the chord on strong beats and the registers the plan sets, the score image marks departures in red and the overview shows sections, track activity and levels.

**Existing sounds unchanged:** all 16 assets of a copy of the database were rendered with the previous renderer (from git) and the new one. The nine sound effects are identical sample for sample; the seven songs differ by at most 1.8·10⁻⁷ (error about −144 dB), the rounding of the new track buses.

**CLAP:** the real model (8-bit weights, 155.5 MB, first load 39 s, then 1.8 s) ranked a falling square sweep (0.554) above white noise (0.198) and a low sine (0.138) for "a laser shot". The `sfx_search` tool itself is tested with a stand-in model.

**Editor:** driven in headless Chrome against a throwaway service: listening notes, sample import and playback, MIDI import, adaptive and metadata exports, chord and section rows, follow modes, inserts, automation, intensity, loudness and balance buttons, critique list; English and German; no console errors.

**Not verified:**

- How anything sounds. The new generators, kits, instruments and idioms are judged by measurements only.
- The Godot script in Godot, the Ogg loop comments in RPG Maker, and the adaptive bundle in any engine.
- `listen` against a real Gemini or Qwen-Omni endpoint (tested with mocked requests only).
- A session with a real Codex, Claude Code or Antigravity client; only scripted clients talked to the endpoint.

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
