import { renderToStaticMarkup } from "react-dom/server";
import { fixedPlayhead } from "../playhead";
import { describe, expect, it } from "vitest";
import { reducer, initialState, type Action, type AppState, type ReworkState } from "../state";
import { sampleResult } from "../test/fixtures";
import { sampleModels } from "../test/modelFixtures";
import type { Player } from "../usePlayer";
import { wholeTrackModels } from "./AnotherModel";
import { FixPanel, reworkAnnouncement, type FixContext } from "./FixPanel";
import { Mixer } from "./Mixer";
import type { ModelsState } from "./Panels";

function ready(actions: Action[] = []): AppState {
  const start = [
    { type: "run_requested", inputPath: "x" },
    { type: "run_succeeded", outcome: { run_dir: "d", result: sampleResult() } },
    { type: "audio_loaded" },
  ] as Action[];
  return [...start, ...actions].reduce(reducer, initialState);
}

const fix = (over: Partial<FixContext> = {}): FixContext => ({
  result: sampleResult(),
  models: { status: "ready", list: sampleModels() },
  rework: { status: "idle" },
  estimate: (kind) => (kind === "bleed" ? 12 : 47),
  onChange: () => {},
  onCancel: () => {},
  onDismiss: () => {},
  onReloadModels: () => {},
  onOpen: () => {},
  hasOriginal: true,
  ...over,
});

const panel = (part: string, f: FixContext = fix(), s: AppState = ready()) =>
  renderToStaticMarkup(<FixPanel part={part} id={`fix-${part}`} mixer={s.mixer} dispatch={() => {}} fix={f} onClose={() => {}} />);

const player: Player = {
  playing: false,
  playhead: fixedPlayhead(0),
  duration: 183,
  peaks: {},
  pitchCorrectionAvailable: true,
  hasOriginal: true,
  loaded: 3,
  toggle: () => {},
  seek: () => {},
  stop: () => {},
  skip: () => {},
  audioForExport: async () => null,
};

describe("the fix panel", () => {
  it("offers the A/B, the bleed, another model and its time, and the specialists", () => {
    const html = panel("piano");
    expect(html).toContain("Fix the piano");
    expect(html).toContain(">Hear it alone</button>");
    expect(html).toMatch(/aria-pressed="false"[^>]*>.*?Original<\/button>/);
    expect(html).toMatch(/type="range"[^>]*aria-label="Bleed of the piano"[^>]*aria-valuetext="As separated"/);
    // One way only: from the part as separated to less bleed; "more complete" was dropped.
    expect(html).toMatch(/type="range" class="slider bleed" min="0" max="1"/);
    expect(html).not.toContain("More complete");
    expect(html).toContain("redo it with another model below");
    expect(html).toContain("Takes about 10 s.");
    // The sample run was made by htdemucs_6s; bs_roformer_sw also makes a piano part.
    expect(html).toContain('<option value="bs_roformer_sw">BS-RoFormer SW</option>');
    expect(html).toContain("Redo the piano</button>");
    expect(html).toContain("Takes about 45 s.");
    expect(html).toContain("Find the guitar in the piano</button>");
    expect(html).not.toContain("piano model");
    expect(html).toContain("None yet: these are the parts as first separated.");
  });

  it("on a 4-part run, offers a 6-part model to find the piano and the guitar inside Other", () => {
    const four = sampleResult();
    four.separator = { ...four.separator, name: "htdemucs_ft", sources: ["drums", "bass", "other", "vocals"] };
    four.stems = four.stems.filter((s) => ["drums", "bass", "other", "vocals"].includes(s.name));
    const html = panel("other", fix({ result: four }));
    // The engine's default (best quality) is picked among the models that find both.
    expect(html).toContain("Find the piano and the guitar in Other</button>");
    expect(html).toContain("BS-RoFormer SW looks for the piano and the guitar; each becomes its own part, and the other parts stay as they are.");
    expect(html).toContain("Find the guitar in Other</button>");
    expect(html).toContain("The other buttons look for one instrument");
    // A 6-part run already has both: only the specialist.
    expect(panel("other")).not.toContain("Find the piano");
    // Not offered on another part.
    expect(panel("bass", fix({ result: four }))).not.toContain("Find the piano");
  });

  it("keeps Apply off until the bleed moves, and every change off while one runs", () => {
    expect(panel("bass")).toMatch(/<button type="button" class="btn btn-sm" disabled="">Apply<\/button>/);
    const running: ReworkState = { status: "running", change: { action: "redo", part: "bass", model: "bs_roformer_sw" }, percent: 40, message: "chunk 2/5", cancelling: false };
    const html = panel("bass", fix({ rework: running }));
    expect(html).toContain("Redoing the bass with BS-RoFormer SW…");
    expect(html).toMatch(/role="progressbar"[^>]*aria-valuenow="40"/);
    expect(html).toContain(">Stop</button>");
    expect(html).toMatch(/disabled="">Redo the bass<\/button>/);
  });

  it("lists the changes with undo, and says a failure with its next step", () => {
    const result = sampleResult();
    result.edits = [
      { id: 1, action: "bleed", part: "bass", amount: -0.5, label: "", changed: ["bass", "drums"] },
      { id: 2, action: "redo", part: "drums", model: "bs_roformer_sw", label: "", changed: ["drums", "bass"] },
    ];
    const error: ReworkState = { status: "error", change: { action: "undo" }, error: { kind: "engine_failed", message: "No space left.", engine_error_type: "io" } };
    const html = panel("bass", fix({ result, rework: error }));
    expect(html).toContain("<li>The bass: less bleed, 50%</li><li>The drums redone with BS-RoFormer SW</li>");
    expect(html).toContain("Undo the last change</button>");
    expect(html).toContain("Back to the first separation…</button>");
    expect(html).toContain("The new parts could not be saved.</strong> Check the free disk space and try again. The parts are as they were.");
    expect(html).toContain("<summary>What the engine said</summary><pre>No space left.</pre>");
  });

  it("says when the original was not kept, and while the models are listed", () => {
    const html = panel("bass", fix({ hasOriginal: false, models: { status: "loading" } as ModelsState }));
    expect(html).toContain("Original plays every part at full volume");
    expect(html).toContain("Listing the models…");
    expect(html).not.toContain("Look inside");
  });

  it("announces changes from one region that is always there", () => {
    const list = sampleModels();
    expect(reworkAnnouncement({ status: "idle" }, list)).toBe("");
    // A change the user stopped says so, as a stopped separation does.
    expect(reworkAnnouncement({ status: "idle", stopped: true }, list)).toBe("Stopped.");
    expect(reworkAnnouncement({ status: "running", change: { action: "undo" }, percent: 0, message: "", cancelling: false }, list)).toBe("Undoing the last change.");
    expect(reworkAnnouncement({ status: "idle", done: { action: "reset" } }, list)).toBe("The parts are back to the first separation.");
  });
});

describe("the mixer's fix controls", () => {
  const render = (s: AppState, f: FixContext | null) =>
    renderToStaticMarkup(
      <Mixer stems={s.result!.stems} mixer={s.mixer} player={player} dispatch={() => {}} onExport={() => {}} tempoBpm={120} fix={f} onTryAnotherModel={() => {}} />,
    );

  it("gives every row a Fix button that says what it opens, and says when the original plays instead", () => {
    const html = render(ready(), fix());
    expect(html.match(/aria-expanded="false" aria-label="Fix the [a-z]+"/g)).toHaveLength(3);
    // The Original toggle is in the player bar now (playerBar.test.tsx); no "You hear the parts" label.
    expect(html).not.toContain("You hear the parts");
    expect(html).not.toContain('data-testid="original-note"');
    expect(html).toContain("Try another model…</button>");
    expect(html).toMatch(/<p class="visually-hidden" role="status" data-testid="rework-announcement"><\/p>/);
    const original = render(ready([{ type: "set_listen", listen: "original" }]), fix());
    expect(original).toContain("You hear the original track. The parts below are silent until Original is off (O).");
    expect(original).toContain('class="channels channels-original"');
    // Before the backing chips and parts heard, which do not apply while it plays.
    expect(original.indexOf('data-testid="original-note"')).toBeLessThan(original.indexOf("Parts heard"));
    // An older run without its original: Original is every part at full volume, and says so.
    const noOriginal = renderToStaticMarkup(
      <Mixer stems={ready().result!.stems} mixer={ready([{ type: "set_listen", listen: "original" }]).mixer} player={{ ...player, hasOriginal: false }} dispatch={() => {}} onExport={() => {}} tempoBpm={120} fix={fix()} onTryAnotherModel={() => {}} />,
    );
    expect(noOriginal).toContain("You hear every part at full volume (this track&#x27;s original was not kept).");
  });

  it("shows a running change above the parts when no panel is open", () => {
    const running: ReworkState = { status: "running", change: { action: "reset" }, percent: 10, message: "", cancelling: true };
    const html = render(ready(), fix({ rework: running }));
    expect(html).toContain("Going back to the first separation…");
    expect(html).toContain(">Stopping…</button>");
  });

  it("has no Fix buttons where the engine cannot run", () => {
    expect(render(ready(), null)).not.toContain("Fix the");
  });
});

describe("another model for the whole track", () => {
  it("offers the other 6-part model, never a 4-part one or a specialist", () => {
    expect(wholeTrackModels(sampleModels(), "bs_roformer_sw", false).map((m) => m.name)).toEqual(["htdemucs_6s"]);
    // mock-duo (drums and other) has the shape of a specialist even in a development build.
    expect(wholeTrackModels(sampleModels(), "htdemucs_6s", true).map((m) => m.name)).toEqual(["bs_roformer_sw"]);
    // A track made with a model the picker no longer offers can be separated with either.
    expect(wholeTrackModels(sampleModels(), "htdemucs_ft", false).map((m) => m.name)).toEqual(["bs_roformer_sw", "htdemucs_6s"]);
  });
});

describe("a failed run", () => {
  it("offers the lighter model as the next step, beside trying again", async () => {
    const { ErrorPanel } = await import("./Panels");
    const html = renderToStaticMarkup(
      <ErrorPanel
        error={{ kind: "engine_failed", message: "CUDA out of memory", engine_error_type: "separation" }}
        onRetry={() => {}}
        onNewFile={() => {}}
        onOpenSettings={() => {}}
        alternative={{ label: "Try the lighter model", why: "It needs less memory.", run: () => {} }}
      />,
    );
    expect(html).toContain("<p class=\"error-hint\">It needs less memory.</p>");
    expect(html).toMatch(/Try again<\/button><button type="button" class="btn" data-testid="error-alternative">Try the lighter model<\/button>/);
  });
});
