import { renderToStaticMarkup } from "react-dom/server";
import { fixedPlayhead } from "../playhead";
import { describe, expect, it } from "vitest";
import { reducer, initialState, type Action, type AppState, type ReworkState } from "../state";
import { sampleResult } from "../test/fixtures";
import { sampleModels } from "../test/modelFixtures";
import type { Player } from "../usePlayer";
import { wholeTrackModels } from "./AnotherModel";
import { FixDialog, FixMenu, otherSixPartModel, redoableParts, reworkAnnouncement, type FixContext, type FixMode } from "./FixPanel";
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

const dialog = (mode: FixMode, f: FixContext = fix(), s: AppState = ready()) =>
  renderToStaticMarkup(<FixDialog mode={mode} fix={f} mixer={s.mixer} onClose={() => {}} />);

const menu = (f: FixContext = fix(), s: AppState = ready(), another: (() => void) | null = () => {}) =>
  renderToStaticMarkup(<FixMenu fix={f} mixer={s.mixer} dispatch={() => {}} onPick={() => {}} onAnotherModel={another} defaultOpen />);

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

/** A sample run with an Other part, as the 6-part models make. */
function sixPart() {
  const r = sampleResult();
  r.stems = [...r.stems, { ...r.stems[0], name: "other" }];
  return r;
}

describe("the Fix menu", () => {
  it("is one button in the top bar that opens a menu of repairs", () => {
    const closed = renderToStaticMarkup(<FixMenu fix={fix()} mixer={ready().mixer} dispatch={() => {}} onPick={() => {}} onAnotherModel={null} />);
    expect(closed).toMatch(/<button type="button" class="btn btn-sm" id="fix-menu-button" aria-haspopup="menu" aria-expanded="false" data-testid="fix-menu">/);
    expect(closed).not.toContain('role="menu"');
    const html = menu(fix({ result: sixPart() }));
    expect(html).toMatch(/aria-expanded="true" aria-controls="[^"]+" data-testid="fix-menu"/);
    expect(html).toContain('role="menu" aria-label="Fix"');
    const items = [...html.matchAll(/role="menuitem(?:checkbox)?"[^>]*>([^<]+)(?:<span[^>]*>(?:<svg.*?<\/svg>)?<\/span>)?<\/button>/g)].map((m) => m[1]);
    // The sample run was made by HT Demucs 6: the other 6-part model is BS-RoFormer SW.
    expect(items).toEqual([
      "Less bleed in a part…",
      "Redo a part with BS-RoFormer SW…",
      "Pull guitar or piano out of Other…",
      "Compare with the original",
      "Separate the whole track with BS-RoFormer SW…",
    ]);
    expect(html).toMatch(/role="menuitemcheckbox" aria-checked="false"/);
    // From a BS-RoFormer SW run, HT Demucs 6 is named as Settings and About name it.
    const fromSw = sixPart();
    fromSw.separator = { ...fromSw.separator, name: "bs_roformer_sw" };
    expect(menu(fix({ result: fromSw }))).toContain("Redo a part with HT Demucs 6…");
  });

  it("checks Compare while the original plays, and says so on the button", () => {
    const html = menu(fix(), ready([{ type: "set_listen", listen: "original" }]));
    expect(html).toMatch(/role="menuitemcheckbox" aria-checked="true"/);
    expect(html).toContain('<span class="fix-menu-flag">original</span>');
  });

  it("offers the list of changes once there are some, and no Other item without an Other part", () => {
    const result = sampleResult();
    result.edits = [{ id: 1, action: "bleed", part: "bass", amount: -0.5, label: "", changed: ["bass", "drums"] }];
    const html = menu(fix({ result }));
    expect(html).toContain("Changes made (1)…");
    expect(html).not.toContain("out of Other");
    expect(menu(fix(), ready(), null)).not.toContain("Separate the whole track");
  });
});

describe("a repair from the Fix menu", () => {
  it("less bleed: a part to choose, the one-way scale, and its time", () => {
    const html = dialog("bleed", fix(), ready([{ type: "focus_channel", name: "piano" }]));
    expect(html).toContain("Less bleed in a part</h2>");
    // Opens on the part highlighted in the mixer.
    expect(html).toMatch(/<input type="radio" class="visually-hidden" name="[^"]+" checked="" value="piano"/);
    expect(html).toMatch(/type="range"[^>]*aria-label="Bleed of the piano"[^>]*aria-valuetext="As separated"/);
    expect(html).toMatch(/type="range" class="slider bleed" min="0" max="1"/);
    expect(html).not.toContain("More complete");
    expect(html).toContain("Takes about 10 s.");
    expect(html).toMatch(/<button type="button" class="btn btn-sm btn-primary" disabled="">Apply to the piano<\/button>/);
  });

  it("redo: only the parts the other 6-part model makes, and its time", () => {
    const html = dialog("redo");
    expect(html).toContain("Redo the drums with BS-RoFormer SW</button>");
    expect(html).toContain("Takes about 45 s.");
    for (const part of ["drums", "bass", "piano"]) expect(html).toContain(`value="${part}"`);
    const running: ReworkState = { status: "running", change: { action: "redo", part: "bass", model: "bs_roformer_sw" }, percent: 40, message: "chunk 2/5", cancelling: false };
    const busy = dialog("redo", fix({ rework: running }));
    expect(busy).toContain("Redoing the bass with BS-RoFormer SW…");
    expect(busy).toMatch(/role="progressbar"[^>]*aria-valuenow="40"/);
    expect(busy).toContain(">Stop</button>");
    expect(busy).toMatch(/disabled="">Redo the drums with BS-RoFormer SW<\/button>/);
    expect(dialog("redo", fix({ models: { status: "loading" } as ModelsState }))).toContain("Listing the models…");
  });

  it("pull out of Other: the guitar specialist on a 6-part run; a 6-part model finds piano and guitar on a 4-part run", () => {
    expect(dialog("split", fix({ result: sixPart() }))).toContain("Find the guitar in Other</button>");
    const four = sampleResult();
    four.separator = { ...four.separator, name: "htdemucs_ft", sources: ["drums", "bass", "other", "vocals"] };
    four.stems = [...four.stems.filter((s) => ["drums", "bass"].includes(s.name)), { ...four.stems[0], name: "other" }];
    const html = dialog("split", fix({ result: four }));
    expect(html).toContain("Find the piano and the guitar in Other</button>");
    expect(html).toContain("BS-RoFormer SW looks for the piano and the guitar; each becomes its own part, and the other parts stay as they are.");
    expect(html).toContain("The other buttons look for one instrument");
  });

  it("lists the changes with undo, and says a failure with its next step", () => {
    const result = sampleResult();
    result.edits = [
      { id: 1, action: "bleed", part: "bass", amount: -0.5, label: "", changed: ["bass", "drums"] },
      { id: 2, action: "redo", part: "drums", model: "bs_roformer_sw", label: "", changed: ["drums", "bass"] },
    ];
    const error: ReworkState = { status: "error", change: { action: "undo" }, error: { kind: "engine_failed", message: "No space left.", engine_error_type: "io" } };
    const html = dialog("changes", fix({ result, rework: error }));
    expect(html).toContain("<li>The bass: less bleed, 50%</li><li>The drums redone with BS-RoFormer SW</li>");
    expect(html).toContain("Undo the last change</button>");
    expect(html).toContain("Back to the first separation…</button>");
    expect(html).toContain("The new parts could not be saved.</strong> Check the free disk space and try again. The parts are as they were.");
    expect(html).toContain("<summary>What the engine said</summary><pre>No space left.</pre>");
  });

  it("announces changes from one region that is always there", () => {
    const list = sampleModels();
    expect(reworkAnnouncement({ status: "idle" }, list)).toBe("");
    expect(reworkAnnouncement({ status: "idle", stopped: true }, list)).toBe("Stopped.");
    expect(reworkAnnouncement({ status: "running", change: { action: "undo" }, percent: 0, message: "", cancelling: false }, list)).toBe("Undoing the last change.");
    expect(reworkAnnouncement({ status: "idle", done: { action: "reset" } }, list)).toBe("The parts are back to the first separation.");
  });

  it("announces from inside the dialog too: behind a modal dialog the mixer's region is not heard", () => {
    const running: ReworkState = { status: "running", change: { action: "undo" }, percent: 0, message: "", cancelling: false };
    expect(dialog("changes", fix({ rework: running }))).toContain(
      '<p class="visually-hidden" role="status" data-testid="fix-dialog-announcement">Undoing the last change.</p>',
    );
    // Always there, empty when idle, so the first message is heard.
    expect(dialog("bleed")).toContain('<p class="visually-hidden" role="status" data-testid="fix-dialog-announcement"></p>');
    // Its title can take the focus when a change ends and the pressed button is gone.
    expect(dialog("bleed")).toMatch(/<h2 id="[^"]+" tabindex="-1">/);
  });

  it("picks the other 6-part model, and the parts it can redo", () => {
    expect(otherSixPartModel(sampleModels(), "htdemucs_6s")).toBe("bs_roformer_sw");
    expect(otherSixPartModel(sampleModels(), "bs_roformer_sw")).toBe("htdemucs_6s");
    expect(otherSixPartModel(sampleModels(), "htdemucs_ft")).toBe("bs_roformer_sw");
    expect(redoableParts(sampleModels(), sampleResult(), "bs_roformer_sw")).toEqual(["drums", "bass", "piano"]);
  });
});

describe("the mixer while the parts change", () => {
  const render = (s: AppState, f: FixContext | null, p: Player = player) =>
    renderToStaticMarkup(<Mixer stems={s.result!.stems} mixer={s.mixer} player={p} dispatch={() => {}} onExport={() => {}} fix={f} />);

  it("says when the original plays instead of the parts, before the chips", () => {
    const html = render(ready(), fix());
    expect(html).not.toContain('data-testid="original-note"');
    expect(html).not.toContain("Try another model");
    expect(html).toMatch(/<p class="visually-hidden" role="status" data-testid="rework-announcement"><\/p>/);
    const original = render(ready([{ type: "set_listen", listen: "original" }]), fix());
    expect(original).toContain("You hear the original track. The parts below are silent until you go back to the parts (Fix menu, or O).");
    expect(original).toContain('class="channels channels-original"');
    expect(original.indexOf('data-testid="original-note"')).toBeLessThan(original.indexOf("Parts heard"));
    const noOriginal = render(ready([{ type: "set_listen", listen: "original" }]), fix(), { ...player, hasOriginal: false });
    expect(noOriginal).toContain("You hear every part at full volume (this track&#x27;s original was not kept).");
  });

  it("shows a running change above the parts", () => {
    const running: ReworkState = { status: "running", change: { action: "reset" }, percent: 10, message: "", cancelling: true };
    const html = render(ready(), fix({ rework: running }));
    expect(html).toContain("Going back to the first separation…");
    expect(html).toContain(">Stopping…</button>");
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
