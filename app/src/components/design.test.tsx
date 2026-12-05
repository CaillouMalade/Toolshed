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
    expect(html).toMatch(/<li class="stage stage-done"><svg[^>]*>.*?<\/svg><span class="stage-label">Decoding audio<\/span><span class="visually-hidden">, done<\/span>/);
    expect(html).toMatch(/<li class="stage stage-active" aria-current="step">.*?Separating parts<\/span><span class="visually-hidden">, in progress<\/span>/);
    expect(html).toContain(", not started</span>");
    // The message is announced; the percentage beside the bar is not repeated to a screen reader on every tick.
    expect(html).toContain('<p class="progress-message" role="status"><strong>Separating parts</strong> - chunk 2/4</p>');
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

  it("sets the technical details apart from the musical facts", () => {
    expect(html.match(/class="fact fact-minor"/g)).toHaveLength(2);
    expect(html).toMatch(/<div class="fact"><dt>Tempo<\/dt><dd>120 BPM<\/dd>/);
  });
});
