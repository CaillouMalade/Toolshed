import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sampleResult } from "../test/fixtures";
import { DescriptionPanel } from "./DescriptionPanel";
import { Icon } from "./Icon";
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
    expect(renderToStaticMarkup(<ProgressBar fraction={-1} label="x" />)).toContain("width:0%");
  });

  it("says each stage's state in words, not by icon and colour alone", () => {
    const html = renderToStaticMarkup(
      <ProgressPanel inputPath="C:\a\song.mp4" progress={{ stage: "separate", percent: 40, message: "chunk 2/4", stages: ["decode", "load_model", "separate"], durationS: null }} onCancel={() => {}} cancelling={false} stderrTail={[]} />,
    );
    expect(html).toContain("Processing <span class=\"filename\">song.mp4</span>");
    expect(html).toMatch(/<li class="stage stage-done"><svg[^>]*>.*?<\/svg><span class="stage-label">Reading the audio<\/span><span class="visually-hidden">, done<\/span>/);
    expect(html).toMatch(/<li class="stage stage-active" aria-current="step">.*?Separating parts<\/span><span class="visually-hidden">, in progress<\/span>/);
    expect(html).toContain(", not started</span>");
    // The detail is shown; only the stage is announced, so a screen reader is not told every
    // piece ("2 of 4 pieces") nor the percentage beside the bar.
    expect(html).toContain('<p class="progress-message"><strong>Separating parts</strong> - 2 of 4 pieces</p>');
    expect(html).toContain('<p class="visually-hidden" role="status" data-testid="stage-announce">Separating parts</p>');
    expect(html.match(/role="status"/g)).toHaveLength(1);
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
});

describe("description panel", () => {
  const html = renderToStaticMarkup(<DescriptionPanel result={sampleResult()} />);

  it("gives each part its wash and says in words where it plays", () => {
    expect(html).toContain('<li class="part" style="--wash:var(--stem-bass);--hatch:var(--stem-bass-hatch)">');
    expect(html).toContain('role="img" aria-label="Drums active 0:00–1:35, 1:41–3:03"');
    expect(html).toContain('<li class="part part-absent" style="--wash:var(--stem-piano);--hatch:var(--stem-piano-hatch)">');
    expect(html).toContain("not detected");
  });

  it("lists every section of a part behind a +N more button, not only in a tooltip", () => {
    const result = sampleResult();
    const ranges: [number, number][] = Array.from({ length: 12 }, (_, i) => [i * 15, i * 15 + 10]);
    result.stems[0] = { ...result.stems[0], active_ranges: ranges };
    const many = renderToStaticMarkup(<DescriptionPanel result={result} />);
    // One section and the button: two were cut off by the button at the panel's usual width.
    expect(many).toContain('<span class="part-ranges-text">0:00–0:10</span>');
    expect(many).toMatch(/<button type="button" class="link part-more" aria-expanded="false" aria-controls="([^"]+)">\+11 more<span class="visually-hidden"> sections of the drums<\/span><\/button>/);
    const id = many.match(/aria-controls="([^"]+)"/)![1];
    expect(many).toContain(`<span id="${id}" class="part-all" hidden="">0:00–0:10, 0:15–0:25, 0:30–0:40`);
    expect(many).toContain("2:45–2:55</span>");
    expect(many).not.toContain('class="part-ranges" title=');
    // Two sections fit without a button.
    result.stems[0] = { ...result.stems[0], active_ranges: ranges.slice(0, 2) };
    const two = renderToStaticMarkup(<DescriptionPanel result={result} />);
    expect(two).toContain('<span class="part-ranges-text">0:00–0:10, 0:15–0:25</span>');
    expect(two).not.toContain("part-more");
    // The timeline reads every section out, however many there are.
    expect(many).toContain("Drums active 0:00–0:10, 0:15–0:25, 0:30–0:40, 0:45–0:55, 1:00–1:10, 1:15–1:25, 1:30–1:40, 1:45–1:55, 2:00–2:10, 2:15–2:25, 2:30–2:40, 2:45–2:55\"");
    // Two sections or fewer: no button.
    expect(html).not.toContain("part-more");
  });

  it("opens on pills: key, tempo, length, then the parts in the track and the ones it lacks", () => {
    const top = html.slice(0, html.indexOf("<details"));
    expect(top).toMatch(/<li class="pill"><span class="pill-label">Key<\/span> A minor/);
    expect(top).toContain('<li class="pill"><span class="pill-label">Tempo</span> 120 BPM</li>');
    expect(top).toContain('<span class="pill-label">Length</span> 3:03</li>');
    expect(top).toMatch(/<li class="pill part-pill" style="--wash:var\(--stem-bass\)[^"]*">Bass <span class="pill-label">\d+%<\/span><\/li>/);
    expect(top).toContain('<li class="pill part-pill part-pill-absent">No piano</li>');
    // The engine's sentence and the numbers wait behind Details, closed.
    expect(top).not.toContain(sampleResult().description.summary);
    expect(html).toMatch(/<details class="description-details"><summary>Details<\/summary><p class="summary">/);
  });

  it("says a key or a tempo was not found rather than guessing, and how sure the key is", () => {
    const r = sampleResult();
    r.description = { ...r.description, key: null, tempo_bpm: null };
    const none = renderToStaticMarkup(<DescriptionPanel result={r} />);
    expect(none).toContain('<li class="pill pill-missing"><span class="pill-label">Key</span> not found<span class="pill-label">(no pitched notes)</span></li>');
    expect(none).toContain('<span class="pill-label">Tempo</span> not found<span class="pill-label">(too few beats)</span>');
    const unsure = sampleResult();
    unsure.description = { ...unsure.description, key: { ...unsure.description.key!, confidence: 0.05 } };
    expect(renderToStaticMarkup(<DescriptionPanel result={unsure} />)).toContain("A minor<span class=\"pill-label\">(probably)</span>");
  });

  it("sets the technical details apart from the musical facts", () => {
    expect(html.match(/class="fact fact-minor"/g)).toHaveLength(2);
    expect(html).toMatch(/<div class="fact"><dt>Tempo<\/dt><dd>120 BPM<\/dd>/);
  });
});
