import { describe, expect, it } from "vitest";
import { activeAt, chordKeyTarget, chordName, chordsOverLine, inWindow, indexAt, keyName, keyUsesFlats, lineEnds, namedSections, nowAndNext, sectionAt, sectionOpenedBy, stripView, syllables, tabAsText, timeAtX } from "./timeline";
import type { ChordSegment, KeyInfo, LyricLine, SectionsResult, TabResult } from "./types";

const seg = (start: number, end: number, root: number | null, quality: ChordSegment["quality"], label: string): ChordSegment => ({ start, end, root, quality, label });
const AM: KeyInfo = { tonic: "A", mode: "minor", label: "A minor" };
const F_MAJOR: KeyInfo = { tonic: "F", mode: "major", label: "F major" };

const chords = [seg(0, 2, null, null, "N"), seg(2, 4, 9, "min", "Am"), seg(4, 6, 5, "maj", "F"), seg(6, 8, 0, "maj", "C")];

describe("finding what plays at a time", () => {
  it("binary-searches sorted items", () => {
    expect(indexAt(chords, -1)).toBe(-1);
    expect(indexAt(chords, 0)).toBe(0);
    expect(indexAt(chords, 3.99)).toBe(1);
    expect(indexAt(chords, 4)).toBe(2);
    expect(indexAt(chords, 100)).toBe(3);
    expect(activeAt(chords, 7.5)?.label).toBe("C");
    expect(activeAt(chords, 8)).toBeNull();
  });

  it("gives the chord now and the next real chord", () => {
    expect(nowAndNext(chords, 1)).toMatchObject({ now: { label: "N" }, next: { label: "Am" } });
    expect(nowAndNext(chords, 5)).toMatchObject({ now: { label: "F" }, next: { label: "C" } });
    expect(nowAndNext(chords, 7).next).toBeNull();
    expect(nowAndNext(chords, -1)).toMatchObject({ now: null, next: { label: "Am" } });
  });

  it("keeps only what overlaps a window, including long items that began before it", () => {
    const notes = [{ start: 0, end: 30 }, { start: 5, end: 6 }, { start: 10, end: 11 }, { start: 20, end: 21 }];
    expect(inWindow(notes, 9, 12)).toEqual([notes[0], notes[2]]);
  });
});

describe("chord names after a transpose", () => {
  it("keeps the engine's spelling when not transposed", () => {
    expect(chordName(seg(0, 1, 10, "maj", "Bb"), 0, F_MAJOR)).toBe("Bb");
  });

  it("spells for the transposed key", () => {
    // A minor up 1 is Bb minor (flats): Am -> Bbm, F -> Gb.
    expect(keyName(AM, 1)).toBe("Bb minor");
    expect(chordName(chords[1], 1, AM)).toBe("Bbm");
    expect(chordName(chords[2], 1, AM)).toBe("Gb");
    // A minor up 2 is B minor (sharps): F -> G, C -> D.
    expect(chordName(chords[2], 2, AM)).toBe("G");
    expect(chordName(chords[1], -2, AM)).toBe("Gm"); // G minor takes flats, still Gm
    expect(chordName(chords[0], 3, AM)).toBe("N");
    expect(keyUsesFlats(F_MAJOR)).toBe(true);
    expect(keyName(F_MAJOR, 1)).toBe("F# major");
    expect(keyName(null, 1)).toBeNull();
  });

  it("wraps around the octave both ways", () => {
    expect(chordName(seg(0, 1, 11, "maj", "B"), 1, null)).toBe("C");
    expect(chordName(seg(0, 1, 0, "min", "Cm"), -1, null)).toBe("Bm");
  });
});

describe("chords over lyric lines", () => {
  const name = (c: ChordSegment) => c.label;

  it("puts each change on the word sung when it happens, and the chord in force on the first word", () => {
    const line: LyricLine = {
      start: 3, end: 7, text: "one two three four",
      words: [{ start: 3, end: 3.5, text: "one" }, { start: 4.2, end: 4.6, text: "two" }, { start: 5, end: 5.5, text: "three" }, { start: 6.1, end: 6.8, text: "four" }],
    };
    expect(chordsOverLine(line, 7, chords, name)).toEqual([
      { text: "one", chord: "Am", start: 3, chordStart: 2 },
      { text: "two", chord: "F", start: 4.2, chordStart: 4 }, // "two" starts 0.2 s later, "one" 1 s before
      { text: "three", chord: null, start: 5 },
      { text: "four", chord: "C", start: 6.1, chordStart: 6 },
    ]);
  });

  it("spreads a line without word times by syllables, for as long as they take to sing", () => {
    // 3 + 1 + 2 + 1 syllables at 0.3 s: the words take 2.1 s from 2.0, not the 7 s up to the
    // next line (a solo follows).
    const line: LyricLine = { start: 2, end: 9, text: "remember the summer night", words: null };
    const out = chordsOverLine(line, 9, chords, name);
    expect(out.map((w) => w.text)).toEqual(["remember", "the", "summer", "night"]);
    expect(out.map((w) => Number(w.start.toFixed(2)))).toEqual([2, 2.9, 3.2, 3.8]);
    expect(out[0].chord).toBe("Am");
    expect(out[3].chord).toBe("F"); // F at 4.0, just after "night" is sung at 3.8
    // C at 6.0 comes 1.9 s after the line is sung: it is not drawn over "night".
  });

  it("does not draw a change in the gap after a line over its last word", () => {
    const line: LyricLine = { start: 1, end: 9, text: "la la", words: [{ start: 1, end: 1.5, text: "la" }, { start: 2, end: 2.5, text: "la" }] };
    expect(chordsOverLine(line, 9, chords, name).map((w) => w.chord)).toEqual([null, "Am"]);
  });

  it("counts syllables roughly", () => {
    expect(["I", "love", "river", "remember", "tonight", "dancing", "rhythm", "été"].map(syllables)).toEqual([1, 1, 2, 3, 2, 2, 1, 2]);
  });

  it("names power chords and transposes them", () => {
    expect(chordName(seg(0, 1, 4, "5", "E5"), 0, null)).toBe("E5");
    // Engine 0.5: sevenths, sheet chords and a bass note keep their suffix when transposed.
    expect(chordName({ ...seg(0, 1, 7, "7", "G7"), bass: 11 }, 3, F_MAJOR)).toBe("Bb7/D");
    expect(chordName(seg(0, 1, 9, "min7", "Am7"), 2, null)).toBe("Bm7");
    expect(chordName(seg(0, 1, 11, "hdim7", "Bm7b5"), 1, null)).toBe("Cm7b5");
    expect(chordName(seg(0, 1, 0, "maj7", "Cmaj7"), -1, null)).toBe("Bmaj7");
    expect(chordName(seg(0, 1, 4, "5", "E5"), 3, null)).toBe("G5");
  });

  it("leaves a change just before the next line to that line, not over a word sung seconds earlier", () => {
    const line: LyricLine = { start: 1, end: 3, text: "la la", words: [{ start: 1, end: 1.5, text: "la" }, { start: 2, end: 2.5, text: "la" }] };
    // F changes at 4.0 and the next line starts at 4.1: F belongs to the next line's first word.
    expect(chordsOverLine(line, 4.1, chords, name).map((w) => w.chord)).toEqual([null, "Am"]);
    // A change during the line's last word still goes on it.
    const longer: LyricLine = { ...line, words: [{ start: 1, end: 1.5, text: "la" }, { start: 3.8, end: 4.3, text: "la" }] };
    // Am changes at 2.0, half a second after the first "la" stopped: a place of its own between them.
    expect(chordsOverLine(longer, 6, chords, name).map((w) => [w.text, w.chord, w.start])).toEqual([["la", null, 1], ["", "Am", 2], ["la", "F", 3.8]]);
  });

  const at = (list: [number, string][], end = 100): ChordSegment[] =>
    list.map(([start, label], i) => seg(start, list[i + 1]?.[0] ?? end, label === "N" ? null : 0, label === "N" ? null : "maj", label));
  const placed = (words: [number, number, string][], lineEnd: number, list: [number, string][], last = false) =>
    chordsOverLine(
      { start: words[0][0], end: words[words.length - 1][1], text: words.map((w) => w[2]).join(" "), words: words.map(([start, end, text]) => ({ start, end, text })) },
      lineEnd, at(list), name, last,
    ).map((w) => [w.text, w.chord, w.start]);

  it("keeps every change over a held word or a pause, each at its own time", () => {
    const three: [number, string][] = [[0, "C"], [1, "G"], [2, "Am"]];
    const want = [["hold", "C", 0], ["", "G", 1], ["", "Am", 2], ["on", null, 3]];
    expect(placed([[0, 3, "hold"], [3, 3.5, "on"]], 5, three)).toEqual(want); // held up to the next word
    expect(placed([[0, 0.5, "hold"], [3, 3.5, "on"]], 5, three)).toEqual(want); // a pause between them
  });

  it("keeps two quick changes around one word in order: the nearest on it, the other beside it", () => {
    const words: [number, number, string][] = [[0, 0.5, "one"], [2, 2.6, "two"]];
    expect(placed(words, 5, [[0, "C"], [1.7, "G"], [1.95, "Am"]])).toEqual([["one", "C", 0], ["", "G", 1.7], ["two", "Am", 2]]);
    expect(placed(words, 5, [[0, "C"], [2.05, "G"], [2.4, "Am"]])).toEqual([["one", "C", 0], ["two", "G", 2], ["", "Am", 2.4]]);
  });

  it("keeps the chord at the line start before changes during a delayed entry", () => {
    const line = { start: 0, end: 3, text: "nu nu", words: [{ start: 0.8, end: 1.6, text: "nu" }, { start: 2, end: 3, text: "nu" }] };
    const changes = at([[0, "C"], [0.1, "G"], [1.5, "N"], [1.8, "C"]]);
    const out = chordsOverLine(line, 3, changes, name, true);
    expect(out.filter((w) => w.chord).map((w) => w.chord)).toEqual(["C", "G", "C"]);
    expect(out.filter((w) => w.text).map((w) => w.start)).toEqual([0.8, 2]);
  });

  it("retains the time of a chord handed to the next row even if it ends before the voice comes in", () => {
    const changes = at([[0, "C"], [3.8, "G"], [4.3, "Am"]]);
    const one = { start: 0, end: 4, text: "nu", words: [{ start: 0, end: 3.7, text: "nu" }] };
    const two = { start: 4, end: 5, text: "nu", words: [{ start: 4.4, end: 5, text: "nu" }] };
    const rows = [chordsOverLine(one, 4, changes, name), chordsOverLine(two, 5, changes, name, true)];
    expect(rows.map((row) => row.map((w) => [w.text, w.chord, w.chordStart ?? w.start])))
      .toEqual([[["nu", "C", 0]], [["", "G", 3.8], ["nu", "Am", 4.3]]]);
  });

  it("keeps the exact one-second cutoff on the final line and excludes anything later", () => {
    expect(placed([[1, 2, "nu"]], 2, [[1, "C"], [3, "G"], [3.001, "D"]], true))
      .toEqual([["nu", "C", 1], ["", "G", 3]]);
    // 7.162 + 1 falls just below 8.162 in floating point.
    expect(placed([[6, 7.162, "nu"]], 9, [[8.162, "G"], [8.163, "D"]]))
      .toEqual([["nu", null, 6], ["", "G", 8.162]]);
  });

  it("gives a boundary change only to the row the player selects at that time", () => {
    const lines: LyricLine[] = [
      { start: 0, end: 1, text: "ba", words: [{ start: 0, end: 1, text: "ba" }] },
      { start: 1, end: 1, text: "nu", words: null },
      { start: 1, end: 3, text: "na", words: [{ start: 1, end: 2, text: "na" }] },
    ];
    const ends = lineEnds(lines);
    const changes = at([[0, "C"], [0.999, "G"], [1, "C"], [1.001, "F"]]);
    const rows = lines.map((l, i) => chordsOverLine(l, ends[i], changes, name, i === 2));
    expect(rows.map((row) => row.flatMap((w) => w.chord ? [w.chord] : []))).toEqual([["C", "G"], [], ["C", "F"]]);
    expect(rows[1].map((w) => w.text)).toEqual(["nu"]);
  });

  it("fits older lyrics without word times to the earlier of the line end and the next start", () => {
    for (const [end, next] of [[1.137, 5], [5, 1.137]]) {
      const line = { start: 1, end, text: "nu nu nu nu", words: null };
      const words = chordsOverLine(line, next, [], name);
      expect(words.map((w) => Math.round(1000 * w.start))).toEqual([1000, 1034, 1069, 1103]);
    }
  });

  it("lets a chord from long before the line give way to a change as the line starts", () => {
    const words: [number, number, string][] = [[4, 4.5, "one"], [5, 5.5, "two"]];
    expect(placed(words, 8, [[0, "C"], [4.1, "G"]])).toEqual([["one", "G", 4], ["two", null, 5]]);
    // One that changed just before the line was left to it by the line before: both are kept.
    expect(placed(words, 8, [[3.7, "C"], [4.1, "G"]])).toEqual([["one", "C", 4], ["", "G", 4.1], ["two", null, 5]]);
  });

  it("leaves to the next line only what that line shows, and nothing after the last line", () => {
    const words: [number, number, string][] = [[0, 0.5, "one"], [2, 3.9, "two"]];
    // Two changes in the last half second: the next line (at 4.0) starts on Am; G would be lost.
    expect(placed(words, 4, [[0, "C"], [3.6, "G"], [3.8, "Am"]])).toEqual([["one", "C", 0], ["two", null, 2], ["", "G", 3.6]]);
    expect(placed(words, 4, [[0, "C"], [3.6, "G"], [3.8, "N"]])).toEqual([["one", "C", 0], ["two", null, 2], ["", "G", 3.6]]);
    expect(placed(words, 3.9, [[0, "C"], [3.6, "G"], [4.5, "F"]], true)).toEqual([["one", "C", 0], ["two", null, 2], ["", "G", 3.6], ["", "F", 4.5]]);
  });

  it("shows every change in sung time exactly once, in order, whatever the lines and chords", () => {
    let s = 7;
    const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    for (let song = 0; song < 200; song++) {
      let t = rnd();
      const lines: LyricLine[] = [];
      for (let l = 0; l < 6; l++) {
        const words = Array.from({ length: 1 + Math.floor(rnd() * 6) }, (_, i) => {
          const start = t;
          t += 0.1 + rnd() * (rnd() < 0.2 ? 3 : 0.5);
          const end = start + (t - start) * (0.3 + 0.7 * rnd());
          return { start, end, text: `w${l}.${i}` };
        });
        lines.push({ start: words[0].start, end: words[words.length - 1].end, text: words.map((w) => w.text).join(" "), words });
        t += rnd() * 0.8;
      }
      const list: [number, string][] = [];
      for (let c = lines[0].start + 0.01, i = 0; c < t; c += 0.05 + rnd() * 2, i++) list.push([c, `X${i}`]);
      const ends = lineEnds(lines);
      const all = lines.map((l, i) => chordsOverLine(l, ends[i], at(list), name, i === lines.length - 1));
      all.forEach((out, i) => {
        expect(out.filter((w) => w.text).map((w) => w.text).join(" ")).toBe(lines[i].text);
        const starts = out.map((w) => w.start);
        expect(starts).toEqual([...starts].sort((a, b) => a - b));
        const cues = out.filter((w) => w.chord);
        expect(new Set(cues.map((w) => w.chord)).size).toBe(cues.length);
        for (const w of cues) {
          const change = list[Number(w.chord!.slice(1))][0];
          expect(w.chordStart ?? w.start).toBe(change);
          expect(Math.abs(w.start - change) <= 0.6 || w.start === lines[i].start).toBe(true);
        }
      });
      const shown = new Set(all.flat().map((w) => w.chord));
      // Only the band's turn (over 1 s after the last word, still the documented rule) may be left out.
      const sung = ([c]: [number, string]) => c <= lines.filter((l) => l.start <= c).at(-1)!.end + 1;
      expect(list.filter((c) => sung(c) && !shown.has(c[1]))).toEqual([]);
      // In order through the song; a chord in force may be repeated on a new line, never go back.
      const order = all.flat().flatMap((w) => (w.chord ? [Number(w.chord.slice(1))] : []));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
  });

  it("works with no chords and ends lines at the next one", () => {
    const lines: LyricLine[] = [{ start: 0, end: 1, text: "a", words: null }, { start: 3, end: 4, text: "b", words: null }];
    expect(chordsOverLine(lines[0], 3, [], name)).toEqual([{ text: "a", chord: null, start: 0 }]);
    expect(lineEnds(lines)).toEqual([3, 4]);
  });

  it("keeps each eligible millisecond cue once on its own row, even at the gap cutoff", () => {
    // Use integer milliseconds for the expected rows. Put a real change on each
    // line start so there is no carried chord to count as a second change.
    let seed = 990412;
    const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let trial = 0; trial < 500; trial++) {
      let t = rnd(11555);
      const times = new Set<number>();
      const lines: LyricLine[] = [];
      for (let i = 0; i < 3; i++) {
        const start = t;
        let a = t + rnd(1001);
        const words = Array.from({ length: 1 + rnd(5) }, () => {
          const b = a + 50 + rnd(1500);
          const word = { start: a / 1000, end: b / 1000, text: "da" };
          a = b + rnd(740);
          return word;
        });
        const end = Math.round(words.at(-1)!.end * 1000);
        lines.push({ start: start / 1000, end: end / 1000, text: words.map((w) => w.text).join(" "), words });
        t = end + 1 + rnd(2600);
        times.add(start);
        for (let c = start + 1 + rnd(640); c < t; c += 1 + rnd(600)) times.add(c);
        if (i === 2 || t > end + 1001) times.add(end + 1000).add(end + 1001);
      }
      const sorted = [...times].sort((a, b) => a - b);
      const changes = at(sorted.map((ms) => [ms / 1000, String(ms)]));
      const ends = lineEnds(lines);
      lines.forEach((line, i) => {
        const row = chordsOverLine(line, ends[i], changes, name, i === 2);
        const wanted = sorted.filter((ms) => ms >= Math.round(line.start * 1000) && ms <= Math.round(line.end * 1000) + 1000
          && (i === 2 || ms < Math.round(ends[i] * 1000)));
        expect(row.filter((w) => w.chord).map((w) => [w.chord, w.chordStart ?? w.start]))
          .toEqual(wanted.map((ms) => [String(ms), ms / 1000]));
      });
    }
  });
});

describe("a strip that follows the playhead", () => {
  it("scrolls the music under a fixed playhead", () => {
    const v = stripView(10, 100, 800, 200, false);
    expect(v.playheadX).toBe(200);
    expect(v.shift).toBe(800); // the note at 10 s (x = 1000) is drawn at 1000 - 800 = 200
    expect(v.from).toBeLessThanOrEqual(8);
    expect(v.to).toBeGreaterThanOrEqual(16);
    expect(timeAtX(200, v, 100)).toBeCloseTo(10);
  });

  it("turns pages with reduced motion, keeping a little of the last page", () => {
    // 8 s on screen: pages advance by 7 s and keep the last second of the page before.
    const a = stripView(3, 100, 800, 200, true);
    expect(a.shift).toBe(0);
    expect(a.playheadX).toBe(300);
    const b = stripView(7.5, 100, 800, 200, true);
    expect(b.shift).toBe(600); // page 1 starts at 7 - 1 = 6 s
    expect(b.playheadX).toBeCloseTo(150);
    // The playhead never leaves the page.
    for (let t = 0; t < 60; t += 0.37) {
      const v = stripView(t, 100, 800, 200, true);
      expect(v.playheadX).toBeGreaterThanOrEqual(0);
      expect(v.playheadX).toBeLessThanOrEqual(800);
    }
  });
});

describe("the tab as text", () => {
  const tab: TabResult = {
    schema_version: 1, kind: "tab", part: "guitar", stem: "guitar", draft: true,
    instrument: { name: "guitar", tuning: [40, 45, 50, 55, 59, 64], string_names: ["E", "A", "D", "G", "B", "e"], frets: 22, tuning_name: "standard" },
    notes: [
      { start: 0.5, end: 1, midi: 45, string: 1, fret: 0, velocity: 1 },
      { start: 1.0, end: 1.5, midi: 57, string: 3, fret: 2, velocity: 1 },
      { start: 1.01, end: 1.5, midi: 64, string: 5, fret: 0, velocity: 1 },
      { start: 1.5, end: 2, midi: 62, string: 2, fret: 12, velocity: 1 },
    ],
    beats: [], tempo_bpm: null, duration_s: 2, stats: { notes: 4, dropped: 0, highest_fret: 12 },
  };

  it("writes one line per string, highest first, notes starting together in one column", () => {
    const text = tabAsText(tab);
    expect(text).toContain("A draft");
    const block = text.split("0:00\n")[1].trim().split("\n");
    expect(block).toEqual([
      "e|---0----|",
      "B|--------|",
      "G|---2----|",
      "D|-----12-|",
      "A|-0------|",
      "E|--------|",
    ]);
  });
});

describe("sections", () => {
  const result = (confident = true): SectionsResult => ({
    schema_version: 1,
    kind: "sections",
    basis: "lyrics",
    confident,
    sections: [
      { start: 0, end: 8, label: "Intro" },
      { start: 8, end: 16, label: "Verse" },
      { start: 16, end: 24, label: "Chorus" },
      { start: 24, end: 32, label: "Verse" },
      { start: 32, end: 40, label: "Chorus" },
    ],
  });

  it("numbers the verses, not the chorus, and shows nothing when unsure", () => {
    expect(namedSections(result()).map((s) => s.name)).toEqual(["Intro", "Verse 1", "Chorus", "Verse 2", "Chorus"]);
    expect(namedSections(result(false))).toEqual([]);
    expect(namedSections(null)).toEqual([]);
  });

  it("names the line each section opens, and finds the one playing", () => {
    const named = namedSections(result());
    const lines = [8.1, 10, 16.05, 18, 24.2, 32.1].map((start) => ({ start, end: start + 1, text: "x", words: null }));
    expect(sectionOpenedBy(lines, named)).toEqual(["Verse 1", null, "Chorus", null, "Verse 2", "Chorus"]);
    expect(sectionAt(named, 17)).toBe(2);
    expect(sectionAt(named, 50)).toBe(-1);
  });
});

describe("chordKeyTarget", () => {
  const chords = [
    { start: 0, label: "N" },
    { start: 2, label: "Am" },
    { start: 4, label: "F" },
    { start: 6, label: "N" },
    { start: 8, label: "C" },
  ];
  it("goes chord by chord from the one playing, over the stretches with no chord", () => {
    expect(chordKeyTarget(chords, 4.5, "ArrowRight")).toBe(4);
    expect(chordKeyTarget(chords, 4.5, "ArrowLeft")).toBe(1);
    expect(chordKeyTarget(chords, 6.5, "ArrowLeft")).toBe(1); // in a gap: the chord before it is "playing"
    expect(chordKeyTarget(chords, 6.5, "ArrowRight")).toBe(4);
    expect(chordKeyTarget(chords, 0.5, "ArrowRight")).toBe(1); // before the first chord
  });
  it("stops at the ends, and Home and End go there", () => {
    expect(chordKeyTarget(chords, 9, "ArrowRight")).toBe(4);
    expect(chordKeyTarget(chords, 2, "ArrowLeft")).toBe(1);
    expect(chordKeyTarget(chords, 5, "Home")).toBe(1);
    expect(chordKeyTarget(chords, 0, "End")).toBe(4);
  });
  it("leaves other keys alone, and does nothing without chords", () => {
    expect(chordKeyTarget(chords, 3, "Enter")).toBeNull();
    expect(chordKeyTarget([{ start: 0, label: "N" }], 3, "ArrowRight")).toBeNull();
  });
});
