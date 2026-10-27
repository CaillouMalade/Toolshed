# Music Encoder

Turn a song into separate instrument tracks, readable scores and guitar tabs designed to be comfortable to play.

**Currently in planning and ideation.** This repository describes the project; no working application, trained model or benchmark results are available yet.

## Goal

Build a local desktop app for Windows and macOS that separates a song into instrument stems, transcribes the notes and rhythm, and presents the parts with shared tempo, time signature and bar lines. Planned notation includes standard scores, guitar/bass tablature and drum notation. Supported instruments and transcription quality will depend on the models selected.

## First version

1. Import a song and automatically separate its individual musical parts, including distinct parts played on the same instrument.
2. Listen in a mixer with per-part volume/mute and overall playback speed.
3. Use temporary sessions to make a backing track immediately.

There is no arrangement/editing, audio export or session saving in this first scope. Scores, tabs and fingering optimisation follow later; guided separation retries are a possible V2 feature. The import method remains undecided.

Arthur and collaborators intend to develop their own separator in research notebooks. Recovering individual parts reliably is the research goal, not an existing capability. Existing methods provide reading material and comparison baselines.

## Research

The [research folder](research/README.md) starts with a [source-separation guide](research/source-separation.md): timbre, harmonics, transients, repetition, learned sound representations and tracking part identity over time. It includes primary papers, their limits, dataset pointers and proposed notebook experiments. Research and future app code will stay separate.

## Guitar fingering

Take a selected melody, including one originally played by another instrument, and find playable string/fret positions in standard tuning. Some melodies may need octave shifts to fit the guitar's range.

Treat the possible positions as a graph. Compare a greedy baseline using weighted Manhattan movement costs with dynamic programming across the whole phrase, accounting for timing, stretches and string changes. Visualise the alternative routes on the fretboard.

Then investigate whether learned fingering preferences improve on search alone. A CNN is one candidate to evaluate, with comfort assessed through movement costs and actual playing. Piano fingering, choosing fingers and potentially hands, is a later extension.

## How this is being built

Arthur directs the project and its musical requirements. AI agents assist with planning and documentation; any future agent-assisted implementation will be documented here.

The software licence and dependencies have not been selected. Model and dataset licences will be checked before use. Copyrighted audio, tabs, model weights and secrets must not be committed.

