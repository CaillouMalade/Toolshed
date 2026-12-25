import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Library } from "../contract";
import { libraryEntry } from "../test/linkFixtures";
import { LibraryPanel, type LibraryState } from "./Library";

const noop = () => {};
const remove = async () => {};
const ready = (over: Partial<Library> = {}): LibraryState => ({
  status: "ready",
  library: {
    entries: [
      libraryEntry(),
      libraryEntry({
        id: "20261201-090000-take_five",
        run_dir: "C:/runs/20261201-090000-take_five",
        title: "take five",
        artist: null,
        is_link: false,
        input: "C:/Music/take five.wav",
        source_url: null,
        site: null,
        thumbnail_data: null,
        tempo_bpm: null,
        key: null,
        bytes: 1_200_000_000,
      }),
    ],
    unfinished: [],
    total_bytes: 1_680_000_000,
    dir: "C:/runs",
    ...over,
  },
});
const render = (state: LibraryState, filter = "", openRunDir: string | null = null) =>
  renderToStaticMarkup(<LibraryPanel state={state} filter={filter} openRunDir={openRunDir} onOpen={noop} onDelete={remove} />);

describe("LibraryPanel", () => {
  it("lists every track with what a musician looks for, and how much room it takes", () => {
    const html = render(ready());
    expect(html).toContain("Your library");
    expect(html).toContain("2 tracks · 1.7 GB on this computer");
    expect(html).toContain("Paper Lanterns · 3:34 · 120 BPM · A minor");
    expect(html).toMatch(/Separated .*2026 with BS-RoFormer SW · 480 MB/);
    // A file has no picture: its icon instead, and no image the page would have to load.
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toContain("library-file");
  });

  it("gives every Open and Delete button the track's name", () => {
    const html = render(ready());
    expect(html).toContain('aria-label="Open Sea Glass"');
    expect(html).toContain('aria-label="Delete Sea Glass"');
    expect(html).toContain('aria-label="Delete take five"');
  });

  it("marks the track in the mixer as such, without a way to delete it from under the player", () => {
    const html = render(ready(), "", "C:/runs/20261203-100000-Sea_Glass");
    expect(html).toContain(">In the mixer<");
    expect(html).not.toContain("Open now");
    expect(html).not.toContain('aria-label="Delete Sea Glass"');
    expect(html).toContain('aria-label="Delete take five"');
  });

  it("narrows the list to the words in the field and says how many match", () => {
    const html = render(ready(), "take");
    expect(html).toContain("1 of 2 match “take”.");
    expect(html).not.toContain("Sea Glass");
    const none = render(ready(), "zzz");
    expect(none).toContain("No track in your library matches “zzz”.");
    expect(none).not.toContain("library-list");
    // The count's live region is in the page even when there is nothing to say.
    expect(render(ready())).toMatch(/<p class="hint library-filter-count" role="status"><\/p>/);
  });

  it("says only that it is empty when it is (v0.4.1: no line on what it is for)", () => {
    const html = render(ready({ entries: [], total_bytes: 0 }));
    expect(html).toContain('<p class="library-empty">Nothing here yet.</p>');
    expect(html).not.toContain("on this computer");
  });

  it("offers to remove what unfinished runs left behind", () => {
    const html = render(ready({ unfinished: [{ id: "20261204-100000-half", bytes: 340_000_000 }] }));
    expect(html).toContain("1 run that did not finish takes 340 MB.");
    expect(html).toContain("Remove the unfinished run<");
    const two = render(ready({ unfinished: [{ id: "a", bytes: 1 }, { id: "b", bytes: 2 }] }));
    expect(two).toContain("2 runs that did not finish take");
    expect(two).toContain("Remove the unfinished runs<");
  });

  it("keeps a finished track that cannot be opened out of the unfinished runs", () => {
    const html = render(ready({ damaged: [{ id: "20261201-100000-x", title: "Old Tune", bytes: 340_000_000 }] }));
    expect(html).toContain("“Old Tune” cannot be opened");
    expect(html).toContain('aria-label="Delete Old Tune, 20261201-100000-x"');
    expect(html).not.toContain("did not finish");
  });

  it("tells two tracks of the same name apart by the time they were separated, in their names too", () => {
    const again = libraryEntry({ id: "20261204-153000-Sea_Glass", run_dir: "C:/runs/20261204-153000-Sea_Glass", created_utc: "2026-12-04T15:30:00Z" });
    const html = render(ready({ entries: [again, libraryEntry()] }));
    const labels = [...html.matchAll(/aria-label="(Delete Sea Glass[^"]*)"/g)].map((m) => m[1]);
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
    expect(labels[0]).toMatch(/^Delete Sea Glass, separated .*2026.*\d{1,2}:\d{2}/);
    // A title seen once keeps the plain date.
    expect(render(ready())).toContain('aria-label="Delete Sea Glass"');
  });

  it("says why a track could not be opened, inside the library where the click was", () => {
    const html = renderToStaticMarkup(
      <LibraryPanel state={ready()} filter="" openRunDir={null} onOpen={noop} onDelete={remove} problem="“Sea Glass” could not be opened: gone" />,
    );
    expect(html).toMatch(/role="alert"[^>]*>.*could not be opened: gone/);
  });

  it("shows nothing while loading and the reason when the library cannot be read", () => {
    expect(render({ status: "loading" })).toBe("");
    expect(render({ status: "error", message: "access denied" })).toContain("The library could not be read: access denied");
  });
});
