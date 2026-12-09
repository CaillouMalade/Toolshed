# Android quality loops

Each loop reviews the Android app on the emulator (the Galaxy Z Fold 7's outer screen, and its
inner screen by resizing the emulator), ranks what it finds by how much it costs someone using the
app, fixes the biggest, and checks the fixes on the emulator. Test audio is generated or already on
this laptop, never in the repository. Separation stays HT Demucs only.

## Loop 1 (2026-12-09)

Reviewed: a file that is not audio, an empty file, an 8:17 song (the 4-minute test song played
twice) with its speed and the app's memory and storage over the run, no network, a phone short of
storage, unfolding and folding during a separation and during playback, and the inner screen's
layout.

### Found, by impact

1. **Memory grows with the song's length.** On the 8:17 song the app peaked at 2.77 GB (the
   emulator has 4 GB). Separating peaks at about 2.5 GB in every 7.8 s window, whatever the length
   (the network's own working memory). Saving the parts held six whole copies of the song in memory
   (the part being written as raw bytes, as 16-bit samples, as left and right, the sum of the parts
   and the mix) and kept the mix through the description; the description (the desktop's analysis
   in the app's Python) added 1.4 GB. A song near the 30-minute limit of a link would need several
   GB more: Android would stop the app, and "Carry on" would stop at the same place again.
2. **A phone short of storage finds out minutes in.** An 8-minute song needs about 1.5 GB while it
   is separated (each part as raw float until the end). With 620 MB free, the run failed after
   2.5 minutes ("No space left on device"), kept 480 MB of partial parts, leaving 140 MB free, and
   the hint spoke of "disk space" and "500 MB".
3. **Try again after a failed or stopped run said "The file did not arrive".** The phone moves a
   picked file into its run folder (so a run Android stops can carry on); a failed run kept it
   there, so the file was gone from where Try again looks.
4. **Error hints written for the desktop.** A file that is not audio was "a format ffmpeg cannot
   read"; a failed separation pointed at the graphics card and "--device cpu" in Settings; a model
   problem at choosing another model; a site that changed at updating yt-dlp per engine/README.md.
   The phone has none of these.
5. **Saving the parts is slow.** 100 s of the 7.4 minutes on the 8:17 song: each part's FLAC was
   encoded on one thread.
6. **The progress said "Part 34 of 85".** Those are 7.8 s windows, not the mixer's parts; the
   desktop says "chunk 34/85".
7. **Opening a track decodes every part on one thread.** The waveforms come from decoding each
   part's FLAC in full, one part after another, before the mixer shows: the wait grows with the
   song's length, six times over (found in the code; not timed on the emulator).
8. **Less bleed needs a lot of room, and held whole parts to write them.** At its fullest it holds
   every part and the original as raw float for the engine's code, the changed parts as raw float
   and their FLAC files: about 116 bytes a frame, 1.3 GB for a 4-minute song, 2.5 GB for 8 minutes,
   with no check first. Writing each changed part kept it twice in memory. Its peak memory (the
   engine's Python holds every part and the original) is still not measured.
9. **A run Android stops before its first checkpoint cannot carry on.** It shows in the library as
   unfinished with its file inside, and the file has to be picked again (found in the code; rare:
   the first checkpoint comes after the first 7.8 s window). Not fixed in this loop.
10. **Files written without a flush to disk.** The chord network's file was found empty after the
   emulator was switched off right after writing it. The app compares that file with its own copy
   and rewrites it, so nothing broke; a run's `result.json` written just before a power cut could
   come back empty and the run show as unfinished. Not fixed in this loop.

Fine as it is: a file that is not audio and an empty file get a clear "No audio could be read from
this file"; no network gives "No connection. Check the internet connection, then try again.";
unfolding and folding during a separation leave it running, and during playback the sound and
its position carry on; the inner screen shows the desktop window's two columns (loop 7 of the
parity list), and the progress card is the desktop's width (at most 860 px).

Speed of the 8:17 song on the emulator: 444 s (reading 0.8 s, the model 2 s, separating 317 s,
saving the parts 100 s, describing 23 s).

### Fixed

Every test passes (the separation crate's 20, `phone_result`, and all 691 of the page's), the
release APK builds with all of it, and each fix below was checked on the emulator:

- **The 8:16 song** (a fresh copy): saving the parts took 44 s (was 100 s), the whole run 372 s
  (was 444 s); the app held about 650 MB while saving (was 1.0 to 1.25 GB); tempo and key are
  there. The peak is now while the track is described, 2.78 to 2.81 GB, of which 1.25 GB is the
  parts' raw files mapped from storage (memory Android can drop) and about 1.45 GB the
  description's own: the guard's 64 bytes a frame (1.4 GB for this song) is about right.
- **Opening that track** took 5.7 s from the tap to the mixer (through the test tool, which adds
  about a second).
- **About 600 MB free:** refused 5 s after picking the song, "this song needs about 1601 MB while it
  is separated, and the phone has 388 MB free" with the phone's hint; no folder left behind; Try
  again found the file and gave the same answer.
- **A file that is not audio:** "No audio could be read from this file" with the phone's hint and
  "Choose another file" (no Try again, as on the desktop).
- **Cancel while separating:** the folder and its partial parts are gone, the file is back where
  it arrived, and the page is back at the start, where the same file can be picked again.
- **Cancel while describing:** ends as cancelled after 2 s, with no track in the library.
- **Less bleed with about 900 MB free:** refused at once ("needs about 1338 MB ... 903 MB free"),
  "Free some space on the phone, then try again. The parts are as they were.", parts untouched.
  With room, less bleed on the drums of the 4-minute song took 54 s and wrote the changed parts.

Left for loop 2, found while checking: less bleed held 2.66 GB at its peak on the 4-minute song
(1.7 GB of it the engine's Python holding every part), so an 8-minute song would need about twice
that; Android's back button on a track's page closes the app instead of going back to the library;
a track's page opens scrolled where the start page was; a run the earlier build left stopped
half way for want of space still offers "Carry on".

1. Saving the parts reads each part from its raw file block by block as its FLAC is encoded
   (`flac::write_flac_blocks`), so only the sum of the parts and the mix are whole in memory; the
   mix is written for the description as it goes and freed before it runs. The description is
   skipped, with the reason in the activity log, when the phone has clearly too little memory for
   it (64 bytes a frame: 1.4 GB for 8 minutes), and a run Android stopped while describing carries
   on without it instead of stopping again.
2. The free space a run needs is checked once the track is read and the model is loaded, before
   separating: "there is not enough free space: this song needs about N MB while it is
   separated, and the phone has M MB free", with the hint "Free some space on the phone (a
   4-minute song needs about 800 MB while it is separated), then try again." The estimate is
   70 bytes a frame (1.53 GB for 8:17, against the 1.46 GB measured) plus 64 MB.
3. A failed or stopped run gives the file back where it arrived and removes its folder, partial
   parts and all. A run Android stopped is not a failed run: it still carries on.
4. The phone's hints: "use a format the phone cannot read", "The phone may have run out of
   memory: close other apps, then try again.", "check the internet connection and try again.",
   "Free some space on the phone…", "a newer version of the app usually fixes this." Same titles
   as the desktop.
5. Each part's FLAC frames are encoded on four threads (flacenc's `par`; the same bytes as one
   thread, checked by a test).
6. The phone's progress messages are the desktop engine's ("Separating (cpu): chunk 34/85",
   "htdemucs_6s ready", "Wrote stems/drums.flac", "Decoded 496.8 s of audio"), so the page words
   them as it does the desktop's: "on the processor: 34 of 85 pieces", "HT Demucs (6 parts, fast)
   is ready", "saved the drums". The page now also reads `.flac` in those messages.
7. Opening a track reads each part's waveform on its own thread.
8. Less bleed checks the free space first (116 bytes a frame plus 64 MB), with the Fix panel's
   hint "Free some space on the phone, then try again. The parts are as they were.", and writes
   each changed part's FLAC from its raw file block by block.

## Loop 2 (2026-12-09)

The four left from loop 1, then another look for what would annoy someone using a phone.

### Found, by impact

1. **Less bleed on a long song.** It held 2.66 GB at its peak on the 4-minute song, 1.7 GB of it
   the engine's Python holding every part, the original and the changed parts as whole arrays: an
   8-minute song would have needed about twice that, more than many phones give an app.
2. **Android's back button closed the app.** On a track's page, in the Fix menu or in Settings, it
   left the app; at the start screen it finished it, and with it a separation running at the time.
3. **A track's page opened half way down.** Focusing its title for screen readers scrolled the
   page to where the title was, and the page kept the start screen's scroll position.
4. **A run left stopped half way could only be carried on.** The banner offered "Carry on" and
   nothing else, so a run the earlier build left when it ran out of space stayed there, taking its
   room, until it could carry on. (With room made, it does carry on: from its checkpoint, in 4.6
   minutes.) A carried-on run that was then stopped stayed in the banner as well.
5. **The first run after opening the app named its model "htdemucs_6s".** The page asked Python for
   the models' names only once a run had started, so a run started at once showed the raw id.
6. **The header's song name had the file's full path as its tooltip**, a folder deep in the app's
   storage (found in the code).
7. **"Loading the model - Loading the model".** The progress line named the stage, then the
   message, which on the phone is the stage's own name.

### Fixed

1. Less bleed works through each part in blocks of 6 s (2^18 frames, with the engine's margin on
   each side, so the sums are the engine's: `rework.cellwise`). The parts are read from their
   raw files as mapped memory, not copied, and each changed part is written straight to a raw
   file on storage, which its FLAC is then encoded from. Its progress goes part by part, block
   by block. On the 8:16 song: 116 s, the app's own memory at most 471 MB (it was 1.7 GB on the
   4-minute song); the mapped files peak at 2 GB of the page cache, which Android can write out
   and drop when it needs the room (the available memory stayed above 2.2 GB throughout).
2. The back button goes back: it closes an open menu or dialog first (the Fix menu, Settings), then
   leaves a track's page (or an error) for the start screen, scrolled to the library, and stops the
   music. With nothing to go back from, the app is put away rather than closed, so a separation
   carries on (`MainActivity.kt`); the same during a separation.
3. A track's page opens at its top; going back shows the library.
4. The banner offers "Remove" beside "Carry on": the run's folder and partial parts are deleted.
   A carried-on run that is stopped is removed as a new run is; one that fails again (no room yet)
   stays, and Try again carries it on rather than starting over.
5. The page asks for the models' names as soon as it opens.
6. No tooltip on the phone; the desktop keeps it.
7. A message that is the stage's own name is not shown again (desktop as well).

Checked on the emulator (the Fold 7's outer screen): back from a track's page, from the Fix menu
and from Settings; back at the start screen and during a separation (the app is put away, the same
process carries on and the separation writes its checkpoint); a track's page opening at its top
after the start screen was scrolled; less bleed on the 8:16 song, timed with the app's memory read
every 2 s; the earlier build's leftover carried on to the end; a separation force-stopped half way
shows "stopped half way" with Carry on and Remove side by side, and Remove takes away the banner and
the folder (the library back to its size before); Cancel removes its run; the first run after
opening the app says "HT Demucs 6 is ready". The repeated stage name is checked by a test only.
