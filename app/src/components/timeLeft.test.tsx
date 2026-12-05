import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TimeLeft } from "./ProgressPanel";

describe("the time left while a track is separated", () => {
  const start = 1_000_000;
  it("counts the estimate down before the separation can tell its pace", () => {
    const html = renderToStaticMarkup(<TimeLeft seconds={60} since={start} pace={null} durationS={40} now={start + 10_000} />);
    expect(html).toContain("About 50 s left");
    expect(html).toContain("earlier runs: about 1 min in all");
  });

  it("follows the separation's own pace once it is far enough in, slower or faster than estimated", () => {
    // Estimated 20 s in all; the separation is 30 % done after 15 s: it is slow (a busy graphics card).
    const slow = renderToStaticMarkup(
      <TimeLeft seconds={20} since={start} pace={{ fraction: 0.3, since: start + 2_000 }} durationS={40} now={start + 17_000} />,
    );
    expect(slow).toContain("About 35 s left");
    expect(slow).toContain("pace so far");
    expect(slow).not.toContain("taking longer");
  });
});
