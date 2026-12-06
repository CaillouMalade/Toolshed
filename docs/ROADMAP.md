# Roadmap and Research Notes

Moved out of `README.md` so the front page stays focused on what Toolshed does today. For measurements of the current engine and app, see [docs/justification/README.md](justification/README.md).

## What comes next

Transcribe the notes and rhythm of each part and present them with shared tempo, time signature, and bar lines: standard scores, guitar and bass tablature, and drum notation, followed by guitar fingering optimisation below. Supported instruments and transcription quality will depend on the models selected.

Arthur and collaborators intend to develop their own separator in research notebooks. Recovering individual parts reliably, including two parts played on the same instrument, is the research goal and not an existing capability: separation is only as good as the pretrained models the engine downloads.

## Research

The [research folder](../research/README.md) starts with a [source-separation guide](../research/source-separation.md) covering timbre, harmonics, transients, repetition, learned sound representations, and tracking part identity over time. It includes primary papers, their limits, dataset pointers, and proposed notebook experiments. Research and app code stay separate.

## Guitar fingering (planned)

Take a selected melody, including one originally played by another instrument, and find playable string and fret positions in standard tuning. Some melodies may need octave shifts to fit the guitar's range.

Treat the possible positions as a graph. Compare a greedy baseline using weighted Manhattan movement costs with dynamic programming across the whole phrase, accounting for timing, stretches, and string changes. Visualise the alternative routes on the fretboard.

A first piece of this exists: the draft tab in Play along places each note by dynamic programming over the whole piece, with the hand modelled as a four-fret window ([engine.md section 16.2](justification/engine.md)). Melodies from other instruments, octave shifts, the greedy comparison, and the fretboard view remain to do.

After that, investigate whether learned fingering preferences improve on search alone. A CNN is one candidate to evaluate, with comfort assessed through movement costs and actual playing. Piano fingering, choosing fingers and potentially hands, is a later extension.
