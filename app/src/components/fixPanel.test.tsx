import { renderToStaticMarkup } from "react-dom/server";
import { fixedPlayhead } from "../playhead";
import { describe, expect, it } from "vitest";
import { reducer, initialState, type Action, type AppState, type CompareState, type ReworkState } from "../state";
import { sampleResult } from "../test/fixtures";
import { sampleModels } from "../test/modelFixtures";
import type { Player } from "../usePlayer";
import { heavierModel, HeavierModelDialog } from "./HeavierModel";
import { FixDialog, FixMenu, heavierBlocked, otherSixPartModel, problemsFor, redoableParts, reworkAnnouncement, type FixContext, type Problem } from "./FixPanel";
import { CompareSwitch, Mixer } from "./Mixer";
import { MissingPartDialog, missingNames, missingRepairs } from "./MissingPart";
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

const dialog = (f: FixContext = fix(), s: AppState = ready()) => renderToStaticMarkup(<FixDialog fix={f} mixer={s.mixer} onClose={() => {}} />);

const menu = (f: FixContext = fix()) => renderToStaticMarkup(<FixMenu fix={f} onPick={() => {}} defaultOpen />);

const player: Player = {
  playing: false,
  playhead: fixedPlayhead(0),
  cue: fixedPlayhead(0),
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
  const items = (html: string) => [...html.matchAll(/role="menuitem"[^>]*><span>([^<]+)<\/span>(?:<span class="menu-item-note">([^<]+)<\/span>)?<\/button>/g)].map((m) => [m[1], m[2] ?? null]);

  it("is one button in the top bar that opens a menu of three repairs", () => {
    const closed = renderToStaticMarkup(<FixMenu fix={fix()} onPick={() => {}} />);
    expect(closed).toMatch(/<button type="button" class="btn btn-sm" id="fix-menu-button" aria-haspopup="menu" aria-expanded="false" data-testid="fix-menu">/);
    expect(closed).not.toContain('role="menu"');
    const html = menu(fix({ result: sixPart() }));
    expect(html).toMatch(/aria-expanded="true" aria-controls="[^"]+" data-testid="fix-menu"/);
    expect(html).toContain('role="menu" aria-label="Fix"');
    expect(items(html)).toEqual([
      ["Sound not great? Separate again with the heavier model", null],
      ["One part isn’t separated well…", null],
      ["A part is missing…", null],
    ]);
    // Nothing else: comparing with the original is the O key, the changes are in the part's dialog.
    expect(html).not.toContain("Compare");
    expect(html).not.toContain("menuitemcheckbox");
    expect(html).not.toContain("Changes made");
  });

  it("from the heavier model's parts, offers the faster one to compare (v0.4.1)", () => {
    const fromSw = sixPart();
    fromSw.separator = { ...fromSw.separator, name: "bs_roformer_sw" };
    const html = menu(fix({ result: fromSw }));
    expect(items(html)[0]).toEqual(["Separate again with HT Demucs 6 to compare", null]);
    expect(html).toMatch(/role="menuitem" tabindex="-1" class="menu-item" data-testid="fix-heavier"/);
    expect(heavierBlocked(fix({ result: fromSw }))).toBeNull();
    // While a change runs, a new separation waits.
    const running: ReworkState = { status: "running", change: { action: "undo" }, percent: 0, message: "", cancelling: false };
    expect(heavierBlocked(fix({ rework: running }))).toBe("Wait for the change in progress to finish.");
    expect(heavierBlocked(fix())).toBeNull();
  });

  it("with the other version in the A/B switch, the first item switches to it", () => {
    const html = renderToStaticMarkup(<FixMenu fix={fix()} onPick={() => {}} compare={{ model: "bs_roformer_sw", ready: true }} defaultOpen />);
    expect(items(html)[0]).toEqual(["Compare with BS-RoFormer SW", "Switches the mixer to the other version, like the A/B switch above the parts."]);
    expect(html).toContain('data-testid="fix-compare"');
    const loading = renderToStaticMarkup(<FixMenu fix={fix()} onPick={() => {}} compare={{ model: "bs_roformer_sw", ready: false }} defaultOpen />);
    expect(loading).toMatch(/aria-disabled="true"[^>]*data-testid="fix-compare"/);
  });
});

describe("separating again with the faster model, to compare (v0.4.1)", () => {
  it("names it, says what it does, and that both versions stay", () => {
    const html = renderToStaticMarkup(
      <HeavierModelDialog models={{ status: "ready", list: sampleModels() }} current="bs_roformer_sw" target="htdemucs_6s" estimate={() => 20} onReload={() => {}} onStart={() => {}} onClose={() => {}} />,
    );
    expect(html).toContain('<h2 id="heavier-model-title">Separate again with HT Demucs 6</h2>');
    expect(html).toContain("much faster than BS-RoFormer SW");
    expect(html).toContain("Both versions stay in your library.");
    expect(html).toMatch(/<button type="button" class="btn btn-primary">Separate again<\/button>/);
  });
});

describe("the A/B switch (v0.4.1)", () => {
  const ab = (c: CompareState) => renderToStaticMarkup(<CompareSwitch compare={c} own="htdemucs_6s" dispatch={() => {}} />);
  const base: CompareState = { forRun: "r", id: "run-3", model: "bs_roformer_sw", status: "ready", heard: "a" };
  it("names the model of each version and says which one is heard", () => {
    const html = ab(base);
    expect(html).toContain('role="group" aria-labelledby="ab-label" data-testid="ab-switch"');
    expect(html).toMatch(/aria-pressed="true" data-testid="ab-a"><span class="ab-letter" aria-hidden="true">A<\/span>HT Demucs 6<\/button>/);
    expect(html).toMatch(/aria-pressed="false" data-testid="ab-b"><span class="ab-letter" aria-hidden="true">B<\/span>BS-RoFormer SW<\/button>/);
    expect(ab({ ...base, heard: "b" })).toMatch(/aria-pressed="true" data-testid="ab-b"/);
  });
  it("waits for the other version's parts, and says when they could not be read", () => {
    expect(ab({ ...base, status: "loading" })).toMatch(/aria-disabled="true" data-testid="ab-b"/);
    expect(ab({ ...base, status: "loading" })).toContain("Loading the other version…");
    expect(ab({ ...base, status: "failed", message: "gone." })).toContain("The other version could not be loaded: gone.");
  });
});

describe("a part is missing (v0.4.1)", () => {
  const allFound = () => {
    const r = sampleResult();
    r.stems = r.stems.map((st) => ({ ...st, present: true }));
    return r;
  };
  const items = (html: string) => [...html.matchAll(/role="menuitem"[^>]*><span>([^<]+)<\/span>(?:<span class="menu-item-note">([^<]+)<\/span>)?<\/button>/g)].map((m) => [m[1], m[2] ?? null]);

  it("is offered only when a part was not found", () => {
    expect(items(menu(fix({ result: allFound() })))[2]).toEqual(["A part is missing…", "Every part was found in this track."]);
    expect(menu(fix({ result: allFound() }))).toMatch(/aria-disabled="true"[^>]*data-testid="fix-missing"/);
    expect(menu()).not.toMatch(/aria-disabled="true"[^>]*data-testid="fix-missing"/);
  });

  it("offers the other model first, then what was found anyway", () => {
    // The fixture: HT Demucs 6 did not find the piano; BS-RoFormer SW makes a piano part.
    const html = renderToStaticMarkup(<MissingPartDialog fix={fix()} onShow={() => {}} onClose={() => {}} />);
    expect(html).toContain("A part is missing");
    expect(html).toContain("Look for the piano with BS-RoFormer SW");
    expect(html).toContain("Show what was found anyway");
    expect(html.indexOf("missing-redo")).toBeLessThan(html.indexOf("missing-show"));
    expect(html).not.toContain("missing-split"); // the piano has no specialist in this list
    expect(html).not.toContain("missing-which"); // one part: no question
  });

  it("looks for a guitar in Other with the guitar model", () => {
    const r = sixPart();
    r.stems = [...r.stems, { ...r.stems[0], name: "guitar", present: false }];
    const { redo, split } = missingRepairs("guitar", sampleModels(), r);
    expect(redo).toBe("bs_roformer_sw");
    expect(split.map((m) => m.name)).toEqual(["melband_guitar"]);
    expect(missingRepairs("piano", sampleModels(), r).split).toEqual([]);
    expect(missingNames(r)).toEqual(["piano", "guitar"]);
  });

  it("shows the part anyway for the session, and only a part that was missing", () => {
    const shown = reducer(ready(), { type: "show_missing_part", name: "piano" });
    expect(shown.result!.stems.find((s) => s.name === "piano")!.present).toBe(true);
    expect(shown.mixer.focused).toBe("piano");
    expect(reducer(shown, { type: "show_missing_part", name: "piano" })).toBe(shown);
    expect(reducer(ready(), { type: "show_missing_part", name: "drums" })).toEqual(ready());
  });
});

describe("the heavier model dialog", () => {
  const render = (models: ModelsState, current = "htdemucs_6s") =>
    renderToStaticMarkup(<HeavierModelDialog models={models} current={current} estimate={() => 200} onReload={() => {}} onStart={() => {}} onClose={() => {}} />);

  it("names the model, what it does better, its time, and that nothing is lost", () => {
    const html = render({ status: "ready", list: sampleModels() });
    expect(html).toContain("Separate again with the heavier model</h2>");
    expect(html).toContain("BS-RoFormer SW separates the whole track again, more slowly than HT Demucs 6 and usually more cleanly");
    expect(html).toContain("This track takes about 3.5 min.");
    expect(html).toContain("Both versions stay in your library. The mixer then has an A/B switch");
    expect(html).toContain("Nothing is fetched again.");
    expect(html).toMatch(/<button type="button" class="btn btn-primary">Separate again<\/button>/);
  });

  it("does not pretend when the engine lacks the model", () => {
    const list = sampleModels();
    list.models = list.models.filter((m) => m.name !== "bs_roformer_sw");
    const html = render({ status: "ready", list });
    expect(html).toContain("This engine does not have BS-RoFormer SW.");
    expect(html).toMatch(/<button type="button" class="btn btn-primary" disabled="">Separate again<\/button>/);
    expect(heavierModel(list)).toBeNull();
    expect(heavierModel(sampleModels())?.name).toBe("bs_roformer_sw");
  });
});

/** The dialog on `part`, with `problem` as the answer. */
function repairOf(problem: Problem, part = "drums"): string {
  const s = ready();
  return renderToStaticMarkup(
    <FixDialog fix={fix({ result: sixPart() })} mixer={{ ...s.mixer, focused: part }} onClose={() => {}} initialProblem={problem} />,
  );
}

describe("one part isn't separated well", () => {
  it("asks for the part first, opening on the one highlighted in the mixer", () => {
    const none = dialog(fix(), { ...ready(), mixer: { ...ready().mixer, focused: null } });
    expect(none).toContain("One part isn’t separated well</h2>");
    expect(none).toContain('<legend class="label">Which part?</legend>');
    expect(none).not.toContain("checked=");
    expect(none).not.toContain("fix-question");
    const bass = dialog(fix(), ready([{ type: "focus_channel", name: "bass" }]));
    expect(bass).toMatch(/<input type="radio" class="visually-hidden" name="[^"]+" checked="" value="bass"/);
  });

  it("asks one question where two repairs fit: other instruments in it, or thin and watery", () => {
    const html = dialog(fix(), ready([{ type: "focus_channel", name: "drums" }]));
    expect(html).toContain("What’s wrong with the drums?</legend>");
    const answers = [...html.matchAll(/name="[^"]+-problem" value="(\w+)"\/>([^<]+)<\/label>/g)].map((m) => [m[1], m[2]]);
    expect(answers).toEqual([
      ["bleed", "I can hear other instruments in the drums"],
      ["thin", "The drums sound thin or watery, or have gaps"],
    ]);
    // No repair until it is answered.
    expect(html).not.toContain('data-testid="fix-bleed"');
    expect(html).not.toContain('data-testid="fix-redo"');
  });

  it("repairs without asking when only less bleed fits the part", () => {
    // A part the other model does not make (and not Other): less bleed is the one repair.
    const r = sampleResult();
    r.stems = [...r.stems, { ...r.stems[0], name: "mystery" }];
    const html = dialog(fix({ result: r }), { ...ready(), mixer: { ...ready().mixer, focused: "mystery" } });
    expect(html).not.toContain("fix-question");
    expect(html).toContain('data-testid="fix-bleed"');
    expect(html).toContain("The app takes out of the mystery the sound that belongs to the other parts.");
    expect(html).toMatch(/type="range"[^>]*aria-label="Bleed of the mystery"[^>]*aria-valuetext="As separated"/);
    expect(html).toContain("Takes about 10 s.");
  });

  it("on Other, a hidden guitar or piano is one of the answers", () => {
    const r = sixPart();
    const answers = problemsFor("other", sampleModels(), r).map((p) => p.key);
    expect(answers).toContain("hiding");
    expect(problemsFor("other", sampleModels(), r)[0].label).toBe("I can hear other instruments in Other");
    expect(problemsFor("drums", sampleModels(), r).map((p) => p.key)).not.toContain("hiding");
  });

  it("each answer leads to its repair: less bleed, redo with the other model, find in Other", () => {
    expect(repairOf("bleed")).toContain("Apply to the drums</button>");
    expect(repairOf("thin")).toContain("Redo the drums with BS-RoFormer SW</button>");
    expect(repairOf("thin")).toContain("BS-RoFormer SW, the other model, separates the original again");
    expect(repairOf("thin")).toContain("Takes about 45 s.");
    expect(repairOf("hiding", "other")).toContain("Find the guitar in Other</button>");
  });

  it("shows a change in progress, then the changes made with undo, at the bottom", () => {
    const running: ReworkState = { status: "running", change: { action: "redo", part: "bass", model: "bs_roformer_sw" }, percent: 40, message: "chunk 2/5", cancelling: false };
    const busy = dialog(fix({ rework: running }));
    expect(busy).toContain("Redoing the bass with BS-RoFormer SW…");
    expect(busy).toMatch(/role="progressbar"[^>]*aria-valuenow="40"/);
    expect(busy).toContain(">Stop</button>");
    expect(busy).toContain("Close (it keeps going)</button>");
    const result = sampleResult();
    result.edits = [
      { id: 1, action: "bleed", part: "bass", amount: -0.5, label: "", changed: ["bass", "drums"] },
      { id: 2, action: "redo", part: "drums", model: "bs_roformer_sw", label: "", changed: ["drums", "bass"] },
    ];
    const error: ReworkState = { status: "error", change: { action: "undo" }, error: { kind: "engine_failed", message: "No space left.", engine_error_type: "io" } };
    const html = dialog(fix({ result, rework: error }));
    expect(html).toContain('<details class="fix-changes" data-testid="fix-changes"><summary>Changes made (2)</summary>');
    expect(html).toContain("<li>The bass: less bleed, 50%</li><li>The drums redone with BS-RoFormer SW</li>");
    expect(html).toContain("Undo the last change</button>");
    expect(html).toContain("Back to the first separation…</button>");
    expect(html).toContain("The new parts could not be saved.</strong> Check the free disk space and try again. The parts are as they were.");
    // Just after a change, the list is open, with its undo.
    const done = dialog(fix({ result, rework: { status: "idle", done: { action: "redo", part: "drums", model: "bs_roformer_sw" } } }));
    expect(done).toContain('<details class="fix-changes" data-testid="fix-changes" open="">');
    expect(dialog()).not.toContain("fix-changes");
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
    expect(dialog(fix({ rework: running }))).toContain('<p class="visually-hidden" role="status" data-testid="fix-dialog-announcement">Undoing the last change.</p>');
    expect(dialog()).toContain('<p class="visually-hidden" role="status" data-testid="fix-dialog-announcement"></p>');
    expect(dialog()).toMatch(/<h2 id="[^"]+" tabindex="-1">/);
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
    expect(original).toContain("You hear the original track: the parts below are silent until you go back to them (O). ");
    expect(original).toContain('<button type="button" class="link">Back to the parts</button>');
    expect(original).toContain('class="channels channels-original"');
    expect(original.indexOf('data-testid="original-note"')).toBeLessThan(original.indexOf("Parts heard"));
    const noOriginal = render(ready([{ type: "set_listen", listen: "original" }]), fix(), { ...player, hasOriginal: false });
    expect(noOriginal).toContain("You hear every part at full volume (this track&#x27;s original was not kept): the settings below come back with the parts (O).");
  });

  it("shows a running change above the parts", () => {
    const running: ReworkState = { status: "running", change: { action: "reset" }, percent: 10, message: "", cancelling: true };
    const html = render(ready(), fix({ rework: running }));
    expect(html).toContain("Going back to the first separation…");
    expect(html).toContain(">Stopping…</button>");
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
