# Testing

`npm run typecheck`, `npm test` and `npm run build` are the automated checks. Passing them proves that the engine, the analysis and the service behave as specified; it does not prove that anything sounds good. That needs a listener.

## Technical integrity

| Area | Expectation |
|---|---|
| Determinism | The same document renders to identical samples every time, and independently of how the caller slices its requests (the editor's preview equals the export). |
| Oscillators | A4 is 440 Hz at full scale; triangle, saw and square have their expected level and no DC offset; noise is seeded per sound. |
| Envelopes and modulation | Attack, decay, sustain and release follow their times; pitch envelope, arpeggio and vibrato move the pitch; velocity scales the level. |
| Filter and effects | Low- and high-pass cut what they should; reverb, delay, drive, bit and rate reduction act only where sent; the limiter holds -1 dBFS. |
| Drive, tone and clipper | The oversampled drive types (tube, hard, fold) leave 30 to 40 dB less aliasing than the plain curve; the tone filter cuts above its frequency; the master clipper raises the loudness while the limiter stays idle and the ceiling holds. |
| Body, unison and variation | Every material rings on its own partials and for its ring time, follows the note with key tracking and stays bounded on a steady tone; unison keeps the level and beats; varied notes differ by seed and stay inside their ranges; soft notes are darker with velocity tone. |
| Reverb | Classic and hall decay within their target time and at a comparable level; the hall is decorrelated between left and right; pre-delay holds the tail back. |
| Compatibility | Documents saved before a parameter existed gain it with the value that keeps their sound: a sound effect and a song in the old shape render to the same samples as the engine of that time, at both sample rates; mutations draw the same numbers for the older parameters. |
| Robustness | 200 random valid patches render without NaN, infinity or runaway levels. |
| Analysis | Level, pitch, brightness, noisiness, attack and decay are measured correctly; pitch readings stay within 0.2 cents from C2 to C8 and reach down to 30 Hz; the ITU-R BS.1770 reference tone reads -23 LUFS; silence, clipping and lead-in are reported. |
| Generators | Every category starts at once, stays within the level budget and matches the Sound Guide's ranges. |
| Instruments, kits and idioms | Every instrument and drum lane is valid and sounds; all kits share lanes, keys and choke; the techno kick holds a long clipped body on a 49 Hz fundamental; a hard-techno arrangement built from the idioms reaches its loudness target with the clipper and without the limiter working; the techno mix preset keeps the kick's level, and the rumble under it is pushed down by more than 10 dB after each kick. |
| Documents | Broken documents are rejected with a reason; profile rules warn, or reject when binding; operations are atomic. |
| Edit scope | Instrument, mix, structure and song-setting changes need their permission; locked layers and tracks stay unchanged; an edit to a reused pattern that leaks into other bars is rejected and names them. |
| Notation | Lines, chords, holds, triplets and drum lanes parse; wrong bars are reported with line, bar and count; formatting round-trips. Progressions in odd meters round-trip. Chords that do not split a bar evenly fall on whole beats, longer first (two in 3/4 on beats 1 and 3). |
| Music theory | Notes and chords are spelt in the key (Bb and Ab in C major, C# in D minor, Cb in Gb major), and the editor names notes the same way where it knows the key; Roman numerals follow the spelling (bVII), name inversions by their bass degree (I/3) and chromatic dominants by their goal (V7/V, viiø7/V); vii° in minor is the leading-tone chord; degree accidentals read like Roman numerals; MIDI key signatures follow the spelt tonic. |
| Songs | Notes play at their place, swing delays the second and fourth sixteenth of each beat (also when played timing moves them a little), loops repeat without a gap and restart notes held into the loop, following patterns stay close to the chord before (I–IV–V–I as C2 F2 G2 C2), a planned bass plays slash notes, pushed notes follow the next chord, seeking restarts held notes, solo and mute work, stems ignore mute. |
| Song analysis | Chords per bar (including ninth, thirteenth and altered chords and shell voicings), splits on the metre's pulses without a chord track (dotted ones in 6, 9 or 12 eighths or sixteenths, the pulses the critic weighs and the MIDI file clicks on), the estimated key and KEY_MISMATCH, the plan check of thirds, sevenths, fifths and slash basses, key fit, sustained clashes and short ones on a beat (the dotted pulse in compound metres), silent bars, loop seam and per-track levels match constructed songs; noise-only tracks stay out of the harmony and get a lane in the piano roll. |
| Files | WAV and MIDI bytes match golden files; MIDI carries GM programs, a second port past 15 tracks and the mode, and an import keeps the longest tempo, the main metre and pickups and snaps notes near the grid; WAV loop points round-trip; Ogg keeps the exact frame count. |
| Store | Revisions, idempotency and runs survive a restart; interrupted runs resume; deleting a project removes everything that belongs to it. |
| Service | REST and MCP share validation; optimistic concurrency and idempotent retries; host and origin checks; MCP can be stopped and started; sessions report their agent. |
| Level actions | Normalize, balance and mix presets commit one revision through Studio with their label and actor, make none when nothing changes on the head and report `REVISION_CONFLICT` on a stale revision; balance and presets refuse sound effects; the tools and the editor's routes keep their reply shapes. |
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
