# Music Encoder

Turn a song into separate instrument tracks, readable scores and guitar tabs designed to be comfortable to play.

**Currently in planning and ideation.** This repository describes the project; no working application, trained model or benchmark results are available yet.

## Goal

Build a local desktop app for Windows and macOS that separates a song into instrument stems, transcribes the notes and rhythm, and presents the parts with shared tempo, time signature and bar lines. Planned notation includes standard scores, guitar/bass tablature and drum notation. Supported instruments and transcription quality will depend on the models selected.

## First version

1. Import a song and separate it using existing open models.
2. Listen to the stems, select a melodic part and view a basic score.
3. Add guitar fingering optimisation before expanding the other instrument formats, editing and exports.

## Guitar fingering

Take a selected melody, including one originally played by another instrument, and find playable string/fret positions in standard tuning. Some melodies may need octave shifts to fit the guitar's range.

Treat the possible positions as a graph. Compare a greedy baseline using weighted Manhattan movement costs with dynamic programming across the whole phrase, accounting for timing, stretches and string changes. Visualise the alternative routes on the fretboard.

Then investigate whether learned fingering preferences improve on search alone. A CNN is one candidate to evaluate, with comfort assessed through movement costs and actual playing. Piano fingering, choosing fingers and potentially hands, is a later extension.

## How this is being built

Arthur directs the project and its musical requirements. AI agents assist with planning and documentation; any future agent-assisted implementation will be documented here.

The software licence and dependencies have not been selected. Model and dataset licences will be checked before use. Copyrighted audio, tabs, model weights and secrets must not be committed.
