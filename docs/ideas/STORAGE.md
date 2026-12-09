# Storage: why a song takes about a gigabyte, and how to shrink it

Ideas only, written on 2026-12-08 against v0.4.1 (main at f76b621). Nothing in the app or the
engine was changed. Every number marked "measured" was measured on this Windows laptop with the
scripts described at the end; everything else is arithmetic from the contract or an estimate,
and says so.

## 1. Where the space goes today

A finished run is one folder in the library (`runs/<date>-<name>/`). The engine writes every
audio file in it as **44.1 kHz, stereo, 32-bit float WAV** (`engine/CONTRACT.md`, "Output
directory"), which is 352,800 bytes per second per file, about 21.2 MB per minute. There are
seven of them: the six parts and `mix.wav`, the decoded original that the app plays for "the
original", and that a rework or a second separation starts from.

For a 4-minute song (240 s), from the contract's format and checked against real run folders:

| What | Files | Size | Share |
| --- | --- | ---: | ---: |
| The six parts | `stems/*.wav` | 508.0 MB | 85.7 % |
| The original, decoded | `mix.wav` | 84.7 MB | 14.3 % |
| Analysis: chords, beats, sections, tabs, drums, lyrics | `playalong/*.json` | 0.01 to 0.4 MB | under 0.1 % |
| The run's description, and the track's card with its cover picture | `result.json`, `track.json` | 3 to 10 KB, and up to 160 KB | under 0.1 % |
| **One separated song** | | **about 593 MB** | |

What is *not* stored per song: waveforms (the peaks are computed from the samples each time a
track opens, `read_stem_pcm`), Whisper's output beyond `lyrics.json` (a few KB), the decoded
audio of a link (the fetched file is deleted once it is decoded), and anything in the webview's
cache. The silent parts are full-size files too: a part judged absent is still written, about
-103 to -118 dBFS of near-silence (RMS), because "show what was found anyway" in the
missing-part dialog can bring it back.

Measured on real run folders (BS-RoFormer SW, made by earlier sessions): a generated 3:00 band
is 444.5 MB (7 × 63.5 MB), and three Tiny AAM songs of 2:03, 2:28 and 2:48 are 303, 365 and
414 MB. That is 2.47 MB per second of song in every case, as the format says.

### How a song gets to a gigabyte

At 148 MB per minute, a 6:45 song is 1 GB on its own. Shorter songs get there through the Fix
menu:

- **"Try the bigger (or smaller) model"** separates the track again into a *new* run folder and
  keeps the first one. That is a second full copy, including a second `mix.wav` decoded from
  the first one's. A 4-minute song plus one try comes to 1.19 GB.
- **A rework** (less bleed, redo a part, split one) never overwrites anything: each changed part
  gets a new `stems/<name>.e<N>.wav` (84.7 MB each for 4 minutes), and the first separation's
  files stay for undo and reset. A bleed change moves sound between every part that has some
  energy in the same cells, so it often rewrites four or five parts at once: +340 to +420 MB.

Not counted above, because they are paid once per machine and not per song (measured on this
laptop): the installed engine 1.1 GB, the model cache 2.3 GB (BS-RoFormer SW is 699 MB of it,
the rest is development models here), the Whisper model 464 MB, FFmpeg 194 MB.

## 2. What was measured

The test material contains no copyrighted audio:

- **Three Tiny AAM songs** (Ostermann et al. 2023, CC BY 4.0: realistic multitrack songs played
  from instrument samples, mixed to 95 kbps MP3), already separated by BS-RoFormer SW for the
  chords benchmark (`~/.cache/music-encoder-eval/work/aam-bs_roformer_sw/0001, 0758, 1014`).
  They have drums, bass, guitar, piano and other, but no vocals.
- **The generated 3:00 band** from `scripts/e2e.py`, separated by BS-RoFormer SW (three parts
  present).
- **A real voice**: vocadito (CC BY 4.0, solo singing), clips joined into 3:15, to see how a
  vocal compresses.
- For a dense commercial song, this report borrows the Android build's measurement
  (`docs/mobile/ANDROID.md` on branch `android`): its six parts take 526 MB as float WAV and
  80 MB as 16-bit FLAC for a 4-minute song (15 %).

No separation was run for this report. Each file was encoded and decoded one at a time with the
engine's own `soundfile` (libsndfile 1.2.2) and the app's bundled FFmpeg 9.1 (single process,
under 1 GB of memory).

### Size, as a share of today's float WAV (all seven files of a run)

| Format | AAM 0001 | AAM 0758 | AAM 1014 | Generated | Voice alone | 4-min song, estimated |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 32-bit float WAV (today) | 100 % | 100 % | 100 % | 100 % | 100 % | 593 MB |
| 24-bit WAV | 75.0 % | 75.0 % | 75.0 % | 75.0 % | 75.0 % | 445 MB |
| 16-bit WAV | 50.0 % | 50.0 % | 50.0 % | 50.0 % | 50.0 % | 296 MB |
| WavPack, float, lossless | 54.7 % | 52.8 % | 56.4 % | 53.4 % | 12.6 % | about 320 MB |
| **FLAC 24-bit** | 17.9 % | 19.4 % | 18.3 % | 12.2 % | 9.2 % | about 110 to 170 MB |
| **FLAC 16-bit** | 6.8 % | 8.4 % | 7.7 % | 4.5 % | 7.9 % | about 45 MB (test songs) to 95 MB (dense song) |
| Opus 192 kbit/s | 7.1 % | 6.9 % | 6.6 % | 7.9 % | 6.0 % | about 40 MB |
| Opus 256 kbit/s | 9.4 % | 9.2 % | 8.9 % | 10.7 % | 8.4 % | about 54 MB |
| AAC 256 kbit/s (FFmpeg's encoder) | 6.6 % | 7.6 % | 6.8 % | 5.0 % | 9.1 % | about 40 to 55 MB |
| Ogg Vorbis, quality 6 | 2.5 % | 2.5 % | 2.4 % | 1.4 % | 4.2 % | about 15 to 30 MB |

How to read the last column: the lossy formats cost about the same for any song, because they
spend a set bit rate. Lossless FLAC depends on the music. The AAM songs come from 95 kbps MP3s,
which cut the highs, and they are fairly sparse, so they compress better than a loud, dense
commercial mix. The Android build's 15 % on a real song is the safer guide, so "about 95 MB"
is the planning number for 16-bit FLAC (80 MB of parts plus about 15 MB of mix), and the 24-bit
range is extrapolated from the AAM gap between 16 and 24 bits.

Silent parts nearly vanish in 16-bit FLAC (0.1 to 0.6 % of their WAV), while 24-bit FLAC still
spends about 6 % on their noise floor, and Opus spends its full bit rate on them.

### Sound: how far each format is from today's float file

SNR is the decoded file against the float original (higher is closer). The log-spectral
distance is the average gap between the two spectra in dB (0 is identical). Neither number is a
listening test. Opus, for example, is designed to sound right at 30 dB SNR. Use them to rank
the formats, not to judge them by ear.

| Format | SNR, median over the parts (worst) | Spectral distance, median (worst) | The parts still add up to the mix? |
| --- | --- | --- | --- |
| 24-bit WAV or FLAC | 120 to 132 dB (111) | 0.00 dB | yes, unchanged |
| 16-bit WAV or FLAC | 72 to 84 dB (63, on a quiet drum part) | 0.02 to 0.21 dB | yes, unchanged to 0.1 dB |
| AAC 256 | 44 to 49 dB (35) | 0.24 to 0.44 dB (0.46) | not measured |
| Opus 256 | 24 to 34 dB (24) | 0.9 to 3.3 dB (3.6) | 3 to 8 dB less closely |
| Opus 192 | 24 to 32 dB (23) | 1.1 to 3.9 dB (4.1) | 3 to 9 dB less closely |
| Vorbis q6 | 32 to 35 dB (20) | 2.9 to 3.7 dB (4.9) | 4 to 9 dB less closely |

"Add up to the mix" matters because the app's "original", the rework rule ("the parts add up to
what they added up to before") and "rebuild a part as the mix minus the others" all lean on it.
Even today's float parts do not add up exactly: their sum is 30.5 to 38.9 dB from the mix on the
test songs (the Android build measured 22.0 dB on a real song). That is the separator's own
loss, and no lossless format changes it. Lossy formats add six independent sets of coding noise
on top. Muting parts leaves the remaining parts' noise uncovered by the instruments that would
have masked it, which is exactly what practising does.

**Time-stretch.** I tried to measure whether coding damage grows through keep-pitch slowing:
30 s of the loudest part, slowed to 0.7x with a phase vocoder, compared with the same thing on
the float file. It gave no usable answer. Even 16-bit FLAC, which is 0.03 dB from the original
before stretching, ends up 2.9 to 5.9 dB away after, because a vocoder's phase tracking
follows the smallest differences into different but equally valid outputs. The lossy formats
end up 5.5 to 7.3 dB away, 0.5 to 4.4 dB worse than FLAC on the same song. Only ears can settle that one, on a
Mac, at 0.7x with parts muted.

### Speed

Measured in Python on this laptop, one thread, seconds per minute of a stereo part:

| | Write | Read back to float |
| --- | ---: | ---: |
| Float WAV (today) | not timed (24-bit WAV: 0.04 to 0.06) | 0.006 |
| 16-bit WAV | 0.04 to 0.09 | 0.015 |
| FLAC 16-bit | 0.18 to 0.23 | 0.04 to 0.05 |
| FLAC 24-bit | 0.29 to 0.31 | 0.06 to 0.07 |
| WavPack float | 0.31 to 0.33 | 0.08 to 0.09 |
| Opus (FFmpeg process) | 0.67 to 0.78 | 0.20 to 0.24 |
| AAC, Vorbis (FFmpeg process) | 0.63 to 0.81 | 0.11 |

For a 4-minute song, seven files are 28 file-minutes. Writing 16-bit FLAC therefore costs about
6 s on one thread, about 1.5 s on four (the engine writes after separating, so this adds to the
run). Decoding it costs about 1.3 s on one thread. The app reads the parts in parallel and
hands each to Web Audio as soon as it is read, so opening would take roughly 0.2 to 0.4 s more
than today's 1.7 s. That is an estimate. It was not measured in the app or in Rust (a Rust
benchmark with symphonia was prepared but not run; see the end).

Seeking, looping, muting and time-stretching do not depend on the file format at all. The app
decodes every part fully into memory when the track opens (`audioEngine.ts`: "every stem is
fully decoded into an AudioBuffer"), and everything after that works on those samples. The
format costs time once, at open, and nothing while practising. Memory while playing is also
unchanged.

## 3. The ideas, from easy to bold

Scores are for a 4-minute song (593 MB today). Work is S (a day or less), M (a few days) or
L (a week or more). Risk is what could go wrong for Arthur.

| # | Idea | Saves per song | Sound for practising | Speed | Work | Risk |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Offer to remove the first version after "Try the other model" | 593 MB per try | none | none | S | low |
| 2 | Share the original between versions of one song | 85 MB per extra version | none | none | S | low |
| 3 | Keep the first separation and only the latest change, not every step | 85 MB per changed part per rework | none | none | S to M | low |
| 4 | 24-bit integer WAV | 148 MB (25 %) | none (120 dB SNR) | open slightly faster | S | low |
| 5 | 16-bit integer WAV, with a per-song gain | 296 MB (50 %) | inaudible (63 dB or better) | open slightly faster | S | low |
| 6 | **16-bit FLAC with a per-song gain, as on Android** | about 500 MB (84 to 93 %) | inaudible, same as 5 | +0.2 to 0.4 s to open (est.), +1.5 to 6 s per run | M | low |
| 7 | 24-bit FLAC | about 420 to 480 MB | none | a little slower than 6 | M | low |
| 8 | Keep the fetched original (links) instead of `mix.wav` | 80 MB | none (it is the source) | the original decodes at open | M | low to medium |
| 9 | Rebuild one part as the mix minus the others | 1/7 of the files | that part gains everything the separator lost (24 to 32 dB SNR) | +a subtraction at open | M | medium |
| 10 | Store the mix as "mix minus the parts" | nothing | none | | | measured: no gain |
| 11 | Lower sample rate for the bass | about 2 MB with FLAC | loses the string noise above 11 kHz | | S | low, not worth it |
| 12 | Lossy parts (Opus or AAC 256) | about 540 MB (91 to 93 %) | parts no longer add up; coding noise uncovered when parts are muted; slowing untested | open +1 to 2 s (est.) | M to L | medium |
| 13 | Archive mode: keep the original and the analysis, separate again when opened | about 580 MB (98 to 99 %) | the same once separated again | about 2 min on the Mac to open an archived song | L | medium |
| 14 | A library size limit that archives the least-recently-opened songs | brings the library under a set size | as 13 | as 13 | M on top of 13 | medium |
| 15 | Deduplicate identical audio across the library | almost nothing beyond 1 and 2 | none | | M | low |

### Easy: stop keeping what nobody asked to keep

**1. Remove the first version after "Try the other model".** Today the try leaves two complete
runs of the same song. The app could ask once the new run opens ("Keep both" or "Keep this one"),
or add a "Delete the other version" item next to it in the Library. This saves the most per
action and is easy, but it only helps songs that went through the Fix menu.

**2. Share the original between versions.** `separate_again` passes the first run's `mix.wav` to
the engine, which decodes it into a second, identical `mix.wav`. The new run could hard-link the
first one's file instead (NTFS and APFS both support hard links; a hard link survives deleting
either run), or point `mix.path` at it. That saves 85 MB per extra version. A hard link is the safer of the
two: each run folder stays complete on its own, so deleting the first version cannot take the
second one's original with it.

**3. Keep fewer rework steps.** Each rework adds files for every changed part, and they pile up.
Keeping the first separation (for "Back to the parts as first separated") and the current parts
(for undo one step) covers what the Fix menu offers. Older edit files could go when a newer
rework replaces them. The engine already deletes edit files that nothing points to. This would
widen that rule to "nothing points to it, and it is not the previous step".

### Medium: a smaller file format

**4 and 5. Integer WAV.** The desktop player already reads 16- and 24-bit integer WAV
(`toolshed-pcm`'s `parse_wav`), so the app side is free. The engine changes `write_wav`'s subtype
and the contract's check (`contract.py` insists on `FLOAT`). The catch is that float parts can
go above full scale, and integer ones cannot. One gain per song fixes it: scale every part by
the same factor so the loudest sample fits, store the factor in `result.json`, and multiply it
back when reading. It must be one gain for the whole run, because per-part gains would break
"the parts add up to the mix". The Android build already does exactly this
(`separator.stem_gain`). 24-bit is 120 dB from float and 16-bit at least 63 dB on the quietest
real part tested, both far below anything audible while practising. On its own this is a
modest win (25 or 50 %), but it costs a day.

**6. 16-bit FLAC with a per-song gain.** This is idea 5 plus lossless compression on top. It
takes the parts from 508 MB to about 80 MB on a real song (Android, measured), and the whole run
from 593 MB to about 95 MB. Silent parts shrink to almost nothing by themselves, so no special
case is needed for them. The sound is exactly what 16-bit WAV gives, and the parts still add up
to the mix as well as they do today. What it takes:

- Engine: write FLAC with `soundfile` (already a dependency, which needs no FFmpeg change, and
  the Mac's FFmpeg is built with only the PCM and FLAC encoders anyway), in a few threads so the
  write stays near today's. Write `stem_gain` and `"format": "flac"` as the Android build does,
  and the same for `mix.flac` and the rework edit files. The readers (`load_wav` is
  `soundfile.read`) take FLAC as is. The few places that build `.wav` names (`pipeline.py`,
  `rework.py`'s edit-file globs, `contract.py`'s path pattern and format check) need widening.
- App: `read_stem_pcm` decodes FLAC as well as WAV. The Android branch already depends on
  symphonia 0.6 with FLAC for its player and has a FLAC writer (`flacenc`), so the code and the
  licences are already vetted. Apply `stem_gain` when reading. The desktop would then also play
  a run folder made on the phone, which today it lists (`tests/phone_result.rs`) but cannot play.
- Export: "Export the parts" copies the files bit for bit today. It would either export FLAC
  (every DAW and MuseScore read it, and the files are 6 times smaller) or decode to WAV on
  export. The brief asks for WAV, so decoding at export with a WAV/FLAC choice keeps that
  promise.
- Old runs: they stay float WAV and keep working, because the reader takes both. An optional
  "Compact the library" button could convert them in the background, one track at a time. For
  a library of existing songs that is the only way to win the space back.
- Contract: a new value of an existing field's format means a schema note, and probably a bump
  of `schema_version`, since an older app would fail to read `.flac` parts.

**7. 24-bit FLAC.** It keeps 120 dB of precision for about 1.5 to 2 times the size of 16-bit
FLAC. Nothing in practising can hear the difference. The case for it is the rework arithmetic,
which re-reads the parts and redistributes sound between them, but 16-bit's error stays about
60 dB under every part through that too, so 16-bit is the better trade.

**8. Keep the fetched original instead of `mix.wav`.** For a link, the engine downloads a
compressed stream (4.2 MB of Opus for a 4-minute song, measured by the Android build), decodes
it to an 85 MB float `mix.wav`, and deletes the download. Keeping the download and decoding it
when needed would be exact, since `mix.wav` *is* that decode. The cost is that the app's player
cannot decode Opus (symphonia has no Opus decoder), so either the engine decodes it on open, or
idea 6's `mix.flac` (about 11 to 20 MB) is the simpler way to the same place. For a dropped
file the app cannot rely on the user's file staying where it was, so a FLAC mix is the answer
there too. Once idea 6 is in, this saves only another 7 to 10 MB, so it is not worth it on
its own.

**9. Rebuild one part as the mix minus the others** ("other", the catch-all). Measured: the
rebuilt "other" is 24 to 32 dB from the real one, because it picks up everything the separator
dropped (the residual sits at -46 to -56 dBFS). On a real song, where the parts are only 22 dB
from the mix, it would be worse. In practice "other" would carry a faint ghost of the whole
song, which is what Arthur mutes it to avoid. The 1/7 saving is not worth that.

**10. Store the mix as the difference from the parts.** The idea is to make the mix nearly free:
mix = sum of the parts + a small residual. Measured, the residual compresses no better than the
mix itself (12.0 to 15.9 MB against 10.9 to 15.6 MB as 24-bit FLAC), because it is noise-like.
Dropped.

**11. A lower sample rate for some parts.** For the bass, halving the rate to 22.05 kHz saves
1.6 to 2.5 MB per 4-minute song with 16-bit FLAC (measured on four songs, scaled to 4 minutes), because FLAC already spends almost nothing on the empty top
octave. It is not worth a special case, and drums, vocals and guitar need the top octave anyway.

### Bold

**12. Lossy parts.** Opus or AAC at 256 kbit/s brings a run to about 40 to 55 MB for any song,
about half of 16-bit FLAC on a dense song. On the test songs it is no smaller than FLAC at all,
because those are sparse. The costs are real for this app in particular. The parts stop adding
up to the mix. Muting four of six parts exposes the coding noise that the other instruments
were masking. The engine's chords, tabs and drums would analyse coded audio (not measured).
Reworks would redistribute coding noise between parts. On the desktop, Opus needs libopus (a C
library) in the player, since symphonia has no Opus decoder, and the Mac's FFmpeg build has no
lossy encoders (libsndfile has Opus and Vorbis encoders, so the engine could still write them).
AAC at 256 kbit/s was the closest lossy format by every measure here (0.2 to 0.4 dB spectral
distance) and decodes in pure Rust, but FFmpeg's built-in AAC encoder is not the best one, and
Apple's is Mac-only. Not recommended as the main format. It could be an archive format (idea 13)
if anything.

**13. Archive mode.** Keep only the original (the fetched stream, or a FLAC of the mix:
roughly 4 to 15 MB), the analysis JSON files (under 0.5 MB), the chord fixes and the list of
reworks, and drop the parts. Opening an archived song separates it again with the same model
and replays the reworks. Chords, lyrics, tabs and fixes are stored by time, so they line up
again, and they need not be recomputed. That is 98 to 99 % saved, about 5 to 15 MB a song. The
price is time: BS-RoFormer SW took 119.6 s for one song on Arthur's Mac, start to finish
(PROJECT_LOG, v0.4.1); HT Demucs 6 is quicker, though not yet measured on the Mac. Separating
again on the same machine and model should give the same parts to well below hearing, but it is
not bit-exact on a GPU, and a model that has been removed from the picker since would need the
old one or a new separation. It works best as "Archive" in the Library's menu for songs Arthur
is done with, and as the mechanism behind idea 14.

**14. A library size limit.** "Keep the library under 10 GB" in Settings: when a new song goes
over, the least recently opened songs are archived (idea 13), never deleted, and stay in the
Library with a mark and a "Separate again" button. With idea 6 in place, 10 GB holds about 100
songs fully ready. Without it, about 17.

**15. Deduplicate.** The Library already finds an earlier run of the same file or link
(`library::find`) and offers to open it, so true duplicates are rare. The real duplication is
inside one song (ideas 1 to 3). Hashing audio across songs would find almost nothing.

Rejected outright: WavPack float (bit-exact, but only 45 % smaller and no Rust decoder),
float16 or other home-made formats (nothing else could read the parts), mono parts (FLAC and the
lossy codecs already code near-mono parts as mid plus a nearly empty side).

## 4. Recommendation

**First: 16-bit FLAC with a per-song gain (idea 6), for new runs, plus "Compact the library"
for old ones.** It takes a 4-minute song from about 593 MB to about 95 MB on a dense song
(45 MB on the test songs), with sound that nothing in practising can tell from today's. The
parts still add up to the mix exactly as well as now. It also makes the desktop and the phone
store songs the same way. The cost is a few days of work and about a third of a second more to
open a song (estimated), plus 1.5 to 6 s more per separation (est.), depending on how many threads
write. Everything after opening (seeking, looping, slowing with keep-pitch) is unaffected,
because the app works from decoded samples in memory. What it would take: the engine's writer
and contract checks (`decode.py`, `pipeline.py`, `rework.py`, `contract.py`, CONTRACT.md with a
schema note); symphonia's FLAC decoder in `toolshed-pcm` (reusing the Android branch's choice)
and `stem_gain` applied in `read_stem_pcm`; export decoding to WAV; tests for old WAV runs, new
FLAC runs and phone runs; then a listen on the Mac with parts muted at 0.7x before it ships.

**Second: tidy up the Fix menu's leftovers (ideas 1, 2 and 3).** These are small changes and
cost nothing in sound or speed. They matter most for exactly the songs Arthur works on, the
ones he fixed. "Keep both / keep this one" after a try saves a whole song's worth, a hard-linked
original saves 85 MB per version, and pruning old rework steps stops the slow pile-up. About a
day or two together, with or without idea 6.

**Third, later and only if the library still feels heavy: an Archive action, then a size limit
(ideas 13 and 14).** This is the only way to get a song down to about 10 MB, and it fits a
library of many songs played once. It is the most work (about a week) and trades space for a
two-minute wait to reopen an archived song on the Mac. It is worth deciding after living with
idea 6 for a while, because at about 95 MB a song, a 20 GB library already holds about 200 songs.

## 5. Method, and what was not verified

- Sizes, SNR, spectral distance, write and read times: a Python script run with the installed
  engine's interpreter (numpy, scipy, soundfile, librosa) and the app's FFmpeg, one file at a
  time. Integer and FLAC files were scaled by 1/peak when a part went above full scale, and
  unscaled after decoding, as a per-song gain would do. Opus decodes were one sample longer
  than the original (padding); the comparisons trimmed it. The scripts lived in a scratch
  folder and are not committed. They are easy to rebuild from this description.
- Not measured: decoding FLAC in Rust (symphonia) and the resulting open time in the app; any
  of this on a Mac; a dense commercial song's FLAC sizes (borrowed from the Android build's
  measurement on one song); how the engine's chords, tabs and drums behave on lossy parts; and
  listening of any kind. The time-stretch comparison was tried and gave no usable answer
  (section 2).
- The 4-minute numbers for each format are the measured shares applied to 593 MB, except where
  the table says they come from the Android measurement.

## 6. Prototype (2026-12-09, branch `proto-storage`, never merged)

Ideas 6, 1, 2 and 3 above, built, then measured on two songs (below). The branch starts from v0.4.1 (`main` at
f76b621) and stays a research branch: nothing of it is in the desktop app.

### What the prototype changes

**16-bit FLAC with one gain per song (idea 6).** The engine now writes every new run's parts,
its original and every rework edit as 16-bit FLAC (`mix.flac`, `stems/<part>.flac`,
`stems/<part>.e<N>.flac`), through the `soundfile` it already had (libsndfile 1.2.2, nothing
new to install). One gain for the whole run brings the loudest sample of any part or of the
original to 0.999 when something is louder than full scale; it is stored as
`separator.stem_gain` in `result.json`, next to `"format": "flac"`, exactly as the Android build
writes its runs. Everything that reads a part divides the gain back out, so it all works at
the track's level as before:

- the app's player (`read_stem_pcm`, now reading FLAC with Symphonia 0.6.1, the Android build's
  reader, FLAC only) and its waveforms;
- "Export the parts", which decodes a FLAC part and writes the same 32-bit float WAV as before;
- every analysis (chords, tabs, drums, lyrics, sections all read through `load_mono`);
- the Fix menu's reworks, which also write their changed parts in the run's own format and gain.

Old songs are untouched: a run without `separator.format` is float WAV, opens, plays, exports
and changes as before (a change to it writes float WAV again). `MUSIC_ENCODER_STEM_FORMAT=wav`
makes new runs float WAV, for measuring and as a way back.

**The Fix menu keeps one version (ideas 1, 2 and 3).**

- *Undo needs only one step.* After each change the engine keeps the first separation (for
  "Back to the first separation"), the parts before the last change (for "Undo the last
  change") and the parts now. The changes in between keep their line in "Changes made" but lose
  their files (`"undoable": false`). The visible difference: Undo goes back one change; to go
  further, "Back to the first separation". The app hides the Undo button when the last change
  can no longer be undone on its own. This is a behaviour change Arthur should agree to
  (`rework.UNDO_STEPS` is one number to change).
- *One original per song.* "Try the bigger/smaller model" separates again from the original
  the first version kept. That FLAC file is now hard-linked into the new version instead of
  being written a second time (`mix.gain` keeps its own gain; deleting either version leaves
  the other one whole).
- *One version after a try.* Once the new version is open, a line under the header says the
  first version is still in the Library, with its size, and offers "Remove it" or "Keep both".
  Nothing is deleted unless Arthur clicks.

### Reproduce

```sh
# one song at a time: separates it twice (float WAV, then FLAC) into <scratch>, measures, deletes
PYTHONPATH=engine/src <engine python> engine/scripts/storage_measure.py --song <audio file> \
  --model <model> --work <scratch> --analysis --rework --open-files --out results.json
cargo run -p toolshed-pcm --release --example open_time -- 48000 <1/stem_gain or 1> <files...>
# tabs against the song's own MIDI (a float WAV run of a Tiny AAM song and its two MIDI files)
PYTHONPATH=engine/src <engine python> engine/scripts/storage_tabs.py <float WAV run> <scratch> \
  <guitar .mid> <bass .mid> tabs.json
```

`storage_measure.py` refuses to start with less than 50 GB free on the disk. With `--song` it
separates one song twice, deletes the FLAC split as soon as it is sized, measures and runs the
Fix session on its own float WAV run in place (no copy of a folder of parts), and leaves
`<scratch>` for `open_time`; delete it right after. `open_time` is the app's `read_stem_pcm` minus Tauri: read the file, decode,
undo the gain, 600 waveform peaks, convert to the device's rate, three files at a time as
`usePlayer.ts` does.

### Measured (2026-12-09)

On this Windows laptop (RTX GPU for separating, the laptop's processor for everything else),
with the scripts above, on two songs that never leave the machine: Tiny AAM 0001 (CC BY 4.0, a
sparse multitrack song mixed from samples, BS-RoFormer SW) and RWC-P001 from the RWC Popular
Music database (a dense recorded pop song with vocals, research licence, HT Demucs 6). Each was
separated twice from the same file, once as today and once with the prototype.

| | AAM 0001 | RWC-P001 |
| --- | ---: | ---: |
| Length | 2:03 | 3:27 |
| One song today (float WAV, 7 files) | 303.1 MB | 511.7 MB |
| One song with the prototype (16-bit FLAC) | **20.6 MB (6.8 %)** | **117.2 MB (22.9 %)** |
| The same, scaled to 4 minutes | 40 MB | 136 MB |
| Run gain (`stem_gain`), samples clipped | 0.987, none | 1.0, none |
| Writing the 7 FLAC files (4 threads; 1 thread) | 1.5 s; 4.6 s | 3.0 s; 10.0 s |
| The engine's write step in a real split (WAV → FLAC) | 0.8 → 1.7 s | 1.2 → 3.2 s |
| Opening the song, `read_stem_pcm` at 44.1 kHz (WAV → FLAC) | 0.31 → 0.43 s | 0.50 → 1.17 s |
| The same, converted to a 48 kHz device | 0.68 → 0.79 s | 1.01 → 1.71 s |
| The parts' distance from float (SNR, playing parts) | 73.5 to 85.7 dB | 66.3 to 85.3 dB |
| The parts' sum against the original (float; FLAC) | 35.63; 35.63 dB | 23.52; 23.52 dB |
| Chords | identical (43 changes, same key) | identical (124 changes, same key) |
| Drum sheet (hits within 30 ms) | 208 of 208 | 1961 of 1962 |
| Bass tab (notes: WAV, FLAC, shared) | 140, 143, 134 | 581, 581, 581 |
| Guitar tab (notes: WAV, FLAC, shared) | 325, 258, 244 | 1201, 1198, 1163 |
| Four changes in the Fix menu, folder after the fourth: today | 1126 MB | 2266 MB |
| ... with one undo step kept, float WAV | 779 MB | 1389 MB |
| ... with one undo step kept, FLAC | **52 MB** | **294 MB** |
| Time for one Fix change (WAV → FLAC) | 4.0–6.0 → 4.9–6.7 s | 5.6–8.4 → 9.0–11.6 s |

What the numbers say:

- **Size.** The sparse song lands where section 2 said (about 40 MB per 4 minutes). The dense
  song is bigger than the planning number: about 136 MB per 4 minutes, not 95 MB, because a
  recorded, full mix gives FLAC less to remove. It is still a quarter of today.
- **The Fix menu.** Today four changes grow the folder to 3.7 to 4.4 times a fresh song. With
  pruning and FLAC it stays at 1.8 to 2.5 times a fresh FLAC song (the first separation, the
  parts before the last change and the parts now), whatever the number of changes.
- **Opening is slower than estimated.** Section 2 estimated +0.2 to 0.4 s; it is +0.1 s on the
  sparse song and +0.7 s on the dense one (FLAC decodes at roughly 1 to 2 s of CPU per minute of
  seven parts here). This is the laptop's processor, not the Mac's.
- **Splitting and changing cost a little more.** Writing FLAC adds 1 to 2 s to a split and
  about 1 to 3 s to a Fix change. The analysis steps read a little slower too (chords 5.0 → 7.9 s
  on the dense song), because every step decodes the parts again.
- **Silent parts become exactly silent.** AAM 0001 has no vocals or piano; the separator still
  leaves −112 and −106 dBFS of noise in those files, which 16-bit rounds to almost nothing
  (0.05 and 0.27 MB instead of 43 MB each). Nobody can hear that difference.
- **Analysis.** Chords and drums are unchanged and the bass tab nearly so. The guitar tab on the
  sparse song lost 67 notes, so it was checked against the song's own MIDI with
  `storage_tabs.py` (ukulele, 240 notes; bass, 54 notes):

| AAM 0001, guitar tab | notes | correct | precision | F-score |
| --- | ---: | ---: | ---: | ---: |
| Float WAV (as today) | 325 | 240 | 0.74 | 0.85 |
| Float WAV again (is it repeatable?) | 325 | 240 | 0.74 | 0.85 |
| Float WAV plus noise of half a 16-bit step | 313 | 240 | 0.77 | 0.87 |
| 16-bit FLAC (the prototype) | 258 | 240 | **0.93** | **0.96** |
| 16-bit FLAC with TPDF dither (28.4 MB instead of 20.6 MB) | 312 | 240 | 0.77 | 0.87 |

  Every real note is found in all five; the notes FLAC drops are faint false ones that the tab
  step picked out of the separator's near-silent noise. The bass tab finds the same 50 of 54
  notes every time (F-score 0.51 to 0.52). So plain rounding, as on Android, is kept: dither
  costs 38 % more space and brings the false notes back. On a denser song the tab barely
  changes (RWC-P001 above).

### Not measured, and what only the Mac can tell

- **Listening.** Nothing here was listened to. On the Mac, Arthur should open a FLAC song and
  check by ear, with parts muted and soloed, at 1x and at **0.7x keep-pitch** and with a loop:
  16-bit storage is 66 dB or more under every playing part on the prototype's songs, which should be
  inaudible, but the phase vocoder at 0.7x is exactly where a difference would show
  (section 2, "Time-stretch").
- **Opening on Apple Silicon.** The open time above is the Rust reader on this laptop's
  processor, not the app on the Mac, and not with WKWebView's copy into Web Audio (which does
  not depend on the format).
- **APFS hard links.** Sharing the original was tested on NTFS (Windows). APFS supports hard
  links the same way, but it was not tried.
- **The Library's sizes.** Each version of a song counts a shared original in its size, so
  "Remove it" frees about one original (6 to 27 MB as FLAC here) less than the Library says.
- **Separating on the Mac.** The extra time to write FLAC is measured here on the laptop's
  processor with 4 threads; the Mac's cores are faster, so it should be less.
- **An older app.** A FLAC song made by this prototype does not play in v0.4.1 (it reads WAV
  only), though it is listed. Shipping this needs `schema_version` 2 and a "Compact the
  library" step for old songs (idea 6, not built).
- **Clipping after a change.** A "more complete" bleed change can make one part louder than it
  was at separation; at the run's gain a sample above full scale is clipped and logged. Not
  seen in the tests; not measured on real songs.
