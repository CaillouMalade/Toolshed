import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProgressPanel } from "./ProgressPanel";

describe("the progress line", () => {
  const panel = (stage: string, message: string) =>
    renderToStaticMarkup(
      <ProgressPanel inputPath="song.wav" progress={{ stage, percent: 5, message, stages: ["decode", "load_model", "separate"], durationS: null }} onCancel={() => {}} cancelling={false} />,
    );

  it("does not name the stage twice when the message is the stage's own name", () => {
    const html = panel("load_model", "Loading the model");
    expect(html).toContain("<strong>Loading the model</strong>");
    expect(html).not.toContain("Loading the model - Loading the model");
  });

  it("keeps a message that says more", () => {
    expect(panel("separate", "chunk 2/4")).toContain("<strong>Separating parts</strong> - 2 of 4 pieces");
  });
});
