# Editor

## Interface

- **Top bar:** menus, the MCP status (agents, requests, start and stop) and the settings.
- **Library** (left): project switcher, search, filter All · SFX · Music, and asset cards with a waveform of the current revision.
- **Editor** (middle) and **inspector** (right): properties of the selection, the history of revisions, listening notes, asset details and the project's sound profile.
- **Settings:** language, panels, master volume and *play when an agent changes the open asset*.
- Browsers keep audio silent until the first click; the amber *Enable audio* chip appears until then.

## Sound effects

- The **generator rail** creates a coin, laser, explosion, power-up, hit, jump, blip, click, alarm, footsteps, confirm, cancel, whoosh, creature, glitch, jingle, magic or impact sound with a random seed. **Mutate** nudges every control a little for a variation.
- The picture is the one an agent gets from `inspect_asset`: waveform over a spectrogram with the detected pitch. The numbers below it are the analysis; warnings and errors are listed with their codes.
- **Layers** play one patch each. Mute, lock, add, duplicate and delete them; the bar shows where a layer sounds within the effect.
- The inspector edits the selected layer: pitch, start, length, velocity, level, pan, sends, the whole patch and the master. Sliders preview while they move and save once when released; double-click resets a slider. Lists such as arpeggio steps, wavetables and macro steps are typed as numbers separated by commas; an oscillator with the wave *Sample* picks one of the project's samples. *Match level* brings the peak to the project target.
  - The patch is grouped in signal order: oscillators, unison, volume, pitch, LFO, filter, resonating body, effects, macros, variation and output. Unison and the body fold away while they are off.
  - The master has level, reverb (type *Classic* or *Hall*, size, damping, level, pre-delay), echo, the clipper and the limiter.
- `Space` plays, *Play on change* plays after every edit.

## Music

- **Arrangement:** tracks against bars. Double-click a free bar to place the selected pattern, drag clips to move them, `Delete` removes and `Ctrl+D` duplicates the selected clip (with its transposition, shown as `A+5`). Click the ruler to set the start point; `Shift`+drag sets the loop region. The **M** button mutes a track, **S** solos it (solo is not saved).
  - Above the ruler, the plan's sections appear as labelled bands with their energy; stingers and transitions have their own colour. Below it, the chord row shows the chord of every bar; double-click it to edit the chords.
- **Note editor** (bottom panel, `Ctrl+J`): pattern chips with new, duplicate, delete and length, and next to them how the pattern follows the chord track (*off*, *chord*, *scale*, *root*) and the chord it is written against.
  - **Piano roll:** click to add a note and drag to lengthen it; drag a note to move it, its right edge to resize; right-click or `Alt`+click deletes. The *Select* tool or `Shift`+drag selects by frame. Arrow keys move the selection (`Shift` for octaves), `Ctrl+A`, `Ctrl+C`, `Ctrl+X`, `Ctrl+V`, `Ctrl+D` and `Delete` work on the selection. Rows outside the key are darker; the keys on the left play their note.
  - **Drum grid:** click or drag across cells to add or erase hits, `Shift`+click cycles normal, accent and ghost. The lane names play their sound.
- **Inspector:** track name, lock, voices, instrument (or kit and the sound of every drum lane), song settings (length, time signature, key, swing, loop, chords as text such as `Am | F | C G`) and the mixer with track levels, pan, sends, master effects, clipper, limiter and output meter.
  - Per track: the intensity layer for adaptive exports, insert effects (EQ, compressor, ducking under another track) and automation lanes, each typed as `bar:value` points (`1:-18 5:0`) with a curve.
  - *Match loudness* brings the song to the project's LUFS target; *Balance mix* sets the track volumes by role and then matches the loudness. Both are one undoable step.
  - *Critique* lists the critic's findings and the planned chords that the notes do not play; a click selects the track and moves to the bar.
- **Transport:** back to the start, play and stop (`Space`), loop playback, position and tempo. Edits, undo and an agent's changes are heard while the song plays, sample-based instruments included.
- `Ctrl`+wheel or `+`, `-` and `0` zoom the part that was used last.

## Listening notes

The speech-bubble tab of the inspector collects what you hear and want changed. Write a note, optionally at a position (it fills in the playhead bar or the play time; the crosshair takes it again) and for a track or layer, or just give a thumbs up or down; `Ctrl+Enter` sends. Agents read open notes before and during their work, must deal with each before they may finish a run as completed, and answer with what they changed; their answer appears under the note. Notes can be resolved, reopened and deleted.

## Import

- *File → Import MIDI …* turns a MIDI file into a song: tracks with instruments from the General MIDI programs, drums on the kit lanes, notes cut into reusable patterns. The song keeps one tempo and time signature (those that last longest); a pickup moves onto the bar grid and notes within 3 ticks of the grid are snapped.
- *File → Import sample …* adds a WAV file (8-32 bit or float, up to 120 s) to the project with its root note, source and license. *File → Samples …* plays, renames and adjusts samples (root, gain, fades, trim, loop) and deletes them; settings never change the stored audio.

## Export

| Format | Files | Options |
|---|---|---|
| WAV | `name.wav`; a song's loop region is stored as loop points | sample rate, channels, 16 or 24 bit, loop shape, metadata |
| Ogg Vorbis | `name.ogg` with loop points as `LOOPSTART` and `LOOPLENGTH` | sample rate, channels, quality 0–10, loop shape, metadata |
| Stems (music) | `name.track.wav` per audible track | as WAV |
| Adaptive music | the loop, every section as its own loop, stingers and transitions, one layer per intensity, `name.adaptive.json` and `name.godot.gd` | Ogg or WAV, folder |
| MIDI (music) | `name.mid`: notes, a General MIDI program per track, tempo, time signature, key (modes as a text event) | – |
| Sonator document | `name.sonator.json` with its history | – |

Loop shapes for songs: *whole song* with its ring-out, *seamless loop* (the ring-out is folded into the start so the file repeats without a gap in any engine) and *loop region* (cut exactly). *Metadata* adds `name.meta.json` with tempo, beats, loop points in samples and seconds, sections and import hints for Godot, GameMaker and RPG Maker; for a loop export its bars and times count from the loop start. Adaptive exports and metadata are written to a folder (the export folder unless you name one); the window lists the files.

The Godot script sets BPM, beat counts and loops in the import settings of the Ogg files and builds an `AudioStreamInteractive` for the sections and an `AudioStreamSynchronized` for the layers: copy the folder into the project, let Godot import it, then run the script with *File → Run*.

## Sound profile

*File → Sound profile …* or *Edit …* in the inspector sets the project's sample rate, loudness targets, defaults for new songs, allowed waveforms, track limit, whether these rules are binding, and a direction that agents read before every task. *Save in project …* in any instrument editor keeps a patch in the project's bank; bank instruments are listed first everywhere and agents can use them by name.
