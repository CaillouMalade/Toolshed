# Project log

## 2026-10-27

- Arthur named the project Music Encoder and approved a private repository with an initial upload of planning files.
- Repository: [Music-Encoder](https://github.com/CaillouMalade/Music-Encoder), using the `main` branch. The former Arthur-Brht URL resolves to this canonical owner as verified on 2026-10-27.
- The project remains in planning and ideation. No application implementation has started.
- The initial plan included song import, stem separation/playback and a basic score for one melodic part, followed by guitar fingering optimisation. The later interview superseded that first-version scope; see below.
- The README describes the musical goal, graph-search and ML ideas, and AI assistance. The ignore list excludes secrets, audio, model weights, imported tabs and build output.
- The software licence, dependencies, models and training data remain undecided.
- No application, tests or benchmark results exist yet. There are no build, test or run commands at this stage.

Repository verification commands:

```sh
git status --short
git log --oneline -2
git diff --check
```

### Interview decisions and source-separation reading guide

- Current V1 is a temporary mixer: import a song, automatically separate individual musical parts, adjust volume/mute per part and change global playback speed. Separate lead and rhythm guitar parts are a target, not a demonstrated capability.
- No arrangement/editing, audio exports or saved sessions in V1. Scores, tabs and fingering optimisation are later stages; guided retries may be V2. The import method is still open.
- Arthur and collaborators want to develop their own separator. Model design and notebook implementation remain theirs; this change adds documentation only.
- Added `research/README.md` and `research/source-separation.md` with signal concepts, five core papers, introductory tutorials, side readings, data/licence pointers and proposed experiments. Primary sources were checked on 2026-10-27.
- The guide distinguishes instrument-category separation from individual-performance separation. In particular, MuS3D's September 2026 preprint merges equal fine-label tracks and evaluates 10-second segments; it does not establish whole-song, same-instrument part separation.
- Updated the README to match these decisions and link the research. No application code, notebooks, datasets, model weights or paper PDFs were added. No training, application run or benchmark was performed; there are still no build, run or test commands.
- Documentation checks passed for UTF-8 decoding, trailing whitespace, balanced code fences and relative links; `git diff --check` passed for the tracked changes. External references were read through primary paper, author, institutional and dataset-provider pages.

## 2026-10-28

- Expanded `research/source-separation.md` at Arthur's request with Demucs implementation/pretrained-model references and librosa inverse-STFT documentation discussed in the learning session.
- Explained numerical spectrograms versus images, phase and mask-based reconstruction, and training versus inference on new songs. Kept Demucs as a reference/baseline, with category-versus-instance and repository maintenance limits explicit; no architecture was selected.
- Documentation-only change. No application, training or benchmark was run. Validation: `git diff --check`, UTF-8 decoding, balanced code fences, trailing whitespace and local Markdown links.
- Arthur clarified that Demucs references should use `https://github.com/adefossez/demucs`; updated the repository, implementation and pretrained-model documentation links, and verified the three destination pages.
