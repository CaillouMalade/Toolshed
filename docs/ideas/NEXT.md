# What Toolshed should do next

2026-12-09, branch `ideas-n1` (from v0.4.1, main at f76b621). Ideas only: nothing in the app or
the engine was changed, and nothing was built, run or measured for this note. Every number in it
is quoted from the project log, the README or another branch's notes, and says where it comes
from. Where I am estimating, I say so.

## How this list was made

I read the README, the roadmap, the V1 plan and the project log on this branch, the app's
practice and Play along code, and the notes of the work in progress on the other branches: chords
v3 (`chords-v3`, `proto-chords`), the fitted tab placement, the melody tab and Paste a tab
(`proto-tabs`), the tuner and its tunings (`proto-tuner`), the storage ideas and the FLAC
prototype (`storage-ideas`, `proto-storage`), and the Android parity and quality notes
(`android-parity`). None of that is repeated here. Where an idea below leans on one of them, it
says which.

Three things shaped the ranking.

The first is that Arthur uses Toolshed on a Mac, and this Windows laptop is only where it is
built. An idea whose whole benefit can only be seen on the Mac is a riskier bet than one that can
be proved here first, so each idea says what this machine can measure and what only the Mac can.

The second is where the app is thin today. Separation, chords, tabs and the tuner all have fresh
research behind them. The part of the app Arthur spends the most minutes in, practising a passage,
has had the least: the loop, the speed and the mix are forgotten the moment a track is closed.
The log's own list of things skipped in v0.4.0 ends with "Practice memory, a Continue card and a
speed trainer: not started."

The third is the quiet interface rule. Every proposal below is the simplest control I could find:
a word on a button, a value, or nothing at all. None adds a caption.

A note on licences: where a library is named, its licence is given from memory and has to be
confirmed against that project's own licence file, at the pinned version, before anything is
added. No idea here bundles a model. Any weights keep the existing rule: downloaded on first use
from a pinned revision and checked against a SHA-256.

## The ranked list

| # | Idea | Area | Work | Can it be proved on this laptop? |
| --- | --- | --- | --- | --- |
| 1 | Pick up where you left off: kept loops and a practice memory | Practice | S to M | Yes, almost entirely |
| 2 | A count-in, and loop points that land on the beat | Practice | S to M | Yes, except the feel |
| 3 | The big model faster on the Mac, and a one-command Mac benchmark | Speed on Apple Silicon | M | Only that it gives the same sound |
| 4 | Take the tab with you: MusicXML and MIDI, and a page to print | Export | M | Yes, except Guitar Pro on the Mac |
| 5 | A little faster each time | Practice | S | Yes, except the feel |
| 6 | Hear the song while it separates | Speed, streaming | M | Yes |
| 7 | Stand view, made for the Fold's inner screen | Android inner screen | M | The layout, not the phone in the hand |
| 8 | One file to carry a song between the Mac and the phone | Sharing, storage | M | Yes, both directions on the emulator |
| 9 | Storage in Settings: what takes the space, and a way to give it back | Storage | S to M | Yes |
| 10 | The phone's separator on the Mac's own chips (Core ML) | Speed on Apple Silicon | L | No |

Work is S (a day or less), M (a few days) or L (a week or more), as in the storage note.

---

### 1. Pick up where you left off: kept loops and a practice memory

**The problem.** Learning a solo takes many short sessions. Each one starts the same way today:
open the track, hunt for the bar, set A, set B, bring the speed down, take the guitar out of the
mix. That is six or more actions and, I would guess, half a minute of hunting before the first
note is played, and it is thrown away when the track is closed. Only the capo survives. The card
that could help, "Play a part on repeat", shows only the sections the app finds from lyrics with
a chorus that comes back, so an instrumental, or a song whose lyrics were never found, has no
card at all.

**The proposal.** Two small things that belong together.

A track reopens as it was left: each part's volume, mute and solo, the transpose, the speed, the A
and B points and the place in the song. It opens paused, with the loop set but not running, so
nothing plays by surprise.

A loop can be kept. Once A and B are set, one button in the player bar's loop group says "Keep".
A kept loop appears in "Play a part on repeat" next to the song's own sections, named by its
times ("1:12 to 1:24"), with the speed it was last played at beside it when that is not 1.00x. A
click plays from it, its loop button repeats it at that speed, and a small cross removes it. The
card now appears as soon as there is one kept loop, whether or not the song has sections. That
speed beside each loop is also the quietest form of progress I can think of: 0.60x this week,
0.85x the next, with no chart and no caption.

**Expected impact.** High, and on every session. It also carries the next ideas: a count-in, a
speed that climbs and a song that travels to the phone all need somewhere to keep a track's
practice settings.

**Work.** S to M. The state already exists in one place in the app; this saves it, reads it back
and adds one button and one kind of pill.

**Risks.** Reopening a song at 0.70x could surprise someone who only wanted to listen; the speed
is shown in the player bar, and Arthur should say whether it feels right. Today the speed is
carried from one track to the next as a listener's preference, so the rule needs stating: a track
with a memory takes its own speed, a new track behaves as today. The tuner branch renames the
Practice card to Utilities, so this idea stays out of that file to avoid a clash.

**Licences.** None. No model, no library, no download.

**Measured here.** The number of actions and the seconds from opening a track to practising a
passage at 0.70x with the guitar out, before and after, driven by a script on generated tracks.
That saved settings come back exactly, across a thousand generated states. That nothing is
written while a song plays. That a damaged or outdated file is ignored without an error.

**Only on the Mac.** Whether reopening at the old speed feels right. Whether the last settings
are still saved when the window is closed with Cmd+Q. Where the Keep button sits at Arthur's
window size.

The prototype plan for this idea is at the end.

---

### 2. A count-in, and loop points that land on the beat

**The problem.** Pressing play on a loop means the music starts under the fingers with no
warning, and the first pass is lost finding the pulse. A and B are set by ear at the playhead, so
they fall a little early or late, and the loop limps: the seam comes a fraction of a beat off,
every time round.

**The proposal.** One tick box, "Count-in", under the metronome. With it on, starting playback
gives one bar of clicks at the song's tempo before the music comes in. And A and B move to the
nearest beat when they are set within a fifth of a beat of one, so a loop set by ear comes out an
exact number of beats long. Nothing new on screen for that second part.

**Expected impact.** High for playing along, small on screen. It makes the existing loop and
metronome feel like practice tools.

**Work.** S to M. The click, its volume and the beat times exist already. The count-in needs the
start of playback delayed by one bar while the clicks sound.

**Risks.** The beats are good; the bars are less so. The chords v3 notes found that "the
engine's bar starts are right on 40 % of RWC songs". That is why this proposal snaps to beats and
never to bar lines, and why the count-in counts a bar's worth of beats without claiming where
bar one is. A count-in between every pass of a loop would be nicer still, but the loop is one
seamless buffer today, so a gap between passes is a larger change: first pass only, to begin
with. On a song with no beats found, the box does nothing and is hidden.

**Licences.** None.

**Measured here.** On generated songs with known beats: that every snapped loop is a whole number
of beats, within a millisecond; that the count-in's last click and the first beat of the music
are one beat apart, read from the audio output as the latency script already does; that the loop
seam's click rate does not get worse (it was 1 seam in 91 after v0.2's crossfade).

**Only on the Mac.** Whether the count-in lands in time by ear, with the Mac's own output delay,
and whether a snapped loop on a real song feels tight or cuts a pick-up note.

---

### 3. The big model faster on the Mac, and a one-command Mac benchmark

**The problem.** The better separator, BS-RoFormer SW, is 1.8 to 3.4 dB ahead of the Mac's
default on the standard test, and 4.9 dB ahead on guitar. Everything downstream (chords, tabs,
the backing track) gets better with it. On the Mac it took 119.6 seconds for one song, and that
is the only timing the project has ever taken on a Mac: the README calls it "a single
measurement, not a benchmark". So the Mac's default stays the weaker model, and nobody knows by
how much each stage could be faster there.

**The proposal.** Two steps, the first worth doing by itself.

First, a benchmark Arthur runs with one command on his Mac. It generates its own three-minute
band (the engine already has one for tests), separates it with each model on the Apple GPU and on
the processor, times every stage, and writes one small text file to send back. No real song is
involved and nothing leaves the Mac unless he sends the file.

Second, the Mac's faster path. In v0.4.0 the big model was made 1.96 times faster on NVIDIA
cards by grouping hundreds of tiny per-band steps into a handful of larger ones and by running in
half precision. The code says plainly that this path is for NVIDIA only: "The CPU and the Apple
GPU run fp32." The grouping has nothing to do with NVIDIA. Each tiny step costs a fixed overhead
on the Apple GPU too, probably more than on NVIDIA. So: the grouped network in full precision on
the Apple GPU first, which changes no numbers, then half precision as a second, separate switch.

**Expected impact.** Unknown until the benchmark runs, which is the point of running it first. If
the grouping gives on the Mac anything like what it gave here, the better model takes about a
minute a song and could become the Mac's default.

**Work.** M. Most of it is the careful switch and the benchmark script.

**Risks.** It cannot be timed on this laptop at all. The Apple GPU backend in PyTorch lacks some
operations the NVIDIA path uses (complex numbers, one fused normalisation step), so a fallback
written in plain operations may be needed and may eat part of the gain. Half precision on the
Apple GPU can be slower than full, or subtly wrong; it stays off unless the benchmark shows both
speed and the same sound.

**Licences.** PyTorch (BSD-3-Clause), already in the engine. No new model and no new download:
the same pinned BS-RoFormer SW file, with its existing caveat that it declares no licence and is
for personal use.

**Measured here.** That the grouped network in full precision gives the same parts as the
original on this laptop's processor (largest difference on a ten-second generated clip, expected
around one part in a million). Whether the grouping also helps the processor path, where the big
model takes 777 seconds a song. Both are heavy jobs and need the shared lock.

**Only on the Mac.** Every speed number, the memory used, whether the machine gets hot, and the
same-sound check on the Apple GPU itself.

---

### 4. Take the tab with you: MusicXML and MIDI, and a page to print

**The problem.** A tab made in Toolshed can only be read in Toolshed or copied as plain text.
Arthur cannot open it in Guitar Pro or MuseScore to correct it, hear it played back, print it for
a music stand, or send it to a bandmate. The app's own notes call these tabs drafts; a draft is
only useful if it can be finished somewhere.

**The proposal.** One "Export" button on the Tab card, beside the existing copy button, with two
formats. MusicXML carries the notes with their string and fret, the tempo, the time signature,
the chord names over the bars and the song's sections as rehearsal marks. Guitar Pro, MuseScore
and TuxGuitar all read it, so there is no need to write Guitar Pro's own file format. MIDI
carries the same notes for anything else, with the drums on the standard drum channel. Printing
uses the system's own print dialog on a plain page of the tab and chords, which on a Mac also
means "Save as PDF", with no PDF library.

The engine does the writing, in a new `export` command, because it already holds the beats and
the bar grid. Notes are placed on a sixteenth-note grid between the beats, as the drum sheet
already does.

**Expected impact.** Medium to high. It turns the draft into something Arthur can fix and keep,
and it is the cheapest route to real sheet music, which the roadmap asks for.

**Work.** M. The writers are small. Deciding note lengths, rests and ties so that the score
reads cleanly is where the days go.

**Risks.** A draft with wrong notes looks more authoritative as a printed score than as a
scrolling tab. Timing on a grid can turn a swung or rushed phrase into ugly rhythms; a coarser
grid (eighth notes) as the default may read better. The bar lines depend on the engine's bar
starts, which are weak (see idea 2), so a score may be shifted by a beat; the export should
write from the first beat and let the notation program re-bar. Exported files of real songs are
the user's own business and are never committed.

**Licences.** The writers are Toolshed's own code, so nothing is added to the app. MusicXML is
an open format published by the W3C Music Notation Community Group under its royalty-free
agreement; MIDI files are an open standard. For checking only, in the evaluation tools and never
shipped: music21 (BSD-3-Clause) and mido (MIT) to read back what was written. Deliberately not
used: alphaTab (MPL-2.0) and PyGuitarPro (LGPL-3.0), since MusicXML makes a Guitar Pro writer
unnecessary.

**Measured here.** Round trips on generated riffs and GuitarSet's open recordings: every note
written comes back with the same pitch, string, fret and bar. How far note starts move when put
on the grid (median and worst, in milliseconds). That MuseScore, used only as a checking tool on
this laptop, opens each file without a warning.

**Only on the Mac.** That Guitar Pro and MuseScore there open the files and show a readable tab,
that the print dialog works in the Mac's web view and makes a usable PDF, and whether the page
is something Arthur would put on a stand.

---

### 5. A little faster each time

**The problem.** The usual way to learn a hard passage is to play it slowly and nudge the speed
up as it gets clean. Today that means reaching for the speed control after every few passes,
with a guitar in both hands.

**The proposal.** One tick box beside the loop, shown only while a loop is on: "Faster each
time". Every fourth pass the speed goes up by 0.05x, and it stops at 1.00x. The numbers are fixed
to begin with; there is no second control. With idea 1 in place, the speed a kept loop reached is
remembered, so the next session starts where the last one ended.

**Expected impact.** Medium. It is a small feature that suits exactly how a guitarist practises.

**Work.** S, once idea 1 exists. The player already knows when a loop comes round, because the
metronome follows it.

**Risks.** A speed change at the seam can be heard as a small jump; the existing speed steps
already change mid-play in 10 milliseconds, so I expect it to be fine, but it has to be listened
to. "Four passes" may be wrong for long sections. If so, a rule by time (about every half
minute) is the first thing to try, still with no extra control.

**Licences.** None.

**Measured here.** That the speed steps happen on the pass they should and stop at 1.00x; that
the metronome stays on the beat through each step; that no audio underruns appear across twenty
steps (the playout check already counts them).

**Only on the Mac.** How the step sounds at the seam, and whether four passes and 0.05x are the
right pace by hand.

---

### 6. Hear the song while it separates

**The problem.** After choosing a song, the screen shows a progress bar and nothing can be done
until every part is written. The v0.3 audit measured 48.9 seconds to the first sound on this
laptop, and on the Mac the big model takes about two minutes. The song itself is decoded and
ready about four seconds in.

**The proposal.** As soon as the decoded original exists, the player bar appears on the
separating screen and plays it, with speed, loop and transpose working. When the parts arrive,
the mixer opens around the playing song without a stop. The engine writes the original at the
start of the run instead of the end and says so with one new progress event. This is an addition
to the contract, and older apps ignore it.

**Expected impact.** Medium. It does not make separation faster, but the wait stops being dead
time: Arthur can listen, find the passage and set his loop while the parts are made.

**Work.** M. The app's phases assume that no track is open while one is separating, and that
assumption is what has to be loosened carefully.

**Risks.** Playing audio in the web view while the engine uses most of the machine could stutter,
especially on a Mac with 8 GB. The swap from the original to the parts must keep the position
and the loop. A run that fails has to stop the playback cleanly. Arthur rejected one idea for
the waiting screen already (the facts and tips), so this should be only the player bar he already
knows.

**Licences.** None.

**Measured here.** Time from choosing a song to the first sound, before and after, with the real
engine on a generated song. Audio underruns during separation. Whether separation itself gets
slower while the song plays.

**Only on the Mac.** The same three numbers there, where the processor and the GPU share one
memory.

---

### 7. Stand view, made for the Fold's inner screen

**The problem.** The Android notes mark the inner screen as done: it shows "the desktop window's
two columns" from 700 points of width. The Fold 7's inner screen, as the emulator is set for it
(1968 by 2184 pixels at density 420), comes to about 750 by 832 points. With the side column at
330 to 380, the mixer is left with roughly 370 to 420, about the width of the folded phone. So
the big screen shows more things at once, but none of them larger. And an unfolded phone is not
used like a desktop: it stands on a table or a music stand, an arm's length away, while both
hands are on the guitar.

**The proposal.** A stand view. One button on the Chords and Tab cards makes that card fill the
screen, with the current chord, the next one and the tab drawn about twice as large, and the
player bar kept along the bottom with larger buttons. The same button brings the normal layout
back. When the Fold is half open and standing like a small laptop, the chords or tab take the
upright half and the player bar and kept loops take the half lying flat, with nothing drawn
across the hinge. The same view on the Mac fills the window, for sitting back from the laptop.

**Expected impact.** Medium on the phone, where it gives the unfolded screen a reason to exist,
and a useful extra on the Mac.

**Work.** M. The layout is shared web code. Knowing that the phone is half open needs a small
piece of Android code.

**Risks.** Arthur's rule for the phone is "If something can be like the desktop app, it should be
like the desktop app", so the stand view should exist on both or not at all; that is why it is
proposed for the Mac window too. The half-open posture can only be simulated on the emulator.
Larger type means fewer chords visible ahead, which may make playing along harder: the amount of
look-ahead has to be tried.

**Licences.** The Android side would use Jetpack WindowManager (Apache-2.0) to learn the hinge's
position, which fits the Android build's GPL-3.0. The desktop side needs nothing.

**Measured here.** In the browser preview at 750 by 832 points: the height of the chord names
and tab digits before and after, how many seconds of music are visible ahead, that every button
is at least 48 points, and that nothing crosses the hinge line. On the emulator resized to the
inner screen, the same checks; that is a heavy job and waits for the shared lock.

**Only on the real phone and the Mac.** Reading it at arm's length with a guitar on the knee,
glare on the inner screen, the real half-open posture, and whether the Mac window version is
readable from a chair.

---

### 8. One file to carry a song between the Mac and the phone

**The problem.** A song separated on the Mac with the better model cannot be practised on the
phone unless the phone separates it again, more slowly, with its one smaller model. A song made
on the phone is listed by the desktop but cannot be played there. The chords fixed by hand, the
pasted chord sheet and, after idea 1, the kept loops all stay on the machine where they were
made.

**The proposal.** "Save as one file" in the Library, and opening such a file on either side. The
file is the song's own folder (parts, original, chords, tabs, lyrics, fixes, practice memory)
packed into one. It moves however Arthur likes: AirDrop to another Mac, a cable, Quick Share, a
shared drive. Toolshed opens no connection of its own and there is no server and no account.

**Expected impact.** Medium, rising once Arthur uses the phone for practice away from the desk.

**Work.** M, and it waits for the storage prototype. With today's float WAV parts a four-minute
song is about 593 MB; with the FLAC parts measured in the storage note it is about 95 MB, which
is a file one can actually send.

**Risks.** The file holds the music itself, so it is for moving Arthur's own songs between his
own devices, and the README's line about personal use applies. A file made by a newer version
has to be refused politely by an older one. A song changed on both devices cannot be merged; the
newer copy would replace the older, after asking.

**Licences.** A zip writer and reader in Rust, the `zip` crate (MIT). One thing for Arthur to
decide, raised by the storage prototype and not new here: it reads FLAC with Symphonia, which is
MPL-2.0, not MIT. The `claxon` FLAC reader (Apache-2.0) is the alternative if he wants the
desktop app to stay strictly permissive.

**Measured here.** File size and the time to pack and open for a four-minute generated song; that
a song packed on the desktop opens on the emulator with the same parts, chords, fixes and loops,
and the reverse; that a damaged file is refused without touching the library.

**Only on the Mac and the phone.** Moving a real file by AirDrop or cable, and whether the
phone's share sheet offers Toolshed for it.

---

### 9. Storage in Settings: what takes the space, and a way to give it back

**The problem.** The storage note covers what one song costs. It leaves out what the machine pays
once: the engine (about 1.4 GB installed on Windows and about 350 MB of downloads on a Mac, by
the README), the big
separation model (699 MB), the speech model for lyrics (486 MB) and the chord model (27.5 MB).
Today none of it is visible in the app, and the only way to get any of it back is to find the
folders by hand or uninstall.

**The proposal.** A Storage group in Settings with four lines and their sizes: the library, the
engine, and each downloaded model with a Remove button. A removed model comes back by itself the
next time it is needed, with the usual question first. When the storage prototype lands, its
"Compact the library" action belongs here too.

**Expected impact.** Low to medium. It matters on a Mac with a small disk, and it makes the cost
of trying the bigger model or the lyrics transcription something Arthur can undo.

**Work.** S to M. The app already knows where each of these lives.

**Risks.** Removing a model while a job uses it; the button has to wait for the job. Sizes take
a moment to add up for a large library, so they are counted in the background. The speech model
sits in a cache folder that other programs may share, so Toolshed should only remove the one
model it downloaded.

**Licences.** None.

**Measured here.** That each size matches the folder's real size; that Remove frees that much and
the model downloads again, checked against its SHA-256, when next used; the time to add up a
library of fifty generated songs.

**Only on the Mac.** The same on the Mac's folders, where the models live in different places.

---

### 10. The phone's separator on the Mac's own chips

**The problem.** PyTorch's Apple GPU backend is a general tool and leaves speed unused. Apple's
own route, Core ML, can use the GPU and the Neural Engine with far less overhead, and could make
separation on the Mac several times faster.

**The proposal.** A research spike, not a feature. The Android work already exported the smaller
model, HT Demucs 6, to the ONNX format with the awkward signal-processing steps kept outside the
network, and it matches the laptop to 77.8 dB. ONNX Runtime can hand such a file to Core ML on a
Mac. The spike is one script for Arthur's Mac that runs that same export through ONNX Runtime
with and without Core ML and reports the time and the difference in sound. Only if it wins
clearly does it become engine work. The big model is a harder case (attention layers over long
sequences) and would come second.

**Expected impact.** Possibly large, honestly unknown. It is ranked last because nothing about it
can be tried here.

**Work.** L, with a short first step of a day or two that decides whether to go on.

**Risks.** Core ML often accepts only part of a network and runs the rest slowly on the
processor, which can make things slower, not faster. The Neural Engine prefers fixed shapes and
half precision. It would be a second separation path to keep in step with the first. Idea 3's
benchmark should run first, because it says how much time there is to win.

**Licences.** ONNX Runtime (MIT), already used on Android. If a direct conversion is tried
instead: coremltools (BSD-3-Clause) or Apple's MLX (MIT). The model file is made on the Mac from
the HT Demucs 6 weights Toolshed already downloads and checks; nothing new is bundled, and those
weights keep their non-commercial caveat.

**Measured here.** Nothing about speed. Only that the script runs on the processor and gives the
same parts as PyTorch.

**Only on the Mac.** Everything that matters.

---

## Why idea 1 comes first

It is the only idea that makes every practice session better from its first second, for every
song already in the library, and it can be proved on this laptop before Arthur spends any time on
it. It needs no model, no download and no licence decision. It is small. And ideas 2, 5 and 8
are each simpler once a track has a place to keep its practice settings.

The Mac speed work (idea 3) may matter more in the end, but its first step is a measurement only
Arthur can take, and an Opus thread on this laptop could not tell whether its own prototype
worked. That is a poor fit for a prototype thread and a good fit for a short session with the
Mac.

## Prototype plan for idea 1 (for the Opus thread)

**Branch.** A new local branch from `ideas-n1`, named `proto-practice`. Nothing is merged into
the desktop app's branches, nothing is pushed, and no other branch or worktree is touched.

**The flag, off by default.** The feature is on only when the build was made with
`VITE_PRACTICE_MEMORY=1`, or when the web view's storage holds `musicEncoder.practiceMemory` set
to `on`. One function, `readPracticeMemory()` in `app/src/prefs.ts`, answers the question, and
every new behaviour goes through it. With the flag off the app must be v0.4.1 exactly: no Keep
button, no card for a song without sections, nothing read and nothing written.

**What is remembered.** One small file per track, `practice.json`, in the same style as
`chord-edits.json` (written by the app, never by the engine):

```json
{
  "schema_version": 1,
  "kind": "practice",
  "speed": 0.7,
  "keep_pitch": true,
  "transpose": -2,
  "channels": [{ "name": "guitar", "volume_db": 0, "muted": true, "solo": false }],
  "loop": { "a": 72.4, "b": 84.1 },
  "position_s": 72.4,
  "loops": [{ "start": 72.4, "end": 84.1, "speed": 0.7 }]
}
```

The rules, so that the thread does not have to guess:

- A track opens paused, at `position_s`, with A and B set and the loop off.
- Parts are matched by name. A part the track no longer has is dropped; a part the file does not
  know comes in at 0 dB, as after a Fix.
- A track with a file takes its own speed. A track without one keeps today's behaviour (the
  speed carried over from the last track).
- Every value is clamped by the functions the app already uses (`clampSpeed`, `clampDb`,
  `clampSemitones`, `setLoopPoint`). A file that is not valid is ignored and never deleted.
- Saving happens half a second after the last change, and when the track is left (another track
  opened, back to the start screen, the window closing). The position is saved on pause and on
  leaving, never while the song plays.
- At most twelve kept loops, in order of their start. Keeping a loop within a tenth of a second
  of an existing one replaces it.
- While a kept loop is the one running, a speed change is written to that loop. Its loop button
  sets the speed back to what it remembers.
- The metronome, its volume and the capo stay where they are today.

**Files to touch.**

Step 1, web code only (no Rust build):

- `app/src/practiceMemory.ts`, new. Pure functions: the file's type, `toPractice` (mixer state
  and position to file), `applyPractice` (file to mixer state, for a given result), `validPractice`,
  `keepLoop`, `removeKeptLoop`, `loopLabel`.
- `app/src/practiceStore.ts`, new. `loadPractice(runDir)` and `savePractice(runDir, file)`. In
  step 1 it uses the web view's storage, keyed by the run folder's name as `playalong/capo.ts`
  does. Keeping the storage behind these two functions is what lets step 2 swap it.
- `app/src/prefs.ts`: `readPracticeMemory()`.
- `app/src/state.ts`: `keptLoops` in the mixer state (empty for a new track), and three actions:
  `practice_restored`, `keep_loop`, `remove_kept_loop`. `set_speed` and `step_speed` update the
  running kept loop's speed.
- `app/src/App.tsx`: load when a track becomes ready, save on changes and on leaving, pass the
  kept loops to the repeat card, and the `K` key through `app/src/mixer/shortcuts.ts` (K is free
  today; add it to `ShortcutsHelp.tsx` only when the flag is on).
- `app/src/usePlayer.ts`: seek to the restored position once the parts are loaded, without
  playing.
- `app/src/components/PlayerBar.tsx`: the Keep button in the loop group, shown only when A and B
  are set and that loop is not already kept.
- `app/src/components/RepeatCard.tsx`: shown when there are sections or kept loops; the kept
  loops as pills after the sections, each with its times, its speed when not 1.00x, its loop
  button and a remove button whose name for screen readers is "Remove this loop".
- `app/src/components/PlayAlong.tsx`: only if `SectionsBar` needs a small change to be reused for
  the kept loops. Leave `PracticeCard.tsx` alone; the tuner branch renames it.
- `app/src/styles.css` or the card's own styles, with the existing tokens of the Pastel
  Hand-Drawn design. No new colours and no caption elements.

Step 2, only when the shared heavy-job lock is free and free commit memory is above the limit in
force (a `cargo` build is a heavy job; use `-j 2` under the current rules):

- `app/src-tauri/src/playalong.rs`: `practice_load` and `practice_save`, validated and written
  the way `save_chord_edits` is (temporary file, then rename), into the run folder.
- `app/src-tauri/src/lib.rs`: register the two commands.
- `app/src/practiceStore.ts`: use the commands in the desktop app, the web view's storage in the
  browser preview.

If the lock never frees up, stop after step 1 and say so. Step 1 alone is enough to judge the
idea.

**Measurements.** All on generated tracks from the mock engine, none on real songs. Report each
with the flag off and on.

1. Getting back to work. A script in the browser preview opens a track, then counts the actions
   and the seconds until a 12-second passage is looping at 0.70x with the guitar muted. Flag off
   is today's path by hand (seek, Set A, Set B, speed, mute). Flag on is the same after the
   passage was kept in an earlier visit. I expect six or more actions against one; report what
   it is. The browser preview needs Vite and a browser: check free commit memory first and treat
   it as a heavy job if it would pass 1 GB.
2. Exact round trip. A thousand generated mixer states (seeded) go to a file and back; the
   count that come back different must be zero.
3. No work while playing. With fake timers: the number of saves during 60 seconds of playback
   without a click (expected 0), during one drag of a volume slider (expected 1), and on leaving
   the track (expected 1).
4. Size. Bytes of the file with twelve kept loops and six parts. Expected under 2 KB.
5. Bad files. A table of cases (empty, cut off mid-way, a newer `schema_version`, a part that no
   longer exists, a loop past the end of the song, a speed of 9) with what the app did for each.
   None may throw, and none may delete the file.
6. Flag off is v0.4.1. The existing tests pass untouched, and the player bar and the repeat card
   render the same markup as before.

**Tests.**

- `app/src/practiceMemory.test.ts`: the round trip, the clamping, parts matched by name, keep,
  replace and remove, the twelve-loop limit, labels ("1:12 to 1:24").
- `app/src/state.test.ts`: the three new actions; a speed change reaching the running kept loop;
  a new track starting with no kept loops.
- `app/src/components/playerBar.test.tsx`: Keep absent with the flag off; absent with only A
  set; present with A and B; absent once that loop is kept.
- `app/src/components/repeatCard.test.tsx`, new: the card shown for a song with no sections and
  one kept loop; the speed shown only when not 1.00x; remove; no element with the caption
  classes (`hint`, `soft`) added.
- `app/src/usePlayer.test.ts`: the restored position is applied and nothing plays.
- `app/src/practiceStore.test.ts`, new: the key per track, storage that throws, the flag off
  reading and writing nothing.
- Step 2 only: Rust tests beside `chord_edits_are_checked_saved_and_read_back`, for a good file,
  each kind of bad file, and a path outside the library being refused.

Run the new and changed test files by name with two workers. The full suites are heavy jobs and
wait for the lock; say in the notes which were run.

**What to hand back.** `docs/ideas/PRACTICE_PROTOTYPE.md`, in the style of the tabs and tuner
notes: what was built, the six measurements, what was not verified, and a short list for Arthur
on the Mac. That list should ask three things: does reopening at the old speed feel right, is
"Keep" in the right place and the right word, and are the last settings still there after
closing the window with Cmd+Q.

**Rules that carry over.** No push, tag or release. No audio, weights, real song titles or home
paths in git. Commits with the project's noreply address and the OpenBot trailer. The machine
rules as given to the thread, including the shared lock for anything heavy.
