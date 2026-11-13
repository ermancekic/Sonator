# Editor

## Interface

- **Top bar:** menus, the MCP status (agents, requests, start and stop) and the settings.
- **Library** (left): project switcher, search, filter All · SFX · Music, and asset cards with a waveform of the current revision.
- **Editor** (middle) and **inspector** (right): properties of the selection, the history of revisions, asset details and the project's sound profile.
- **Settings:** language, panels, master volume and *play when an agent changes the open asset*.
- Browsers keep audio silent until the first click; the amber *Enable audio* chip appears until then.

## Sound effects

- The **generator rail** creates a coin, laser, explosion, power-up, hit, jump, blip, click or alarm with a random seed. **Mutate** nudges every control a little for a variation.
- The picture is the one an agent gets from `inspect_asset`: waveform over a spectrogram with the detected pitch. The numbers below it are the analysis; warnings and errors are listed with their codes.
- **Layers** play one patch each. Mute, lock, add, duplicate and delete them; the bar shows where a layer sounds within the effect.
- The inspector edits the selected layer: pitch, start, length, velocity, level, pan, sends, the whole patch and the master. Sliders preview while they move and save once when released; double-click resets a slider.
- `Space` plays, *Play on change* plays after every edit.

## Music

- **Arrangement:** tracks against bars. Double-click a free bar to place the selected pattern, drag clips to move them, `Delete` removes and `Ctrl+D` duplicates the selected clip. Click the ruler to set the start point; `Shift`+drag sets the loop region. The **M** button mutes a track, **S** solos it (solo is not saved).
- **Note editor** (bottom panel, `Ctrl+J`): pattern chips with new, duplicate, delete and length.
  - **Piano roll:** click to add a note and drag to lengthen it; drag a note to move it, its right edge to resize; right-click or `Alt`+click deletes. The *Select* tool or `Shift`+drag selects by frame. Arrow keys move the selection (`Shift` for octaves), `Ctrl+A`, `Ctrl+C`, `Ctrl+X`, `Ctrl+V`, `Ctrl+D` and `Delete` work on the selection. Rows outside the key are darker; the keys on the left play their note.
  - **Drum grid:** click or drag across cells to add or erase hits, `Shift`+click cycles normal, accent and ghost. The lane names play their sound.
- **Inspector:** track name, lock, voices, instrument (or kit and the sound of every drum lane), song settings (length, time signature, key, swing, loop) and the mixer with track levels, pan, sends, master effects, limiter and output meter.
- **Transport:** back to the start, play and stop (`Space`), loop playback, position and tempo. Edits, undo and an agent's changes are heard while the song plays.
- `Ctrl`+wheel or `+`, `-` and `0` zoom the part that was used last.

## Export

| Format | Files | Options |
|---|---|---|
| WAV | `name.wav`; a song's loop region is stored as loop points | sample rate, channels, 16 or 24 bit, loop shape |
| Ogg Vorbis | `name.ogg` | sample rate, channels, quality 0–10, loop shape |
| Stems (music) | `name.track.wav` per audible track | as WAV |
| MIDI (music) | `name.mid`: notes, tempo, time signature, key | – |
| Sonator document | `name.sonator.json` with its history | – |

Loop shapes for songs: *whole song* with its ring-out, *seamless loop* (the ring-out is folded into the start so the file repeats without a gap in any engine) and *loop region* (cut exactly).

## Sound profile

*File → Sound profile …* or *Edit …* in the inspector sets the project's sample rate, loudness targets, defaults for new songs, allowed waveforms, track limit, whether these rules are binding, and a direction that agents read before every task. *Save in project …* in any instrument editor keeps a patch in the project's bank; bank instruments are listed first everywhere and agents can use them by name.
