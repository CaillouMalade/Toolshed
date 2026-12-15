import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sampleResult } from "../test/fixtures";
import { DescriptionPanel } from "./DescriptionPanel";
import { isCrisp, THEMES } from "../design/theme";
import { Icon, wobbledIcon } from "./Icon";
import { Modal } from "./Modal";
import { Notice } from "./Panels";
import { LoadingPanel, ProgressBar, ProgressPanel } from "./ProgressPanel";

describe("dialog", () => {
  const dialog = (canClose?: boolean) =>
    renderToStaticMarkup(
      <Modal titleId="t" closeLabel="Close settings" className="settings-panel" onClose={() => {}} canClose={canClose}>
        <h2 id="t">Settings</h2>
      </Modal>,
    );

  it("is a native dialog named by its title, with a named close button", () => {
    const html = dialog();
    expect(html).toMatch(/^<dialog class="sketch dialog settings-panel" aria-labelledby="t">/);
    expect(html).toContain('aria-label="Close settings"');
    expect(html).toContain('<h2 id="t">Settings</h2>');
    // The drawn cross is decoration: the button's name is its label.
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("cannot be closed from its corner while something must not be interrupted", () => {
    expect(dialog(false)).toMatch(/<button[^>]*aria-label="Close settings"[^>]*disabled=""/);
    expect(dialog(true)).not.toContain("disabled");
  });
});

describe("progress", () => {
  it("draws a named progress bar and keeps the value between 0 and 100", () => {
    expect(renderToStaticMarkup(<ProgressBar fraction={0.424} label="Export progress" />)).toMatch(
      /role="progressbar" aria-label="Export progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="42"/,
    );
    expect(renderToStaticMarkup(<ProgressBar fraction={3} label="x" />)).toContain('aria-valuenow="100"');
    // The done part is a clip on the full-width fill (v0.4), never below 0 %.
    expect(renderToStaticMarkup(<ProgressBar fraction={-1} label="x" />)).toContain("--pct:0%");
    expect(renderToStaticMarkup(<ProgressBar fraction={0.5} label="x" />)).toContain("--pct:50%");
  });

  it("says each stage's state in words, not by icon and colour alone", () => {
    const html = renderToStaticMarkup(
      <ProgressPanel inputPath="C:\a\song.mp4" progress={{ stage: "separate", percent: 40, message: "chunk 2/4", stages: ["decode", "load_model", "separate"], durationS: null }} onCancel={() => {}} cancelling={false} />,
    );
    expect(html).toContain("Processing <span class=\"filename\">song.mp4</span>");
    expect(html).toMatch(/<li class="stage stage-done"><svg[^>]*>.*?<\/svg><span class="stage-label">Reading the audio<\/span><span class="visually-hidden">, done<\/span>/);
    expect(html).toMatch(/<li class="stage stage-active" aria-current="step">.*?Separating parts<\/span><span class="visually-hidden">, in progress<\/span>/);
    expect(html).toContain(", not started</span>");
    // The detail is shown; only the stage is announced, so a screen reader is not told every
    // piece ("2 of 4 pieces") nor the percentage beside the bar.
    expect(html).toContain('<p class="progress-message"><strong>Separating parts</strong> - 2 of 4 pieces</p>');
    expect(html).toContain('<p class="visually-hidden" role="status" data-testid="stage-announce">Separating parts</p>');
    expect(html.match(/role="status"/g)).toHaveLength(1);    // The engine's raw output is kept in the activity log (Settings), never shown here.
    expect(html).not.toContain("Engine log");
    expect(html).not.toContain("<details");
  });

  it("counts the parts while they load into the mixer", () => {
    const html = renderToStaticMarkup(<LoadingPanel loaded={2} total={6} />);
    expect(html).toContain('aria-valuenow="33"');
    expect(html).toContain("Decoded 2 of 6 parts…");
    expect(renderToStaticMarkup(<LoadingPanel loaded={0} total={0} />)).toContain('aria-valuenow="0"');
  });
});

describe("notices and icons", () => {
  it("pairs every tone with an icon and announces only when asked to", () => {
    const quiet = renderToStaticMarkup(<Notice tone="warning">Careful</Notice>);
    expect(quiet).toMatch(/^<p class="notice notice-warning"><svg/);
    expect(quiet).not.toContain("role=");
    expect(renderToStaticMarkup(<Notice tone="danger" role="alert" testId="x">No</Notice>)).toMatch(/^<p class="notice notice-danger" role="alert" data-testid="x">/);
  });

  it("draws icons as decoration: hidden from screen readers, never a tab stop, coloured by the stylesheet", () => {
    const html = renderToStaticMarkup(<Icon name="play" />);
    expect(html).toMatch(/^<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">/);
    // No colour in the markup: .icon strokes with currentColor, so an icon follows its text.
    expect(html).not.toMatch(/stroke=|fill=/);
  });

  it("draws icons exact in the crisp themes, wobbled by the pencil in Pastel Hand-Drawn and Sienna Grit (themes-polish)", () => {
    const svg = (body: unknown) => renderToStaticMarkup(<svg>{body as never}</svg>);
    const exact = svg(wobbledIcon("play", 22, true));
    expect(exact).toContain('d="M8.5 5.2 C 12 7.2, 15.5 9.6, 19 12 C 15.5 14.6, 12 16.8, 8.3 18.9 Z"');
    expect(svg(wobbledIcon("play", 22))).not.toBe(exact);
    expect(THEMES.filter((t) => isCrisp(t.id)).map((t) => t.id)).toEqual(["glass", "analog-digital", "ultramarine", "tube-amp", "caldera-glacier", "hearth"]);
  });
});

describe("description panel", () => {
  const html = renderToStaticMarkup(<DescriptionPanel result={sampleResult()} />);

  it("opens on pills: key, tempo, length and the model, then the parts in the track, loudest first", () => {
    expect(html).toMatch(/<li class="pill" data-testid="pill-key"><span class="pill-label">Key<\/span> A minor/);
    expect(html).toContain('<li class="pill" data-testid="pill-tempo"><span class="pill-label">Tempo</span> 120 BPM</li>');
    expect(html).toContain('<span class="pill-label">Length</span> 3:03</li>');
    expect(html).toMatch(/data-testid="pill-model"[^>]*><span class="pill-label">Model<\/span> /);
    // Plain coloured pills, no percentages, and no pill for a part the track lacks.
    expect(html).toMatch(/<li class="pill part-pill" style="--wash:var\(--stem-bass\)[^"]*">Bass<\/li>/);
    expect(html).not.toMatch(/part-pill[^<]*<span class="pill-label">\d+%/);
    expect(html).not.toContain("No piano");
    const order = [...html.matchAll(/class="pill part-pill"[^>]*>([A-Za-z]+)</g)].map((m) => m[1]);
    const shares = Object.fromEntries(sampleResult().stems.map((st) => [st.name, st.energy_share]));
    const byShare = sampleResult().stems.filter((st) => st.present).sort((x, y) => y.energy_share - x.energy_share).map((st) => st.name);
    expect(order.map((o) => o.toLowerCase())).toEqual(byShare);
    expect(Object.keys(shares).length).toBeGreaterThan(0);
  });

  it("says the time signature after the tempo, Time unclear when the engine could not tell, nothing for older runs", () => {
    const with4 = sampleResult();
    with4.description = { ...with4.description, meter: { beats_per_bar: 4, label: "4/4", confidence: 0.8, first_downbeat_s: 0.5 } };
    const html4 = renderToStaticMarkup(<DescriptionPanel result={with4} />);
    expect(html4).toContain('<li class="pill" data-testid="pill-time"><span class="pill-label">Time</span> 4/4</li>');
    expect(html4.indexOf("pill-tempo")).toBeLessThan(html4.indexOf("pill-time"));
    expect(html4.indexOf("pill-time")).toBeLessThan(html4.indexOf("pill-length"));
    const unclear = sampleResult();
    unclear.description = { ...unclear.description, meter: null };
    expect(renderToStaticMarkup(<DescriptionPanel result={unclear} />)).toContain(
      '<li class="pill pill-missing" data-testid="pill-time"><span class="pill-label">Time</span> unclear</li>',
    );
    // Not analysed (before engine 0.3.2), or no beat to count: no pill at all.
    expect(html).not.toContain("pill-time");
    const noBeat = sampleResult();
    noBeat.description = { ...noBeat.description, meter: null, tempo_bpm: null };
    expect(renderToStaticMarkup(<DescriptionPanel result={noBeat} />)).not.toContain("pill-time");
  });

  it("labels the part pills Instruments detected, which names the list for screen readers", () => {
    expect(html).toContain('<p class="pills-title" id="parts-title">Instruments detected</p><ul class="pills part-pills" aria-labelledby="parts-title">');
  });

  it("has no Details drawer any more", () => {
    expect(html).not.toContain("<details");
    expect(html).not.toContain(sampleResult().description.summary);
    expect(html).not.toContain("LUFS");
  });

  it("says Key unclear rather than an error, or takes the chords' key and says so; how sure the key is", () => {
    const r = sampleResult();
    r.description = { ...r.description, key: null, tempo_bpm: null };
    const none = renderToStaticMarkup(<DescriptionPanel result={r} />);
    expect(none).toContain('<li class="pill pill-missing" data-testid="pill-key"><span class="pill-label">Key</span> unclear</li>');
    expect(none).not.toContain("not found<span class=\"pill-label\">(no pitched notes)");
    expect(none).toContain('<span class="pill-label">Tempo</span> not found<span class="pill-label">(too few beats)</span>');
    const fromChords = renderToStaticMarkup(<DescriptionPanel result={r} chordsKey={{ tonic: "E", mode: "minor", label: "E minor" }} />);
    expect(fromChords).toContain('<li class="pill" data-testid="pill-key"><span class="pill-label">Key</span> E minor<span class="pill-label">(from the chords)</span></li>');
    const unsure = sampleResult();
    unsure.description = { ...unsure.description, key: { ...unsure.description.key!, confidence: 0.05 } };
    expect(renderToStaticMarkup(<DescriptionPanel result={unsure} />)).toContain("A minor<span class=\"pill-label\">(probably)</span>");
  });
});
