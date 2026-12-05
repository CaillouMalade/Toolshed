import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { EngineModel, EngineStatus, ModelList } from "../contract";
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

function settings(list: ModelList, chosen: string | null = null, over: Partial<EngineStatus> = {}): string {
  const nothing = async () => {};
  return renderToStaticMarkup(
    <SettingsPanel status={status(chosen, over)} models={{ status: "ready", list }} onSave={nothing} onChooseModel={nothing} onReloadModels={() => {}} onClose={() => {}} letterShortcuts={true} onLetterShortcuts={() => {}} />,
  );
}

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
    expect(html).toContain('<details class="settings-advanced"><summary>Engine command (advanced)</summary>');
    expect(html).toContain(">Save the command</button>");
    expect(html).toContain(">Refresh the model list</button>");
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
  it("with a graphics card, names bs_roformer_sw as the engine default and shows its download and licence", () => {
    const html = settings({ default: "bs_roformer_sw", models: [{ ...sw, default: true }, demucs] });
    expect(html).toContain("Engine default: BS-RoFormer SW (6 parts, best quality)");
    expect(html).toContain("BS-RoFormer SW (6 parts, best quality): Drums, Bass, Other, Vocals, Guitar, Piano");
    expect(html).toContain("Downloads about 699 MB the first time it is used. Licence: No licence declared: non-commercial, personal use only.");
    expect(html).not.toContain("model-list-note");
  });

  it("without CUDA, names htdemucs_6s as the engine default and shows the engine's reason", () => {
    const note = "No CUDA graphics card was found, so the default is HT Demucs (6 parts, fast).";
    const html = settings({ default: "htdemucs_6s", note, models: [{ ...demucs, default: true }, sw] });
    expect(html).toContain("Engine default: HT Demucs (6 parts, fast)");
    expect(html).toContain(`data-testid="model-list-note">${note}</p>`);
    // The notes under the list describe the model that will run: the default one.
    expect(html).toContain("Downloads about 55 MB the first time it is used. Licence: Likely CC BY-NC.");
    // The better model can still be chosen by hand, and is then described.
    expect(settings({ default: "htdemucs_6s", note, models: [{ ...demucs, default: true }, sw] }, "bs_roformer_sw")).toContain("Downloads about 699 MB");
  });

  const withGpu: ModelList = { default: "bs_roformer_sw", default_cpu: "htdemucs_6s", models: [{ ...sw, default: true }, demucs] };

  it("when the extra options force the processor, names the model the engine will really use", () => {
    for (const extra_args of [["--device", "cpu"], ["--device=cpu"]]) {
      const html = settings(withGpu, null, { extra_args, saved_extra_args: extra_args.join(" ") });
      expect(html).toContain("Engine default: HT Demucs (6 parts, fast)");
      expect(html).toContain('data-testid="model-cpu-note"');
      expect(html).toContain("Downloads about 55 MB the first time it is used.");
    }
    const html = settings(withGpu, null, { extra_args: ["--device", "cuda"] });
    expect(html).toContain("Engine default: BS-RoFormer SW (6 parts, best quality)");
    expect(html).not.toContain("model-cpu-note");
  });

  it("warns that --model in the extra options wins, however it is written", () => {
    const warning = "also contain --model";
    expect(settings(withGpu)).not.toContain(warning);
    expect(settings(withGpu, null, { extra_args: ["--device", "cpu"] })).not.toContain(warning);
    for (const extra_args of [["--model", "htdemucs_6s"], ["--model=htdemucs_6s"], ["--mod", "htdemucs_6s"]]) {
      expect(settings(withGpu, null, { extra_args })).toContain(warning);
    }
  });

  it("always offers to ask the engine for its list again", () => {
    expect(settings(withGpu)).toContain('data-testid="model-reload"');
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
    let html = line(status(null), list);
    expect(html).toContain("Ready<span data-testid=\"engine-model\">: separating with BS-RoFormer SW (6 parts, best quality)</span>.");
    expect(html).not.toContain("music-encoder-engine");
    expect(html).not.toContain("engine default");
    html = line(status(null, { extra_args: ["--device", "cpu"] }), list);
    expect(html).toContain("separating with HT Demucs (6 parts, fast)");
    html = line(status("htdemucs_6s"), list);
    expect(html).toContain("separating with HT Demucs (6 parts, fast)");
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
  it("drops the drawing and the introduction when the library has tracks, keeping the title", () => {
    expect(card(false)).toContain("The app separates it into parts");
    const html = card(true);
    expect(html).toContain('class="sketch card dropzone dropzone-returning"');
    expect(html).toContain("Find a song, paste a link or drop a file");
    expect(html).not.toContain("The app separates it into parts");
    expect(html).not.toContain('class="doodle"');
    expect(card(false)).toContain('class="doodle"');
  });
});
