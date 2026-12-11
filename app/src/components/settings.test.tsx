import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EngineModel, EngineStatus, ModelList } from "../contract";
import type { Appearance } from "../design/scheme";
import { THEMES } from "../design/theme";
import { DropZone, SettingsPanel } from "./Panels";

const SIX = ["drums", "bass", "other", "vocals", "guitar", "piano"];
const model = (over: Partial<EngineModel>): EngineModel => ({
  name: "m",
  default: false,
  sources: SIX,
  uses_accelerator: true,
  development_only: false,
  description: "",
  ...over,
});
const sw = model({ name: "bs_roformer_sw", label: "BS-RoFormer SW (6 parts, best quality)", download_mb: 699, licence: "No licence declared: non-commercial, personal use only." });
const demucs = model({ name: "htdemucs_6s", label: "HT Demucs (6 parts, fast)", download_mb: 55, licence: "Likely CC BY-NC." });

const status = (chosen: string | null, over: Partial<EngineStatus> = {}): EngineStatus => ({
  command: ["music-encoder-engine"],
  extra_args: [],
  model: chosen,
  source: "default",
  saved_command: null,
  saved_extra_args: null,
  resolved_program: "C:\\engine\\music-encoder-engine.exe",
  found: true,
  runs_dir: "C:\\runs",
  ...over,
});

function settings(
  list: ModelList,
  chosen: string | null = null,
  over: Partial<EngineStatus> = {},
  saveLog: (() => Promise<string | null>) | null = null,
  appearance: Appearance | null | undefined = undefined,
): string {
  const nothing = async () => {};
  return renderToStaticMarkup(
    <SettingsPanel
      status={status(chosen, over)}
      models={{ status: "ready", list }}
      onSave={nothing}
      onChooseModel={nothing}
      onReloadModels={() => {}}
      onClose={() => {}}
      letterShortcuts={true}
      onLetterShortcuts={() => {}}
      onSaveActivityLog={saveLog}
      appearance={appearance ?? null}
      onAppearance={appearance === undefined ? null : () => {}}
    />,
  );
}

describe("the appearance in Settings", () => {
  const one: ModelList = { default: "bs_roformer_sw", models: [{ ...sw, default: true }] };
  it("offers Light, Dark and System as one group, the saved one picked", () => {
    const html = settings(one, null, {}, null, "dark");
    // The hint is read once, with the group, not with each of the three choices.
    expect(html).toContain('<fieldset class="field" data-testid="appearance" aria-describedby="appearance-hint"><legend class="label">Appearance</legend>');
    const radios = [...html.matchAll(/<input type="radio" name="appearance"( checked="")? value="(\w+)"/g)].map((m) => [m[2], !!m[1]]);
    expect(radios).toEqual([
      ["light", false],
      ["dark", true],
      ["system", false],
    ]);
    expect(html).toMatch(/value="system"[^>]*\/>System<\/label>/);
    expect(html).toContain("System follows your computer&#x27;s light or dark setting.");
  });
  it("comes right after the model and before the letter keys", () => {
    const html = settings(one, null, {}, null, "system");
    const at = (s: string) => html.indexOf(s);
    expect(at('data-testid="model-field"')).toBeLessThan(at('data-testid="appearance"'));
    expect(at('data-testid="appearance"')).toBeLessThan(at("Letter keys as mixer shortcuts"));
  });
  it("is not offered where the window cannot follow it (a browser tab)", () => {
    expect(settings(one)).not.toContain('data-testid="appearance"');
  });
});

describe("the theme in Settings", () => {
  const one: ModelList = { default: "bs_roformer_sw", models: [{ ...sw, default: true }] };
  it("offers Sienna Grit first, then Pastel Hand-Drawn, as one group, the current look picked, after Appearance", () => {
    const html = settings(one, null, {}, null, "system");
    expect(html).toContain('<fieldset class="field" data-testid="theme"><legend class="label">Theme</legend>');
    const radios = [...html.matchAll(/<input type="radio" name="theme"( checked="")? value="([\w-]+)"/g)].map((m) => [m[2], !!m[1]]);
    // No data-theme on this test's page: Pastel Hand-Drawn is the look drawn, so it is the one picked.
    expect(radios.slice(0, 2)).toEqual([
      ["sienna", false],
      ["default", true],
    ]);
    // Every theme of the registry, in its order, each once.
    expect(radios.map(([id]) => id)).toEqual(THEMES.map((t) => t.id));
    expect(radios.filter(([, picked]) => picked)).toEqual([["default", true]]);
    expect(html).toMatch(/value="default"[^>]*\/>Pastel Hand-Drawn<\/label>/);
    expect(html).toMatch(/value="sienna"[^>]*\/>Sienna Grit<\/label>/);
    expect(html.indexOf('data-testid="appearance"')).toBeLessThan(html.indexOf('data-testid="theme"'));
  });
});

describe("the activity log in Settings", () => {
  const one: ModelList = { default: "bs_roformer_sw", models: [{ ...sw, default: true }] };
  it("offers to save it, saying what is in it, what is left out and that nothing is sent", () => {
    const html = settings(one, null, {}, async () => "C:\Users\Me\Desktop\toolshed-activity-2026-12-07.txt");
    expect(html).toContain('data-testid="activity-log"');
    expect(html).toContain('<p class="label">Activity log</p>');
    expect(html).toMatch(/<button type="button" class="btn" aria-describedby="activity-log-hint">.*Save the activity log…<\/button>/);
    expect(html).toContain("It leaves out your home folder and user name");
    expect(html).toContain("Nothing is sent anywhere");
  });
  it("is not offered where the app cannot keep one (a browser tab)", () => {
    expect(settings(one)).not.toContain("activity-log");
  });
});

describe("letter-key shortcuts in Settings", () => {
  it("can be turned off, and says which keys and what keeps working", () => {
    const html = settings({ default: "bs_roformer_sw", models: [{ ...sw, default: true }] });
    expect(html).toMatch(/<input type="checkbox" aria-describedby="letter-keys-hint" checked=""\/>Letter keys as mixer shortcuts/);
    expect(html).toContain("Space, the arrows and Enter keep working.");
  });
});

describe("the engine command in Settings", () => {
  const one: ModelList = { default: "bs_roformer_sw", models: [{ ...sw, default: true }] };
  it("is folded away when the engine works as installed, with its own Save", () => {
    const html = settings(one);
    expect(html).toContain('<details class="settings-advanced"><summary>Advanced engine settings</summary>');
    expect(html).toContain(">Save the command</button>");
    // v0.4.1: no "Refresh the model list"; the list is asked for when Settings opens.
    expect(html).not.toContain("Refresh the model list");
    expect(html).not.toContain("model-reload");
    // The footer is only Close: Save there read as saving the whole dialog.
    expect(html).toMatch(/<div class="dialog-actions"><button type="button" class="btn">Close<\/button><\/div>/);
  });
  it("opens by itself when something about the command needs attention", () => {
    expect(settings(one, null, { found: false })).toContain('<details class="settings-advanced" open="">');
    expect(settings(one, null, { source: "env" })).toContain('<details class="settings-advanced" open="">');
    expect(settings(one, null, { saved_command: "my-engine" })).toContain('<details class="settings-advanced" open="">');
  });
});

describe("model picker in Settings", () => {
  /** The model whose radio is checked, or null. */
  const checked = (html: string) => (html.match(/<input[^>]*name="separation-model"[^>]*>/g) ?? []).find((t) => t.includes("checked"))?.match(/value="([^"]*)"/)?.[1] ?? null;
  /** The facts line of one model's card. */
  const card = (html: string, name: string) => html.split('<label class="model-choice">').find((c) => c.includes(`value="${name}"`)) ?? "";

  it("offers the two 6-part models with gauges; with a graphics card BS-RoFormer SW is the default", () => {
    const html = settings({ default: "bs_roformer_sw", models: [{ ...sw, default: true }, demucs] });
    expect(checked(html)).toBe("bs_roformer_sw");
    expect(card(html, "bs_roformer_sw")).toContain("The default on this computer.");
    expect(card(html, "bs_roformer_sw")).toContain("Downloads about 699 MB the first time it is used.");
    // v0.4.1: the licences are in THIRD_PARTY_NOTICES and the README, not under the models.
    expect(html).not.toContain("Licence");
    expect(html).not.toContain("Slower but better.");
    expect(card(html, "htdemucs_6s")).not.toContain("The default on this computer.");
    expect(html).toContain('aria-label="Quality: 5 out of 5"');
    expect(html).not.toContain("model-list-note");
  });

  it("without CUDA, HT Demucs 6 is the default and a short callout says why", () => {
    const note = "No CUDA graphics card was found, so the default is HT Demucs (6 parts, fast).";
    const html = settings({ default: "htdemucs_6s", note, models: [{ ...demucs, default: true }, sw] });
    expect(checked(html)).toBe("htdemucs_6s");
    expect(html).toMatch(/<p class="default-note" data-testid="model-list-note">.*<span>BS-RoFormer SW separates better but is slower\.<\/span><\/p>/);
    expect(card(html, "htdemucs_6s")).toContain("Downloads about 55 MB the first time it is used.");
    // The better model can still be chosen by hand.
    expect(checked(settings({ default: "htdemucs_6s", note, models: [{ ...demucs, default: true }, sw] }, "bs_roformer_sw"))).toBe("bs_roformer_sw");
  });

  const withGpu: ModelList = { default: "bs_roformer_sw", default_cpu: "htdemucs_6s", models: [{ ...sw, default: true }, demucs] };

  it("when the extra options force the processor, marks the model the engine will really use", () => {
    for (const extra_args of [["--device", "cpu"], ["--device=cpu"]]) {
      const html = settings(withGpu, null, { extra_args, saved_extra_args: extra_args.join(" ") });
      expect(checked(html)).toBe("htdemucs_6s");
      expect(card(html, "htdemucs_6s")).toContain("The default on this computer.");
      expect(html).toContain('data-testid="model-cpu-note"');
    }
    const html = settings(withGpu, null, { extra_args: ["--device", "cuda"] });
    expect(checked(html)).toBe("bs_roformer_sw");
    expect(html).not.toContain("model-cpu-note");
  });

  it("says when the saved model is one the picker no longer offers, and checks none", () => {
    const list: ModelList = { ...withGpu, models: [...withGpu.models, { ...demucs, name: "scnet_xl_ihf", label: "SCNet XL (4 parts)" }] };
    const html = settings(list, "scnet_xl_ihf");
    expect(checked(html)).toBeNull();
    expect(html).toContain('data-testid="model-retired"');
    expect(html).toContain("SCNet XL (4 parts), is no longer offered");
    expect(html).not.toContain('value="scnet_xl_ihf"');
  });

  it("warns that --model in the extra options wins, however it is written", () => {
    const warning = "also set --model";
    expect(settings(withGpu)).not.toContain(warning);
    expect(settings(withGpu, null, { extra_args: ["--device", "cpu"] })).not.toContain(warning);
    for (const extra_args of [["--model", "htdemucs_6s"], ["--model=htdemucs_6s"], ["--mod", "htdemucs_6s"]]) {
      expect(settings(withGpu, null, { extra_args })).toContain(warning);
    }
  });

  it("on a Mac, the callout is the same one sentence, with no timing", () => {
    const html = settings({ default: "htdemucs_6s", accelerator: "mps", note: "engine words", models: [{ ...demucs, default: true }, sw] });
    expect(html).toMatch(/<p class="default-note" data-testid="model-list-note">.*?<span>BS-RoFormer SW separates better but is slower\.<\/span><\/p>/);
    expect(html).not.toContain("engine words");
  });

  it("folds a short reference of the engine's commands inside the advanced settings", () => {
    const html = settings(withGpu);
    expect(html).toContain('<details class="engine-docs" data-testid="engine-docs"><summary>What do these do?</summary>');
    for (const cmd of ["process &lt;file or link&gt; --out &lt;folder&gt;", "--model &lt;name&gt;", "--device auto|cuda|mps|cpu", "--json", "rework &lt;run folder&gt;", "tab --part guitar|bass", "resolve &lt;link&gt;", "models"]) {
      expect(html).toContain(`<code>${cmd}</code>`);
    }
    expect(html.indexOf("settings-advanced")).toBeLessThan(html.indexOf("engine-docs"));
  });
});

describe("engine command fields in Settings", () => {
  const list: ModelList = { default: "bs_roformer_sw", models: [{ ...sw, default: true }] };
  /** The value of the text field with that placeholder. */
  const field = (html: string, placeholder: string) => {
    const input = (html.match(/<input[^>]*>/g) ?? []).find((tag) => tag.includes(`placeholder="${placeholder}"`));
    return input && / value="([^"]*)"/.exec(input)?.[1];
  };

  it("shows the saved command line as it was typed, quotes included", () => {
    const saved = String.raw`node "C:\My Music\mock-engine.mjs"`;
    const html = settings(list, null, {
      source: "settings",
      command: ["node", String.raw`C:\My Music\mock-engine.mjs`],
      saved_command: saved,
    });
    // Rebuilt from the split command, the path would lose its quotes and break on the next save.
    expect(field(html, "music-encoder-engine")).toBe(saved.replace(/"/g, "&quot;"));
  });

  it("does not copy a command or options that come from the environment into the fields", () => {
    const html = settings(list, null, { source: "env", command: ["node", "mock.mjs"], extra_args: ["--device", "cpu"] });
    expect(field(html, "music-encoder-engine")).toBe("");
    expect(field(html, "for example --device cpu")).toBe("");
    // What is in use is still shown, as information.
    expect(html).toContain("node mock.mjs ... --device cpu");
  });

  it("shows the saved extra options even when the environment overrides the command", () => {
    const html = settings(list, null, { source: "env", saved_command: "engine.exe", saved_extra_args: "--device cpu" });
    expect(field(html, "music-encoder-engine")).toBe("engine.exe");
    expect(field(html, "for example --device cpu")).toBe("--device cpu");
  });
});

describe("settings: where the engine comes from", () => {
  const one: ModelList = { default: "bs_roformer_sw", models: [{ ...sw, default: true }] };
  it("names the installed engine as the source", () => {
    expect(settings(one, null, { source: "installed" })).toContain("(from the engine installed for this app)");
  });

  it("says how to install the engine, and where it goes, only when it is not found", () => {
    const where = String.raw`C:\Users\me\AppData\Local\dev.musicencoder.app\engine\Scripts\music-encoder-engine.exe`;
    const missing = settings(one, null, { found: false, resolved_program: null, installed_engine: where });
    expect(missing).toContain('data-testid="install-engine"');
    expect(missing).toContain("engine/scripts/install-for-app.ps1");
    expect(missing).toContain("engine/scripts/install-for-app.sh");
    expect(missing).toContain(where);
    expect(settings(one)).not.toContain('data-testid="install-engine"');
  });
});

describe("the engine line on the start screen", () => {
  const list: ModelList = { default: "bs_roformer_sw", default_cpu: "htdemucs_6s", models: [{ ...sw, default: true }, demucs] };
  const line = (st: EngineStatus, models: ModelList | null) =>
    renderToStaticMarkup(<DropZone onChoose={() => {}} dragging={false} status={st} models={models} onOpenSettings={() => {}} />);

  it("names the model in use, never the engine's path or id", () => {
    // The two offered models by the names the picker gives them (v0.3), not the engine's longer labels.
    let html = line(status(null), list);
    expect(html).toContain("Ready<span data-testid=\"engine-model\">: separating with BS-RoFormer SW</span>.");
    expect(html).not.toContain("music-encoder-engine");
    expect(html).not.toContain("engine default");
    html = line(status(null, { extra_args: ["--device", "cpu"] }), list);
    expect(html).toContain("separating with HT Demucs 6");
    html = line(status("htdemucs_6s"), list);
    expect(html).toContain("separating with HT Demucs 6");
  });

  it("says Ready alone until the models are listed, and offers the setup when no engine is found", () => {
    expect(line(status(null), null)).toMatch(/Ready\. <button[^>]*aria-label="Change: the engine settings"[^>]*>Change<\/button>/);
    const missing = line(status(null, { found: false }), null);
    expect(missing).toContain("The engine was not found.");
    expect(missing).toMatch(/aria-label="Set it up: the engine, in Settings"[^>]*>Set it up</);
  });
});

describe("the start card for a returning musician", () => {
  const card = (returning: boolean) =>
    renderToStaticMarkup(<DropZone onChoose={() => {}} dragging={false} status={null} onOpenSettings={() => {}} returning={returning} />);
  it("drops the drawing when the library has tracks, keeping the title; no introduction at all (v0.4.1)", () => {
    expect(card(false)).not.toContain("The app separates it into parts");
    const html = card(true);
    expect(html).toContain('class="sketch card dropzone dropzone-returning"');
    expect(html).toContain("Find a song, paste a link or drop a file");
    expect(html).not.toContain('class="doodle"');
    expect(card(false)).toContain('class="doodle"');
  });
});

describe("Settings, Interface size", () => {
  const panel = (zoom: number | null) =>
    renderToStaticMarkup(
      <SettingsPanel
        status={null}
        models={{ status: "idle" }}
        onSave={async () => {}}
        onChooseModel={async () => {}}
        onReloadModels={() => {}}
        onClose={() => {}}
        letterShortcuts={true}
        onLetterShortcuts={() => {}}
        zoom={zoom}
        onZoom={() => {}}
      />,
    );

  it("shows the size with - and + and Reset to 100%", () => {
    const html = panel(1.1);
    expect(html).toContain("Interface size");
    expect(html).toContain(">110%</output>");
    expect(html).toContain('aria-label="Smaller"');
    expect(html).toContain('aria-label="Larger"');
    expect(html).toContain("Reset to 100%");
  });

  it("cannot go past its ends, and Reset is idle at 100%", () => {
    expect(panel(0.75)).toMatch(/aria-label="Smaller"[^>]*aria-disabled="true"/);
    expect(panel(1.75)).toMatch(/aria-label="Larger"[^>]*aria-disabled="true"/);
    expect(panel(1)).toMatch(/aria-disabled="true"[^>]*>Reset to 100%/);
  });

  it("is not there where it cannot be set (a browser tab)", () => {
    const html = renderToStaticMarkup(
      <SettingsPanel status={null} models={{ status: "idle" }} onSave={async () => {}} onChooseModel={async () => {}} onReloadModels={() => {}} onClose={() => {}} letterShortcuts={true} onLetterShortcuts={() => {}} />,
    );
    expect(html).not.toContain("Interface size");
  });
});
