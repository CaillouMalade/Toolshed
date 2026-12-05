// Invented link lookups shaped like the engine's `resolve --json` answers (engine/CONTRACT.md, "Links").
// Artists and titles are made up; the URLs point nowhere real.

import type { LibraryEntry, MatchCandidate, ResolvedCollection, ResolvedTrack, SearchResults } from "../contract";

export function candidate(over: Partial<MatchCandidate> = {}): MatchCandidate {
  return {
    url: "https://www.youtube.com/watch?v=mockTopic01",
    title: "Sea Glass",
    channel: "Paper Lanterns - Topic",
    duration_s: 214,
    thumbnail_data: "data:image/svg+xml;base64,PHN2Zy8+",
    score: 98.2,
    confidence: "high",
    duration_diff_s: 0,
    reasons: ["same title", "same artist", "same length"],
    warnings: [],
    ...over,
  };
}

export function deezerTrack(): ResolvedTrack {
  const best = candidate();
  return {
    schema_version: 1,
    ok: true,
    kind: "track",
    input_url: "https://www.deezer.com/track/9000001",
    source: { site: "deezer", name: "Deezer" },
    title: "Sea Glass",
    artist: "Paper Lanterns",
    duration_s: 214,
    thumbnail_data: "data:image/svg+xml;base64,PHN2Zy8+",
    page_url: best.url,
    deezer: { id: 9000001, title: "Sea Glass", artist: "Paper Lanterns", album: "Low Tide", duration_s: 214, isrc: "XX0000000001", link: "https://www.deezer.com/track/9000001" },
    match: {
      site: "youtube",
      query: "Paper Lanterns - Sea Glass",
      best,
      alternatives: [
        candidate({ url: "https://www.youtube.com/watch?v=mockLive02", title: "Sea Glass (Live)", channel: "Paper Lanterns", duration_s: 251, score: 31.5, confidence: "low", duration_diff_s: 37, reasons: ["same title"], warnings: ["live version", "length differs by 0:37"] }),
        candidate({ url: "https://www.youtube.com/watch?v=mockVideo03", title: "Paper Lanterns - Sea Glass (Official Video)", channel: "Paper Lanterns", duration_s: 220, score: 80.1, confidence: "medium", duration_diff_s: 6, warnings: ["6 s longer"] }),
      ],
    },
    fetcher: { name: "yt-dlp", version: "2026.11.23" },
  };
}

export function youtubeTrack(): ResolvedTrack {
  return {
    schema_version: 1,
    ok: true,
    kind: "track",
    input_url: "https://youtu.be/mockNight1",
    source: { site: "youtube", name: "YouTube" },
    title: "Night Drive",
    artist: "Kite Harbour",
    duration_s: 187,
    thumbnail_data: null,
    page_url: "https://www.youtube.com/watch?v=mockNight1",
  };
}

export function deezerAlbum(): ResolvedCollection {
  return {
    schema_version: 1,
    ok: true,
    kind: "choose_track",
    input_url: "https://www.deezer.com/album/9000",
    source: { site: "deezer", name: "Deezer" },
    collection: {
      type: "album",
      title: "Low Tide",
      artist: "Paper Lanterns",
      page_url: "https://www.deezer.com/album/9000",
      total: 3,
      tracks: [
        { index: 0, title: "Sea Glass", artist: "Paper Lanterns", duration_s: 214, url: "https://www.deezer.com/track/9000001" },
        { index: 1, title: "Harbour Lights", artist: "Paper Lanterns", duration_s: 198, url: "https://www.deezer.com/track/9000002" },
        { index: 2, title: "Driftwood", artist: "Guest Singer", duration_s: 240, url: "https://www.deezer.com/track/9000003" },
      ],
    },
  };
}

export function searchResults(query = "sea glass", n = 3): SearchResults {
  const titles = ["Sea Glass", "Sea Glass (Live)", "Paper Boats", "Low Tide", "Lantern Song"];
  return {
    schema_version: 1,
    ok: true,
    kind: "search",
    query,
    source: { site: "deezer", name: "Deezer" },
    total: n === 0 ? 0 : 40,
    results: titles.slice(0, n).map((title, i) => ({
      index: i,
      title,
      artist: "Paper Lanterns",
      album: "Low Tide",
      duration_s: 200 + i,
      url: `https://www.deezer.com/track/910000${i}`,
      thumbnail_data: "data:image/svg+xml;base64,PHN2Zy8+",
    })),
  };
}

export function libraryEntry(over: Partial<LibraryEntry> = {}): LibraryEntry {
  return {
    id: "20261203-100000-Sea_Glass",
    run_dir: "C:/runs/20261203-100000-Sea_Glass",
    created_utc: "2026-12-03T10:00:00Z",
    title: "Sea Glass",
    artist: "Paper Lanterns",
    input: "https://www.youtube.com/watch?v=mockTopic01",
    is_link: true,
    source_url: "https://www.deezer.com/track/9000001",
    site: "Deezer",
    thumbnail_data: "data:image/svg+xml;base64,PHN2Zy8+",
    duration_s: 214,
    tempo_bpm: 119.6,
    key: "A minor",
    model: "bs_roformer_sw",
    device: "cuda",
    timings: { decode_s: 1.2, separate_s: 51.3, total_s: 60.1 },
    edits: 0,
    parts: ["drums", "bass", "vocals"],
    bytes: 480_000_000,
    ...over,
  };
}
