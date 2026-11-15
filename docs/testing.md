# Testing

`npm run typecheck`, `npm test` and `npm run build` are the automated checks. Passing them proves that the engine, the analysis and the service behave as specified; it does not prove that anything sounds good. That needs a listener.

## Technical integrity

| Area | Expectation |
|---|---|
| Determinism | The same document renders to identical samples every time, and independently of how the caller slices its requests (the editor's preview equals the export). |
| Oscillators | A4 is 440 Hz at full scale; triangle, saw and square have their expected level and no DC offset; noise is seeded per sound. |
| Envelopes and modulation | Attack, decay, sustain and release follow their times; pitch envelope, arpeggio and vibrato move the pitch; velocity scales the level. |
| Filter and effects | Low- and high-pass cut what they should; reverb, delay, drive, bit and rate reduction act only where sent; the limiter holds -1 dBFS. |
| Robustness | 200 random valid patches render without NaN, infinity or runaway levels. |
| Analysis | Level, pitch, brightness, noisiness, attack and decay are measured correctly; the ITU-R BS.1770 reference tone reads -23 LUFS; silence, clipping and lead-in are reported. |
| Generators | Every category starts at once, stays within the level budget and matches the Sound Guide's ranges. |
| Documents | Broken documents are rejected with a reason; profile rules warn, or reject when binding; operations are atomic. |
| Edit scope | Instrument, mix, structure and song-setting changes need their permission; locked layers and tracks stay unchanged; an edit to a reused pattern that leaks into other bars is rejected and names them. |
| Notation | Lines, chords, holds, triplets and drum lanes parse; wrong bars are reported with line, bar and count; formatting round-trips. Progressions in odd meters round-trip. |
| Music theory | Notes and chords are spelt in the key (Bb and Ab in C major, C# in D minor, Cb in Gb major); Roman numerals follow the spelling (#i°7, bVII); vii° in minor is the leading-tone chord; degree accidentals read like Roman numerals; MIDI key signatures follow the spelt tonic. |
| Songs | Notes play at their place, swing delays the second and fourth sixteenth of each beat (also when played timing moves them a little), loops repeat without a gap and restart notes held into the loop, seeking restarts held notes, solo and mute work, stems ignore mute. |
| Song analysis | Chords per bar (including ninth, thirteenth and altered chords and shell voicings), key fit, sustained clashes, silent bars, loop seam and per-track levels match constructed songs; noise-only tracks stay out of the harmony and get a lane in the piano roll. |
| Files | WAV and MIDI bytes match golden files; WAV loop points round-trip; Ogg keeps the exact frame count. |
| Store | Revisions, idempotency and runs survive a restart; interrupted runs resume; deleting a project removes everything that belongs to it. |
| Service | REST and MCP share validation; optimistic concurrency and idempotent retries; host and origin checks; MCP can be stopped and started; sessions report their agent. |
| Run gate | Any edit clears the inspection; finishing needs an inspection of the head revision without technical errors and a review without open issues. |
| Editors | Slider scales, note and drum edits, arrangement moves and audition sounds are computed by pure helpers and checked against the real engine. |
| Interface texts | Every text has an English translation and no unused one remains; server messages translate into German. |

## Real MCP run-through

1. Start Sonator, switch the MCP server on and connect a real client (Codex, Claude Code or Antigravity).
2. Ask for a coin sound. The agent should call `get_workflow`, start a run, create the asset, inspect it, record a review and finish. `inspect_asset` must arrive as image content plus analysis.
3. Ask for a change ("make the coin shorter and brighter"). The agent should edit with a scope, inspect with `compareTo` and name the measured change.
4. Ask for a 16-bar loop in a given key. The agent writes notation, inspects the chords per bar and fixes what differs from its plan.
5. Export into a game folder with `outputDir`, including `format: "ogg"` and `loop: "wrap"` for the song.
6. Listen to every result.

## Listening

The analysis cannot tell whether a sound is right for the game. Before a sound ships, listen for: an immediate start, the intended pitch movement, no clicks at the end, a level that fits its siblings; for music, whether the melody is memorable, the parts are balanced and the loop seam is inaudible.
