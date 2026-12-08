import { renderToStaticMarkup } from "react-dom/server";
import { fixedPlayhead } from "../playhead";
import { describe, expect, it } from "vitest";
import { reducer, initialState, type Action, type AppState, type ReworkState } from "../state";
import { sampleResult } from "../test/fixtures";
import { sampleModels } from "../test/modelFixtures";
import type { EngineModel, ModelList } from "../contract";
import { modelsBySize, tryModelLabel } from "../fixes";
import type { Player } from "../usePlayer";
import { TryModelDialog } from "./TryModel";
import { FixDialog, FixMenu, otherSixPartModel, problemsFor, redoableParts, reworkAnnouncement, type FixContext, type Problem } from "./FixPanel";
import { Mixer } from "./Mixer";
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

const SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"];

/** The sample list with the weights' sizes the real engine gives (`download_mb`). */
function sizedModels(extra: EngineModel[] = []): ModelList {
  const list = sampleModels();
  const mb: Record<string, number> = { bs_roformer_sw: 699, htdemucs_6s: 55, htdemucs_ft: 336, melband_guitar: 45 };
  list.models = [...list.models.map((m) => (mb[m.name] ? { ...m, download_mb: mb[m.name] } : m)), ...extra];
  return list;
}

/** A 6-part run made by `model`, the piano not found. */
function sixRun(model = "htdemucs_6s") {
  const r = sampleResult();
  r.separator = { ...r.separator, name: model, sources: SIX };
  r.stems = SIX.map((name) => ({ ...r.stems[0], name, present: name !== "piano" }));
  return r;
}

const sized = (over: Partial<FixContext> = {}) => fix({ result: sixRun(), models: { status: "ready", list: sizedModels() }, ...over });

describe("the Fix menu", () => {
  const items = (html: string) => [...html.matchAll(/role="menuitem"[^>]*><span>([^<]+)<\/span><\/button>/g)].map((m) => m[1]);

  it("is one button in the top bar that opens a menu: another model, one part, a missing part", () => {
    const closed = renderToStaticMarkup(<FixMenu fix={sized()} onPick={() => {}} />);
    expect(closed).toMatch(/<button type="button" class="btn btn-sm" id="fix-menu-button" aria-haspopup="menu" aria-expanded="false" data-testid="fix-menu">/);
    expect(closed).not.toContain('role="menu"');
    const html = menu(sized());
    expect(html).toMatch(/aria-expanded="true" aria-controls="[^"]+" data-testid="fix-menu"/);
    expect(html).toContain('role="menu" aria-label="Fix"');
    expect(items(html)).toEqual(["Try the bigger model (BS-RoFormer SW)", "One part isn’t separated well…", "A part is missing…"]);
    // No line under any item (v0.4.1), no A/B, no comparing with the original (the O key).
    expect(html).not.toContain("menu-item-note");
    expect(html).not.toContain("Compare");
    expect(html).not.toContain("Changes made");
  });

  it("from the bigger model, offers the smaller one", () => {
    const html = menu(sized({ result: sixRun("bs_roformer_sw") }));
    expect(items(html)[0]).toBe("Try the smaller model (HT Demucs 6)");
    expect(html).toMatch(/data-testid="fix-smaller"/);
  });

  it("waits while a change runs, saying why in the item's tooltip", () => {
    const running: ReworkState = { status: "running", change: { action: "undo" }, percent: 0, message: "", cancelling: false };
    const html = menu(sized({ rework: running }));
    expect(html).toMatch(/aria-disabled="true" tabindex="-1" class="menu-item" data-testid="fix-bigger" title="Wait for the change in progress to finish\."/);
  });

  it("names no model before the list is there, and none the engine lacks", () => {
    expect(items(menu(sized({ models: { status: "loading" } })))[0]).toBe("Try another model");
    expect(menu(sized({ models: { status: "loading" } }))).toMatch(/aria-disabled="true"[^>]*data-testid="fix-try"/);
    const list = sizedModels();
    list.models = list.models.filter((m) => m.name !== "bs_roformer_sw");
    expect(items(menu(sized({ models: { status: "ready", list } })))).toEqual(["One part isn’t separated well…", "A part is missing…"]);
  });
});

describe("the bigger and the smaller model, from the engine's list (v0.4.1)", () => {
  const six = (name: string, mb: number | null): EngineModel => ({ name, default: false, sources: SIX, uses_accelerator: true, development_only: false, description: "", download_mb: mb });
  const names = (list: ModelList, current: string) => modelsBySize(list, SIX, current).map((t) => `${t.direction} ${t.model.name}`);

  it("sizes the models by their weights: BS-RoFormer SW is the bigger one", () => {
    expect(names(sizedModels(), "htdemucs_6s")).toEqual(["bigger bs_roformer_sw"]);
    expect(names(sizedModels(), "bs_roformer_sw")).toEqual(["smaller htdemucs_6s"]);
  });

  it("picks the nearest in size each way when there are more, and only models with the same parts", () => {
    const list = sizedModels([six("middle", 300), six("huge", 2000), six("unsized", null), { ...six("dev", 100), development_only: true }]);
    expect(names(list, "htdemucs_6s")).toEqual(["bigger middle"]);
    expect(names(list, "middle")).toEqual(["bigger bs_roformer_sw", "smaller htdemucs_6s"]);
    expect(names(list, "bs_roformer_sw")).toEqual(["bigger huge", "smaller middle"]);
    // htdemucs_ft (4 parts, 336 MB) never stands in for a 6-part model.
    expect(names(list, "htdemucs_6s")).not.toContain("bigger htdemucs_ft");
    // A model of unknown size has no place, and neither has anything from it.
    expect(names(list, "unsized")).toEqual([]);
  });

  it("names the item by size and model", () => {
    const list = sizedModels();
    expect(modelsBySize(list, SIX, "htdemucs_6s").map((t) => tryModelLabel(list, t))).toEqual(["Try the bigger model (BS-RoFormer SW)"]);
  });
});

describe("a part is missing (v0.4.1)", () => {
  const allFound = () => {
    const r = sixRun();
    r.stems = r.stems.map((st) => ({ ...st, present: true }));
    return r;
  };

  it("is offered only when a part was not found, saying why in its tooltip", () => {
    expect(menu(sized({ result: allFound() }))).toMatch(/aria-disabled="true" tabindex="-1" class="menu-item" data-testid="fix-missing" title="Every part was found in this track\."/);
    expect(menu(sized())).not.toMatch(/aria-disabled="true"[^>]*data-testid="fix-missing"/);
  });

  it("offers the other model by size, as the menu words it, then what was found anyway, the reasons in (i) notes", () => {
    const html = renderToStaticMarkup(<MissingPartDialog fix={sized()} onShow={() => {}} onClose={() => {}} />);
    expect(html).toContain("A part is missing");
    expect(html).toContain(">Try the bigger model (BS-RoFormer SW)</button>");
    expect(html).toContain("Show what was found anyway");
    expect(html.indexOf("missing-redo")).toBeLessThan(html.indexOf("missing-show"));
    expect(html).not.toContain("missing-split"); // the piano has no specialist in this list
    expect(html).not.toContain("missing-which"); // one part: no question
    expect(html).not.toContain('class="hint"');
    expect(html).toContain('aria-label="About trying another model"');
    expect(html).toContain('aria-label="About showing what was found"');
  });

  it("looks for a guitar in Other with the guitar model", () => {
    const r = sixRun();
    r.stems = r.stems.map((st) => (st.name === "guitar" ? { ...st, present: false } : st));
    const { redo, split } = missingRepairs("guitar", sizedModels(), r);
    expect(redo.map((t) => t.model.name)).toEqual(["bs_roformer_sw"]);
    expect(split.map((m) => m.name)).toEqual(["melband_guitar"]);
    expect(missingRepairs("piano", sizedModels(), r).split).toEqual([]);
    expect(missingNames(r)).toEqual(["guitar", "piano"]);
  });

  it("shows the part anyway for the session, and only a part that was missing", () => {
    const shown = reducer(ready(), { type: "show_missing_part", name: "piano" });
    expect(shown.result!.stems.find((s) => s.name === "piano")!.present).toBe(true);
    expect(shown.mixer.focused).toBe("piano");
    expect(reducer(shown, { type: "show_missing_part", name: "piano" })).toBe(shown);
    expect(reducer(ready(), { type: "show_missing_part", name: "drums" })).toEqual(ready());
  });
});

describe("trying the bigger or the smaller model", () => {
  const list = sizedModels();
  const [bigger] = modelsBySize(list, SIX, "htdemucs_6s");
  const render = (models: ModelsState, target = bigger) =>
    renderToStaticMarkup(<TryModelDialog models={models} target={target} estimate={() => 200} onReload={() => {}} onStart={() => {}} onClose={() => {}} />);

  it("names the model and its time, and nothing more", () => {
    const html = render({ status: "ready", list });
    expect(html).toContain("Try the bigger model (BS-RoFormer SW)</h2>");
    expect(html).toContain("This track takes about 3.5 min.");
    expect(html).not.toContain("A/B");
    expect(html).not.toContain("more cleanly");
    expect(html).toMatch(/<button type="button" class="btn btn-primary">Separate again<\/button>/);
  });

  it("does not pretend when there is no model to try", () => {
    const html = render({ status: "ready", list }, null as never);
    expect(html).toContain("This engine has no other model for these parts.");
    expect(html).toMatch(/<button type="button" class="btn btn-primary" disabled="">Separate again<\/button>/);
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
    expect(html).not.toContain("The app takes out of");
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
    expect(original).toContain("You hear the original track. ");
    expect(original).toContain('<button type="button" class="link">Back to the parts</button>');
    expect(original).toContain('class="channels channels-original"');
    expect(original.indexOf('data-testid="original-note"')).toBeLessThan(original.indexOf("Parts heard"));
    const noOriginal = render(ready([{ type: "set_listen", listen: "original" }]), fix(), { ...player, hasOriginal: false });
    expect(noOriginal).toContain("You hear every part at full volume. ");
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
