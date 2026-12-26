import { renderToStaticMarkup } from "react-dom/server";
import { fixedPlayhead } from "../playhead";
import { describe, expect, it } from "vitest";
import type { EngineResult, StemInfo } from "../contract";
import { validTab, initialPlayAlong, type PlayAlongState } from "../playalong/state";
import type { ChordsResult, DrumsResult, LyricsResult, SectionsResult, TabResult } from "../playalong/types";
import { sampleResult } from "../test/fixtures";
import { DownloadQuestion, PlayAlong, refocusTarget } from "./PlayAlong";
import { RepeatCard } from "./RepeatCard";
import type { LoopState } from "../mixer/practice";
import { namedSections } from "../playalong/timeline";

const stem = (name: string, present = true): StemInfo => ({
  name, path: `C:\\runs\\1\\stems\\${name}.wav`, present, energy_share: 0.2, rms_dbfs: -20, active_seconds: 100, active_ranges: [[0, 100]],
});

/** A band track: vocals, drums, bass, guitar (the fixture has no guitar and no vocals). */
function bandResult(): EngineResult {
  const r = sampleResult();
  return { ...r, stems: [stem("vocals"), stem("drums"), stem("bass"), stem("guitar")] };
}

const player = { playhead: fixedPlayhead(5), duration: 183.42, seek: () => {} };

const CHORDS: ChordsResult = {
  schema_version: 1, kind: "chords", key: { tonic: "A", mode: "minor", label: "A minor" }, spelling: "sharps",
  beats: [], tempo_bpm: 120, duration_s: 16, stems: ["bass", "guitar"],
  chords: [
    { start: 0, end: 4, root: 9, quality: "min", label: "Am" },
    { start: 4, end: 8, root: 5, quality: "maj", label: "F" },
    { start: 8, end: 12, root: 0, quality: "maj", label: "C" },
  ],
};

const TAB: TabResult = {
  schema_version: 1, kind: "tab", part: "guitar", stem: "guitar", draft: true,
  instrument: { name: "guitar", tuning: [40, 45, 50, 55, 59, 64], string_names: ["E", "A", "D", "G", "B", "e"], frets: 22, tuning_name: "standard" },
  notes: [
    { start: 4.5, end: 5.5, midi: 57, string: 3, fret: 2, velocity: 0.9 },
    { start: 5.2, end: 6, midi: 69, string: 5, fret: 5, velocity: 0.8 },
  ],
  beats: [4, 4.5, 5, 5.5, 6], tempo_bpm: 120, duration_s: 16, stats: { notes: 2, dropped: 0, highest_fret: 5 },
};

const LYRICS: LyricsResult = {
  schema_version: 1, kind: "lyrics", source: "transcribed", instrumental: false, note: null, artist: null, title: null, lrclib: null,
  transcriber: { name: "faster-whisper", model: "small", device: "cpu", language: "en" },
  lines: [
    { start: 1, end: 3, text: "la la", words: [{ start: 1, end: 1.5, text: "la" }, { start: 2, end: 2.5, text: "la" }] },
    { start: 4.1, end: 6, text: "da da da", words: [{ start: 4.1, end: 4.5, text: "da" }, { start: 4.8, end: 5.2, text: "da" }, { start: 5.5, end: 6, text: "da" }] },
  ],
};

const state = (over: Partial<PlayAlongState> = {}): PlayAlongState => ({ ...initialPlayAlong, runDir: "d", loaded: true, ...over });

const render = (s: PlayAlongState, opts: { result?: EngineResult; transpose?: number; position?: number; speechReady?: boolean } = {}) =>
  renderToStaticMarkup(
    <PlayAlong runDir="d" result={opts.result ?? bandResult()} player={{ ...player, playhead: fixedPlayhead(opts.position ?? player.playhead.get()) }} transpose={opts.transpose ?? 0} initial={s} speechReady={opts.speechReady ?? false} />,
  );

function buttonTag(html: string, text: string): string {
  const at = html.indexOf(`>${text}</button>`);
  expect(at, `button "${text}"`).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<button", at), at + 1);
}

describe("play along: before anything is made", () => {
  it("offers one button per result, enabled once the saved results have been read", () => {
    let html = render(state({ loaded: false }));
    expect(buttonTag(html, "Find the chords")).toContain("disabled");
    html = render(state());
    expect(buttonTag(html, "Find the chords")).not.toContain("disabled");
    expect(buttonTag(html, "Build the guitar tab")).not.toContain("disabled");
    expect(buttonTag(html, "Get the lyrics")).not.toContain("disabled");
    // The lookup is an explicit action unless automatic lookup is enabled.
    expect(html).toMatch(/<details class="pa-more pa-wrong"><summary>Get lyrics<\/summary><form class="pa-lyrics-form">/);
    expect(html).not.toContain("About getting the lyrics");
  });

  it("says what a track without the part cannot have, and offers no button for it", () => {
    const html = render(state({ part: "bass" }), { result: { ...sampleResult(), stems: [stem("drums"), stem("piano")] } });
    expect(html).toContain(">This track has no bass part.</p>");
    expect(html).toContain("This track has no vocal part");
    expect(html).not.toContain(">Get the lyrics</button>");
  });

  it("makes the guitar tab from the Other part when there is no guitar part", () => {
    const html = render(state(), { result: { ...sampleResult(), stems: [stem("vocals"), stem("other")] } });
    expect(html).toContain(">Build the guitar tab</button>");
    // v0.4.1: no line saying what the tab will be before it is built.
    expect(html).not.toContain("The notes of the");
  });
});

describe("play along: while a job runs", () => {
  it("shows progress and Stop in its section, and holds the other buttons with the reason", () => {
    const html = render(state({ running: { job: "tab_guitar", percent: 40, message: "Picking out the notes", cancelling: false } }));
    expect(html).toContain('data-testid="progress-tab_guitar"');
    expect(html).toContain('aria-valuenow="40"');
    expect(buttonTag(html, "Stop")).not.toContain("disabled");
    expect(buttonTag(html, "Find the chords")).toContain("disabled");
    expect(html).toContain(">Building the guitar tab…</p>");
    // The polite status line carries the step, rendered before it changes.
    expect(html).toContain('role="status">Building the guitar tab: Picking out the notes</p>');
  });
});

describe("play along: errors", () => {
  it("offers Try again when another attempt could work, with what to check", () => {
    const html = render(state({ errors: { lyrics: { kind: "engine_failed", message: "lrclib.net could not be reached", engine_error_type: "source" } } }));
    expect(html).toContain("The lyrics could not be made.</strong> lrclib.net could not be reached.");
    expect(html).toContain("Check the artist and the title");
    expect(html).toContain(">Try again</button>");
    expect(html).toContain("Change the artist and title");
  });

  it("does not offer Try again when the track itself is the reason", () => {
    const html = render(state({ errors: { chords: { kind: "engine_failed", message: "this track has no harmonic part", engine_error_type: "input" } } }));
    expect(html).toContain("This track has no harmonic part.");
    expect(html).not.toContain(">Try again</button>");
  });
});

describe("play along: results follow the player", () => {
  it("names the chord now and next, transposed with the mixer", () => {
    let html = render(state({ chords: CHORDS }), { position: 5 });
    expect(html).toMatch(/data-testid="chord-now">F</);
    expect(html).toContain('class="chord-next">C<');
    expect(html).toContain("Key: A minor");
    html = render(state({ chords: CHORDS }), { position: 5, transpose: 1 });
    expect(html).toMatch(/data-testid="chord-now">Gb</); // Bb minor is written with flats
    expect(html).toContain("Key: Bb minor (transposed)");
    // v0.3: the list of every chord is gone; the strip and Now/Next say it all.
    expect(html).not.toContain("Every chord");
  });

  it("shows the tab as a draft, the note sounding now, and the capo when transposed", () => {
    let html = render(state({ tabs: { guitar: TAB, bass: null } }), { position: 5 });
    expect(html).toContain('data-testid="tab-draft"');
    expect(html).toContain("A draft: expect wrong, missing and extra notes.");
    // Drawn on a canvas (tabCanvas.test.ts checks the drawing); the strip still names its strings.
    expect(html).toContain('data-testid="tab-strip"');
    expect(html).toContain('class="tab-canvas"');
    expect(html).toMatch(/<ol class="tab-names" aria-hidden="true"><li>e<\/li><li>B<\/li>/);
    expect(html).not.toContain('data-testid="tab-transpose"');
    expect(html).toContain(">Copy the tab as text</button>");
    html = render(state({ tabs: { guitar: TAB, bass: null } }), { transpose: 2 });
    expect(html).toContain("put a capo on fret 2");
  });

  it("marks the line being sung, with the chords over its words", () => {
    const html = render(state({ chords: CHORDS, lyrics: LYRICS }), { position: 4.9 });
    expect(html).toContain("Heard by a speech model from the vocal part");
    const current = html.slice(html.indexOf('aria-current="true"'));
    expect(current).toContain("0:04");
    // F changes at 4.0 s, over the first "da" (4.1 s); the line before starts on Am.
    expect(html).toMatch(/<span class="lyric-chord" aria-hidden="true">F<\/span><span>da<\/span>/);
    expect(html).toMatch(/<span class="lyric-chord" aria-hidden="true">Am<\/span><span>la<\/span>/);
    // Read aloud: the time, the words with spaces, then the chords; never "AmlaLa".
    expect(html).toContain('aria-label="0:04, da da da; chords F"');
    expect(html).toContain('aria-label="0:01, la la; chords Am"');
    // The words are separated by a space in the text too (copying a line, a screen reader's word navigation).
    expect(html).toMatch(/<span>la<\/span><\/span> <span class="lyric-word/);
    // One tab stop for the list: the current line.
    const list = html.slice(html.indexOf('class="seek-list lyric-list'));
    expect(list.match(/data-index="\d+" tabindex="0"/g)).toHaveLength(1);
    expect(html).toContain("Follow the music");
  });

  it("draws every chord over a held word, the ones still to come paler, and reads them all", () => {
    const c = (start: number, end: number, label: string) => ({ start, end, root: 0, quality: "maj" as const, label });
    const chords = { ...CHORDS, chords: [c(0, 1, "C"), c(1, 2, "G"), c(2, 9, "F")] };
    const lyrics = { ...LYRICS, lines: [{ start: 0, end: 5, text: "hold on", words: [{ start: 0, end: 3, text: "hold" }, { start: 3, end: 5, text: "on" }] }] };
    const html = render(state({ chords, lyrics }), { position: 1.5 });
    expect(html).toContain('aria-label="0:00, hold on; chords C, G, F"');
    const words = [...html.matchAll(/<span class="(lyric-word[^"]*)"><span class="lyric-chord( lyric-chord-ahead)?" aria-hidden="true">([^<]*)<\/span>(?:<span>([^<]*)<\/span>)?/g)].map((m) => [m[1], m[3].trim(), m[4] ?? "", !!m[2]]);
    expect(words).toEqual([
      ["lyric-word", "C", "hold", false],
      ["lyric-word lyric-pause", "G", "", false],
      ["lyric-word lyric-pause lyric-word-ahead", "F", "", true],
      ["lyric-word lyric-word-ahead", "", "on", false],
    ]);
  });

  it("starts a pickup on the supplied word, before the line tag, without losing either change", () => {
    const lyrics = { ...LYRICS, lines: [LYRICS.lines[0],
      { start: 8, end: 9, text: "mi mi", words: [{ start: 7.75, end: 8.25, text: "mi" }, { start: 8.25, end: 8.75, text: "mi" }] },
    ] };
    const chords = { ...CHORDS, chords: [{ ...CHORDS.chords[1], start: 7.75 }, CHORDS.chords[2]] };
    const html = render(state({ chords, lyrics }), { position: 7.8 });
    expect(html).toContain('aria-current="true" aria-label="0:07, mi mi; chords F, C"');
    expect(html).toContain('data-testid="chord-now">F</');
    expect(lyrics.lines[1].start).toBe(8);
  });

  it("changes a chord's emphasis at the edit time even when it sits on the next word", () => {
    const lyrics = { ...LYRICS, lines: [{ start: 0, end: 3, text: "na na", words: [
      { start: 0, end: 1.5, text: "na" }, { start: 1.5, end: 3, text: "na" },
    ] }] };
    const edits = [{ start: 1.3, end: 3, root: 2, quality: "maj" as const, label: "D" }];
    const s = state({ chords: CHORDS, lyrics, chordEdits: { schema_version: 1, kind: "chord_edits", use: "audio", edits } });
    const before = render(s, { position: 1.299 });
    expect(before).toContain('class="lyric-chord lyric-chord-ahead" aria-hidden="true">D</span>');
    const at = render(s, { position: 1.3 });
    expect(at).toContain('data-testid="chord-now">D</');
    expect(at).toContain('class="lyric-word lyric-word-ahead"><span class="lyric-chord" aria-hidden="true">D</span><span>na</span>');
    expect(edits[0].start).toBe(1.3);
  });
});

describe("play along: after the interface review", () => {
  it("counts one note in the singular, and offers no click on a tab with no notes", () => {
    const one = { ...TAB, notes: TAB.notes.slice(0, 1), stats: { ...TAB.stats, notes: 1 } };
    let html = render(state({ tabs: { guitar: one, bass: null } }));
    expect(html).toContain("1 note in standard tuning");
    const none = { ...TAB, notes: [], stats: { notes: 0, dropped: 0, highest_fret: null } };
    html = render(state({ tabs: { guitar: none, bass: null } }));
    expect(html).toContain("No notes were found");
    expect(html).not.toContain("Click the tab");
  });

  it("never cuts a chord name: a box too short for it shows an ellipsis", () => {
    const chords = { ...CHORDS, chords: [{ start: 0, end: 4, root: 9, quality: "min" as const, label: "Am" }, { start: 4, end: 4.3, root: 10, quality: "min" as const, label: "A#m" }, { start: 4.3, end: 8, root: 5, quality: "maj" as const, label: "F" }] };
    const html = render(state({ chords }), { position: 3 });
    const strip = html.slice(html.indexOf('data-testid="chord-strip"'));
    expect(strip).toContain(">…</span>");
    expect(strip).not.toContain(">A#m</span>");
    expect(strip).toContain('title="A#m">…</span>'); // its name shows on hover
  });

  it("makes the chord line one keyboard stop that says the chord playing, its time and place", () => {
    const html = render(state({ chords: CHORDS }), { position: 3 });
    const tag = html.slice(html.lastIndexOf("<div", html.indexOf('data-testid="chord-strip"')), html.indexOf('data-testid="chord-strip"'));
    expect(tag).toContain('role="slider" tabindex="0" aria-label="Chord line"');
    expect(tag).toMatch(/aria-valuenow="1" aria-valuetext="Am, 0:00, chord 1 of \d+"/);
    // The drawn boxes stay out of the reading order: the slider says what they show.
    expect(html).toContain('<div class="pa-strip-track" aria-hidden="true">');
  });

  it("says why the singing cannot be transcribed, next to the disabled button", () => {
    const result = bandResult();
    const html = render(state(), { result: { ...result, stems: result.stems.map((s) => (s.name === "vocals" ? { ...s, present: false } : s)) } });
    expect(buttonTag(html, "Transcribe the singing")).toContain("disabled");
    expect(html).toContain(">No singing was heard in the vocal part.</p>");
  });

  it("marks the section headings as places the focus can be put", () => {
    const html = render(state());
    for (const id of ["pa-chords-title", "pa-tab-title", "pa-lyrics-title"]) expect(html).toContain(`id="${id}" tabindex="-1"`);
  });
});

describe("play along: chord shapes", () => {
  it("draws how to play each chord once, transposed with the mixer, and marks the one sounding", () => {
    let html = render(state({ chords: CHORDS }), { position: 5 });
    const shapes = html.slice(html.indexOf('class="chord-shapes"'), html.indexOf("</ul>", html.indexOf('class="chord-shapes"')));
    expect(shapes.match(/class="chord-shape[ "]/g)).toHaveLength(3);
    expect(shapes).toContain('aria-label="How to play each chord, standard tuning"');
    expect(shapes).toMatch(/class="chord-shape chord-shape-now" aria-current="true"><span class="chord-shape-name" aria-hidden="true">F</);
    expect(shapes).toMatch(/role="img" aria-label="F: /);
    html = render(state({ chords: CHORDS }), { position: 5, transpose: 2 });
    expect(html).toMatch(/class="chord-shape chord-shape-now" aria-current="true"><span class="chord-shape-name" aria-hidden="true">G</);
  });
});

describe("play along: the speech model download", () => {
  it("names the size before the first transcription, while the speech model is not here", () => {
    // Said in the question asked before the first transcription (below), not beside the buttons.
    expect(render(state())).not.toContain("486 MB");
  });

  it("asks before downloading, with the size, and offers Not now", () => {
    const ask = renderToStaticMarkup(<DownloadQuestion reason="transcribe" onDownload={() => {}} onNotNow={() => {}} />);
    expect(ask).toContain('data-testid="speech-download"');
    expect(ask).toContain("Transcribing needs the speech model.");
    expect(ask).toContain(">Download 486 MB and transcribe</button>");
    expect(ask).toContain(">Not now</button>");
    const notFound = renderToStaticMarkup(<DownloadQuestion reason="not_found" onDownload={() => {}} onNotNow={() => {}} />);
    expect(notFound).toContain("lrclib.net has no lyrics for this song.</strong> The singing can be transcribed instead.");
  });
});

describe("Play along v0.3", () => {
  it("has two cards, Chords then Tab marked Beta, both shown at once, and no blurb under the title (v0.4.1)", () => {
    const html = render(state({ chords: CHORDS, tabs: { guitar: TAB, bass: null } }));
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('role="tabpanel"');
    const chords = html.indexOf('<section class="sketch card playalong pa-chords-card" aria-labelledby="pa-chords-title" data-testid="playalong">');
    const tab = html.indexOf('<section class="sketch card playalong pa-tab-card" aria-labelledby="pa-tab-title" data-testid="playalong-tab">');
    expect(chords).toBeGreaterThan(-1);
    expect(tab).toBeGreaterThan(chords);
    // Both folded by default: the title is the button that opens the card (v0.4.1, round 3).
    expect(html).toMatch(/<h2 id="pa-chords-title" tabindex="-1"><button type="button" class="repeat-toggle" aria-expanded="false" aria-controls="pa-chords-body" data-testid="chords-toggle"><span>Chords<\/span>/);
    expect(html).toMatch(/<h2 id="pa-tab-title" tabindex="-1"><button type="button" class="repeat-toggle" aria-expanded="false" aria-controls="pa-tab-body" data-testid="tab-toggle"><span>Tab <span class="badge-beta">Beta<\/span><\/span>/);
    expect(html).toContain('<div id="pa-chords-body" hidden="">');
    expect(html).toContain('<div id="pa-tab-body" hidden="">');
    // The lyrics stay with the chords; the tab and its instrument choice are in the second card.
    expect(html.indexOf('id="pa-lyrics-title"')).toBeGreaterThan(chords);
    expect(html.indexOf('id="pa-lyrics-title"')).toBeLessThan(tab);
    expect(html.indexOf('name="pa-part"')).toBeGreaterThan(tab);
    expect(html.indexOf("Copy the tab as text")).toBeGreaterThan(tab);
    expect(html).not.toContain("saved with it. They follow the player");
  });

  it("puts the note on the shapes behind an (i), not under them", () => {
    const html = render(state({ chords: CHORDS }));
    expect(html).toMatch(/aria-label="About the shapes" aria-expanded="false" aria-controls="[^"]+" title="Shapes in standard tuning/);
    expect(html).toMatch(/class="sketch info-tip-pop" role="note" hidden="">Shapes in standard tuning \(E A D G B E\)\. Major, minor and power chords/);
    expect(render(state())).not.toContain("About the shapes"); // no chords yet, no note
  });

  it("keeps the artist and title behind “Wrong lyrics?” once there are lyrics", () => {
    const html = render(state({ chords: CHORDS, lyrics: LYRICS, artist: "A", title: "B", namesKnown: true }));
    expect(html).toContain('<details class="pa-more pa-wrong"><summary>Wrong lyrics?</summary>');
    expect(html.indexOf('name="artist"')).toBeGreaterThan(html.indexOf("Wrong lyrics?"));
  });
});

describe("the capo (v0.4.1)", () => {
  const withCapo = (capo: number, transpose = 0) =>
    renderToStaticMarkup(<PlayAlong runDir="d" result={bandResult()} player={player} transpose={transpose} initial={state({ chords: CHORDS })} speechReady={false} initialCapo={capo} />);

  it("says Capo: none, with - and +, and no note without a capo", () => {
    const html = withCapo(0);
    expect(html).toMatch(/<span id="pa-capo-label" class="label">Capo<\/span>/);
    expect(html).toContain(">none</output>");
    expect(html).toMatch(/aria-label="Capo down a fret"[^>]*aria-disabled="true"/);
    expect(html).not.toContain('data-testid="capo-note"');
  });

  it("moves every chord name down by the capo, with no line about it (v0.4.1)", () => {
    const plain = withCapo(0);
    const capo = withCapo(2);
    expect(capo).toContain(">2nd fret</output>");
    expect(capo).not.toContain("capo-note");
    expect(capo).not.toContain("Shapes for capo");
    const now = (html: string) => html.match(/data-testid="chord-now">([^<]+)</)?.[1];
    const names = (html: string) => [...html.matchAll(/class="chord-name[^"]*">([^<]+)</g)].map((m) => m[1]);
    expect(now(plain)).toBeTruthy();
    expect(now(capo)).not.toBe(now(plain));
    // The key heard stays as it is; only the shapes move.
    expect(capo.match(/Key: ([^<]+)</)?.[1]).toBe(plain.match(/Key: ([^<]+)</)?.[1]);
    // Transposing up 2 with a capo on 2: the shapes of the original.
    expect(now(withCapo(2, 2))).toBe(now(plain));
    expect(names(withCapo(2, 2))).toEqual(names(plain));
  });
});

describe("sections in Play along", () => {
  const SECTIONS: SectionsResult = {
    schema_version: 1, kind: "sections", basis: "lyrics", confident: true,
    sections: [{ start: 0, end: 4.1, label: "Intro" }, { start: 4.1, end: 8, label: "Chorus" }, { start: 8, end: 16, label: "Outro" }],
  };

  it("lists the sections above the chords: play from one, loop it, the one playing marked", () => {
    const html = renderToStaticMarkup(
      <PlayAlong runDir="d" result={bandResult()} player={player} transpose={0} initial={state({ chords: CHORDS, sections: SECTIONS })} speechReady={false} onLoop={() => {}} />,
    );
    expect(render(state({ chords: CHORDS, sections: SECTIONS }))).not.toContain("Loop Chorus"); // no loop without the player's loop
    const bar = html.slice(html.indexOf('data-testid="sections"'), html.indexOf('class="pa-section"'));
    expect(bar).toContain('<span class="section-name">Intro</span><span class="seek-time">0:00</span>');
    expect(bar).toMatch(/<li class="section-item section-chorus section-now"><button type="button" class="section-go" aria-current="true"/);
    // Each loop button names its times: several choruses must be told apart.
    expect(bar).toContain('aria-label="Loop Chorus, 0:04 to 0:08"');
    expect(bar).toMatch(/aria-pressed="false" aria-label="Loop Chorus, 0:04 to 0:08"/);
  });

  it("shows a looped section's button pressed, and nothing when the sections are unsure", () => {
    const html = renderToStaticMarkup(
      <PlayAlong runDir="d" result={bandResult()} player={player} transpose={0} initial={state({ chords: CHORDS, sections: SECTIONS })} speechReady={false} loop={{ a: 4.1, b: 8, on: true }} onLoop={() => {}} />,
    );
    expect(html).toMatch(/class="btn btn-icon btn-ghost btn-sm section-loop on" aria-pressed="true" aria-label="Loop Chorus, 0:04 to 0:08" title="Stop looping Chorus"/);
    expect(render(state({ chords: CHORDS, sections: { ...SECTIONS, confident: false } }))).not.toContain('data-testid="sections"');
  });

  it("leaves the sections out of the Chords card where Play a part on repeat shows them (v0.4.1)", () => {
    const html = renderToStaticMarkup(
      <PlayAlong runDir="d" result={bandResult()} player={player} transpose={0} initial={state({ chords: CHORDS, sections: SECTIONS })} speechReady={false} onLoop={() => {}} onSections={() => {}} />,
    );
    expect(html).not.toContain('data-testid="sections"');
    expect(html).toContain('data-testid="chord-strip"');
  });

  it("Play a part on repeat: one folded button, the same pills when open, nothing without sections", () => {
    const named = namedSections(SECTIONS);
    const card = (open: boolean, loop: LoopState = { a: null, b: null, on: false }) =>
      renderToStaticMarkup(<RepeatCard sections={named} playhead={fixedPlayhead(5)} onSeek={() => {}} loop={loop} onLoop={() => {}} open={open} onOpen={() => {}} />);
    const closed = card(false);
    expect(closed).toMatch(/<button type="button" class="repeat-toggle" aria-expanded="false" aria-controls="[^"]+" data-testid="repeat-toggle">/);
    expect(closed).toContain("Play a part on repeat");
    expect(closed).toMatch(/<div id="[^"]+" hidden="">/);
    const open = card(true, { a: 4.1, b: 8, on: true });
    expect(open).toContain('aria-expanded="true"');
    expect(open).not.toMatch(/<div id="[^"]+" hidden="">/);
    expect(open).toContain('<span class="section-name">Intro</span><span class="seek-time">0:00</span>');
    expect(open).toMatch(/section-loop on" aria-pressed="true" aria-label="Loop Chorus, 0:04 to 0:08"/);
    expect(renderToStaticMarkup(<RepeatCard sections={[]} playhead={fixedPlayhead(0)} onSeek={() => {}} loop={{ a: null, b: null, on: false }} onLoop={() => {}} open={true} onOpen={() => {}} />)).toBe("");
  });

  it("names the section a lyric line opens, over it and in its spoken name", () => {
    const html = render(state({ chords: CHORDS, lyrics: LYRICS, sections: SECTIONS }), { position: 5 });
    expect(html).toContain('<span class="lyric-section" aria-hidden="true">Chorus</span>');
    expect(html).toMatch(/aria-label="Chorus: 0:04, da da da/);
  });

  it("keeps the section of the published line when its first word is a pickup in the intro", () => {
    const lyrics = { ...LYRICS, lines: [{ start: 4.1, end: 5, text: "mi", words: [{ start: 3.85, end: 5, text: "mi" }] }] };
    const html = render(state({ chords: CHORDS, lyrics, sections: SECTIONS }), { position: 3.9 });
    expect(html).toContain('aria-current="true" aria-label="Chorus: 0:03, mi');
  });
});

const DRUMS: DrumsResult = {
  schema_version: 1, kind: "drums", stem: "drums", draft: true, method: "test", drums: ["kick", "snare", "hihat"],
  hits: [
    { t: 4, drum: "kick", velocity: 0.9, step: 8 },
    { t: 4, drum: "hihat", velocity: 0.7, step: 8 },
    { t: 4.52, drum: "snare", velocity: 1, step: 9 },
    { t: 4.76, drum: "snare", velocity: 0.3, step: 10 },
  ],
  grid: [3, 4, 5, 6, 7], subdivision: 2, beats_per_bar: 4, downbeat: 0, bars_from: "assumed", tempo_bpm: 60, duration_s: 8,
  stats: { kick: 1, snare: 2, hihat: 1 },
};

describe("play along: the drum sheet (v0.3.2)", () => {
  it("offers Drums beside Guitar and Bass, marked Beta", () => {
    const html = render(state());
    expect(html).toMatch(/<input type="radio" name="pa-part" value="drums"\/>Drums<span class="badge-beta">Beta<\/span>/);
  });

  it("builds the sheet on request, and says when the track has no drums", () => {
    let html = render(state({ part: "drums" }));
    expect(buttonTag(html, "Build the drum sheet")).not.toContain("disabled");
    expect(html).not.toContain("The kick, the snare and the hi-hat of the drum part as a drum tab");
    html = render(state({ part: "drums" }), { result: { ...sampleResult(), stems: [stem("bass"), stem("other")] } });
    expect(html).toContain(">This track has no drum part.</p>");
    expect(html).not.toContain(">Build the drum sheet</button>");
  });

  it("shows the sheet as a draft that follows the player, its counts and legend in the (i) note, and the text", () => {
    const html = render(state({ part: "drums", drums: DRUMS }));
    expect(html).toContain('data-testid="drums-draft"');
    expect(html).toContain("A draft with the kick, the snare and the hi-hat only: expect missed and extra hits.");
    expect(html).toContain('data-testid="drum-strip"');
    expect(html).toMatch(/<ol class="tab-names" aria-hidden="true"><li>HH<\/li><li>SD<\/li><li>BD<\/li><\/ol>/);
    expect(html).toMatch(/aria-label="About this drum sheet"[^>]*title="1 kick, 2 snare, 1 hi-hat\. A cross is a hi-hat, a dot a drum, a small one a ghost note\. In 4\/4 \(a guess\), on sixteenth notes\./);
    expect(html).not.toContain('data-testid="drums-legend"');
    expect(html).toContain(">Copy the drum sheet as text</button>");
    expect(html).toContain("<summary>Show the drum sheet as text</summary>");
  });

  it("shows its progress in the Tab section while it is built", () => {
    const html = render(state({ part: "drums", running: { job: "drums", percent: 30, message: "Listening for the kick, the snare and the hi-hat", cancelling: false } }));
    expect(html).toContain('data-testid="progress-drums"');
    expect(html).toContain("Building the drum sheet: Listening for the kick, the snare and the hi-hat");
    expect(html).not.toContain(">Build the drum sheet</button>");
  });
});

describe("refocusTarget", () => {
  const el = (name: string, connected = true) => ({ name, isConnected: connected }) as unknown as Element & { name: string };
  const body = el("body");
  const card = (found: Record<string, string>) => ({ querySelector: (q: string) => (found[q] ? el(found[q]) : null) }) as unknown as ParentNode;

  it("leaves a focus that is still on the page where it is", () => {
    expect(refocusTarget(card({ "#pa-chords-title": "heading" }), el("volume"), body, "chords")).toBeNull();
  });

  it("puts a focus that fell to the page, or went with its button, on the heading of the job's section", () => {
    const c = card({ "#pa-chords-title": "chords heading", "#pa-tab-title": "tab heading" });
    expect((refocusTarget(c, body, body, "chords") as unknown as { name: string }).name).toBe("chords heading");
    expect((refocusTarget(c, el("stop", false), body, "drums") as unknown as { name: string }).name).toBe("tab heading");
    expect((refocusTarget(c, null, body, "tab_bass") as unknown as { name: string }).name).toBe("tab heading");
  });

  it("prefers Try again when the job failed", () => {
    const c = card({ '[data-testid="error-drums"] .pa-retry': "try again", "#pa-tab-title": "tab heading" });
    expect((refocusTarget(c, body, body, "drums") as unknown as { name: string }).name).toBe("try again");
  });
});

describe("play along on the phone", () => {
  it("on the phone: everything but transcribing the singing, which needs the speech model", () => {
    const html = renderToStaticMarkup(
      <PlayAlong runDir="d" result={bandResult()} player={player} transpose={0} initial={state({ chords: CHORDS })} speechReady={false} transcribes={false} />,
    );
    for (const part of ['data-testid="chord-model"', ">Paste chords</button>", 'data-testid="fix-chord"', 'data-testid="playalong-tab"', 'id="pa-lyrics-title"', "Get the lyrics"])
      expect(html).toContain(part);
    expect(html).not.toContain("Transcribe the singing");
    expect(render(state({ chords: CHORDS }))).toContain("Transcribe the singing");
  });
});

it("matches capo and transposed names to actual fret diagrams", () => {
  const draw = (capo: number, transpose: number) => renderToStaticMarkup(
    <PlayAlong runDir="d" result={bandResult()} player={player} transpose={transpose}
      initial={state({ chords: CHORDS })} speechReady={false} initialCapo={capo} />);
  expect(draw(2, 0)).toContain("Gm: low E fret 3, A fret 5, D fret 5");
  expect(draw(0, 2)).toContain("Bm: low E not played, A fret 2, D fret 4");
  expect(draw(2, 2)).toContain("Am: low E not played, A open, D fret 2");
});

it("uses the corrected chord in lyric text and accessible names", () => {
  const html = render(state({ chords: CHORDS, lyrics: LYRICS, chordEdits: {
    schema_version: 1, kind: "chord_edits", use: "audio",
    edits: [{ start: 4, end: 8, root: 2, quality: "maj", label: "D" }],
  } }));
  expect(html).toContain('aria-label="0:04, da da da; chords D"');
  expect(html).toContain('class="lyric-chord" aria-hidden="true">D</span>');
});

it("exposes keyboard navigation and source regeneration for an existing tab", () => {
  const html = render(state({ tabs: { guitar: TAB, bass: null } }));
  expect(html).toContain('aria-label="guitar tab"');
  expect(html).toContain('aria-label="Guitar tab source"');
  expect(html).toContain('>Rebuild tab</button>');
  expect(html).not.toContain("Try All parts");
});

it("offers a direct All parts retry only for an empty guitar draft from an individual part", () => {
  const empty = { ...TAB, notes: [], stats: { notes: 0, dropped: 0, highest_fret: null } };
  const auto = render(state({ tabs: { guitar: empty, bass: null } }));
  expect(buttonTag(auto, "Try All parts")).not.toContain("disabled");
  expect(auto).not.toContain('data-testid="tab-draft"');
  expect(render(state({ tabs: { guitar: { ...empty, stem: "mix" }, bass: null } }))).not.toContain("Try All parts");
  expect(render(state({ part: "bass", tabs: { guitar: null, bass: { ...empty, part: "bass", stem: "bass" } } }))).not.toContain("Try All parts");
});

it("keeps malformed notes and instrument data out of the canvas", () => {
  expect(validTab(TAB, "guitar")).toBe(true);
  expect(validTab(TAB, "bass")).toBe(false);
  for (const note of [null, { ...TAB.notes[0], midi: 99 }, { ...TAB.notes[0], string: 6 }, { ...TAB.notes[0], end: 0 }]) {
    expect(validTab({ ...TAB, notes: [note, TAB.notes[1]] }, "guitar")).toBe(false);
  }
  expect(validTab({ ...TAB, stats: null }, "guitar")).toBe(false);
  expect(validTab({ ...TAB, stats: { ...TAB.stats, highest_fret: {} } }, "guitar")).toBe(false);
  expect(validTab({ ...TAB, instrument: {} }, "guitar")).toBe(false);
});
