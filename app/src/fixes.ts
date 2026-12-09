// What the "Fix this part" panel offers for one part, as pure functions: which models can redo
// it, which specialists can look inside it, and how a change is named. The engine does the
// work (`rework`, engine/CONTRACT.md); this only decides what to offer and how to say it.

import type { AppError, EditInfo, EngineModel, ModelList } from "./contract";
import { deviceWords, stemLabel } from "./describe";
import { isAndroidApp } from "./mobile/android";

/** A change the user asks for (src-tauri `ReworkAction`). */
export type ReworkChange =
  | { action: "redo" | "split"; part: string; model: string }
  | { action: "bleed"; part: string; amount: number }
  | { action: "undo" | "reset" };

/**
 * Steps of the bleed setting, offered from 0 (as separated) to -1 ("less bleed, 100 %"). The
 * engine also takes positive amounts ("more complete"), which the app no longer offers (app.md
 * 47); a change made with one in an older version is still named in the list of changes.
 */
export const BLEED_STEP = 0.25;

/**
 * A part inside a sentence: "the guitar"; `other` keeps the name its row and the presets give
 * it, "Other" (one part, one name).
 */
export function partWords(part: string): string {
  return part === "other" ? "Other" : `the ${stemLabel(part).toLowerCase()}`;
}

/**
 * The short names of the two models the picker offers (v0.3), used everywhere a model is named,
 * so Settings, About, the Fix menu and its dialogs agree. The engine's labels say more ("HT
 * Demucs (6 parts, fast)"); the picker says the rest beside the name.
 */
export const MODEL_TITLES: Readonly<Record<string, string>> = {
  bs_roformer_sw: "BS-RoFormer SW",
  htdemucs_6s: "HT Demucs 6",
};

/**
 * A model's name for people: its short title for the two offered models; "the guitar model" for
 * a specialist (its label says the same in more words, which reads badly inside a sentence);
 * else its label from the engine, else its technical name.
 */
export function modelName(models: ModelList | null, name: string | null | undefined): string {
  if (!name) return "another model";
  if (MODEL_TITLES[name]) return MODEL_TITLES[name];
  const m = models?.models.find((x) => x.name === name);
  if (m && isSpecialist(m)) return `the ${stemLabel(specialistTarget(m)).toLowerCase()} model`;
  return m?.label?.trim() || name;
}

function usable(m: EngineModel): boolean {
  return !m.development_only && Array.isArray(m.sources) && m.sources.length > 0;
}

/** Two parts, one of them `other`: a model that takes one instrument out of a track. */
export function isSpecialist(m: EngineModel): boolean {
  return Array.isArray(m.sources) && m.sources.length === 2 && m.sources.includes("other");
}

/**
 * Models that can make `part` again from the original. A model must output that part. For
 * `other`, only a model with exactly the run's parts: a 4-part model's "other" holds the guitar
 * and piano a 6-part run already has. Specialists only redo their own instrument (their
 * `other` is everything else). The model that made the parts is left out: it would give the
 * same parts back.
 */
export function redoModels(list: ModelList | null, part: string, runParts: string[], current: string): EngineModel[] {
  if (!list) return [];
  return list.models.filter((m) => {
    if (!usable(m) || m.name === current || !m.sources!.includes(part)) return false;
    if (isSpecialist(m)) return part !== "other";
    if (part === "other") return sameSet(m.sources!, runParts);
    return true;
  });
}

/** A model to separate the track again with, bigger or smaller than the one that made the parts. */
export interface SizedModel {
  model: EngineModel;
  direction: "bigger" | "smaller";
}

/** The size of a model's weights in MB, from the engine's list, or null when unknown. */
function weightsMb(m: EngineModel): number | null {
  return typeof m.download_mb === "number" && m.download_mb > 0 ? m.download_mb : null;
}

/**
 * The models to try instead of the one that made the parts (the Fix menu, v0.4.1): the ones that
 * make exactly the run's parts, sized by their weights (`download_mb` in the engine's list). The
 * nearest bigger one, then the nearest smaller one; nothing when a size is unknown. Read from
 * the list, so a model the engine adds later takes its place by size.
 */
export function modelsBySize(list: ModelList | null, runParts: string[], current: string): SizedModel[] {
  const own = list?.models.find((m) => m.name === current);
  const ownMb = own ? weightsMb(own) : null;
  if (!list || ownMb === null) return [];
  const others = list.models.filter((m) => usable(m) && m.name !== current && sameSet(m.sources!, runParts) && weightsMb(m) !== null);
  const bigger = others.filter((m) => weightsMb(m)! > ownMb).sort((a, b) => weightsMb(a)! - weightsMb(b)!)[0];
  const smaller = others.filter((m) => weightsMb(m)! < ownMb).sort((a, b) => weightsMb(b)! - weightsMb(a)!)[0];
  const out: SizedModel[] = [];
  if (bigger) out.push({ model: bigger, direction: "bigger" });
  if (smaller) out.push({ model: smaller, direction: "smaller" });
  return out;
}

/** "Try the bigger model (BS-RoFormer SW)": the Fix menu's item and the missing-part dialog's button. */
export function tryModelLabel(list: ModelList | null, sized: SizedModel): string {
  return `Try the ${sized.direction} model (${modelName(list, sized.model.name)})`;
}

/**
 * Specialists that can look inside `part` for their instrument: the instrument found moves to
 * its own part (added when the run has none). Not offered on the specialist's own part.
 */
export function splitModels(list: ModelList | null, part: string): EngineModel[] {
  if (!list) return [];
  return list.models.filter((m) => usable(m) && isSpecialist(m) && specialistTarget(m) !== part);
}

/** Instruments a whole-track model can find inside Other that a run may lack. */
const FINDABLE = ["piano", "guitar"];

/**
 * A whole-track model that can look inside `other` for the instruments the run has no part
 * for (a 6-part model on a 4-part run: the piano and the guitar), and what it would find. The
 * engine moves only those out (rework.py `split_targets`). The engine's default comes first
 * (the best quality on this machine), else the first model that finds the most. Null when the
 * run already has every findable part, or no model makes them.
 */
export function missingFinder(list: ModelList | null, part: string, runParts: string[]): { model: EngineModel; finds: string[] } | null {
  if (!list || part !== "other") return null;
  const missing = FINDABLE.filter((p) => !runParts.includes(p));
  if (missing.length === 0) return null;
  const candidates = list.models
    .filter((m) => usable(m) && !isSpecialist(m) && m.sources!.includes("other"))
    .map((m) => ({ model: m, finds: missing.filter((p) => m.sources!.includes(p)) }))
    .filter((c) => c.finds.length > 0)
    .sort((a, b) => b.finds.length - a.finds.length || Number(b.model.name === list.default) - Number(a.model.name === list.default));
  return candidates[0] ?? null;
}

/** "the piano and the guitar" */
export function instrumentsWords(parts: string[]): string {
  const words = parts.map((p) => `the ${stemLabel(p).toLowerCase()}`);
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** The instrument a specialist finds ("guitar" for guitar / other). */
export function specialistTarget(m: EngineModel): string {
  return m.sources?.find((s) => s !== "other") ?? m.name;
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** The bleed setting in force for `part`: the amount of its last change if that was a bleed change, else 0. */
export function currentBleed(edits: EditInfo[], part: string): number {
  const last = edits[edits.length - 1];
  // A change that can no longer be undone on its own (storage prototype) is not replaced by the
  // next setting but built on, so the setting starts again from there.
  return last && last.action === "bleed" && last.part === part && last.undoable !== false && typeof last.amount === "number"
    ? last.amount
    : 0;
}

/** Words for a bleed amount: "As separated", "Less bleed, 50 %", "More complete, 25 %". */
export function bleedWords(amount: number): string {
  if (Math.abs(amount) < 1e-9) return "As separated";
  const pct = new Intl.NumberFormat("en", { style: "percent" }).format(Math.abs(amount));
  return amount < 0 ? `Less bleed, ${pct}` : `More complete, ${pct}`;
}

/** One line per change, for the list of changes. */
export function editLabel(edit: EditInfo, models: ModelList | null): string {
  const part = partWords(edit.part);
  const Part = part[0].toUpperCase() + part.slice(1);
  switch (edit.action) {
    case "bleed":
      return `${Part}: ${bleedWords(edit.amount ?? 0).toLowerCase()}`;
    case "redo":
      return `${Part} redone with ${modelName(models, edit.model)}`;
    case "split": {
      const found = edit.changed.filter((p) => p !== edit.part).map((p) => stemLabel(p).toLowerCase());
      const what = found.length ? found.join(" and ") : "parts";
      return `${what[0].toUpperCase()}${what.slice(1)} taken out of ${part} by ${modelName(models, edit.model)}`;
    }
    default:
      return edit.label || `${Part} changed`;
  }
}

/** Words for the progress line while a change runs. */
export function changeWords(change: ReworkChange, models: ModelList | null): string {
  switch (change.action) {
    case "bleed":
      return `Setting ${partWords(change.part)} to ${bleedWords(change.amount).toLowerCase()}`;
    case "redo":
      return `Redoing ${partWords(change.part)} with ${modelName(models, change.model)}`;
    case "split":
      return `Looking inside ${partWords(change.part)} with ${modelName(models, change.model)}`;
    case "undo":
      return "Undoing the last change";
    case "reset":
      return "Going back to the first separation";
  }
}

/** Words once a change is done (said in the panel and to screen readers). */
/** Below this share of the track's energy, a part a split added is "next to nothing". */
export const NEARLY_SILENT_SHARE = 0.005;

const percent = (share: number) => `${Math.max(1, Math.round(share * 100))}%`;

export function doneWords(change: ReworkChange, models: ModelList | null, added?: { name: string; share: number }[]): string {
  switch (change.action) {
    case "bleed":
      return `Applied to ${partWords(change.part)}: ${bleedWords(change.amount).toLowerCase()}.`;
    case "redo":
      return `Done: ${partWords(change.part)} redone with ${modelName(models, change.model)}. Listen, and undo it if it was better before.`;
    case "split": {
      const m = models?.models.find((x) => x.name === change.model);
      if (m && !isSpecialist(m)) {
        if (!added || added.length === 0) {
          return `Done: ${modelName(models, change.model)} looked inside ${partWords(change.part)}; the instruments it found have their own parts now.`;
        }
        const found = added.filter((p) => p.share >= NEARLY_SILENT_SHARE);
        const quiet = added.filter((p) => p.share < NEARLY_SILENT_SHARE).map((p) => p.name);
        if (found.length === 0) {
          return `Done, but ${modelName(models, change.model)} found next to nothing of ${instrumentsWords(quiet)} in ${partWords(change.part)}: the new ${quiet.length === 1 ? "part is" : "parts are"} nearly silent. Undo the change to remove ${quiet.length === 1 ? "it" : "them"}.`;
        }
        const named = found.map((p, i) => `${instrumentsWords([p.name])} (${percent(p.share)}${i === 0 ? " of the track" : ""})`);
        const list = named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
        const rest = quiet.length > 0 ? ` Next to nothing of ${instrumentsWords(quiet)}: that part is nearly silent.` : "";
        return `Done: ${modelName(models, change.model)} found ${list} in ${partWords(change.part)}; each has its own part now.${rest}`;
      }
      const found = m ? `the ${stemLabel(specialistTarget(m)).toLowerCase()} part` : "its own part";
      return `Done: ${modelName(models, change.model)} looked inside ${partWords(change.part)}; what it found is in ${found} now.`;
    }
    case "undo":
      return "The last change was undone.";
    case "reset":
      return "The parts are back to the first separation.";
  }
}

/**
 * A change that failed: what went wrong and what to do next. A failed change leaves the parts
 * exactly as they were (the engine writes the new result only once everything worked), so the
 * words say so.
 */
export function reworkErrorView(error: AppError, phone: boolean = isAndroidApp()): { title: string; hint: string } {
  const unchanged = "The parts are as they were.";
  if (error.kind === "busy") return { title: "Another track is being separated", hint: `Wait for it to finish, then try again. ${unchanged}` };
  if (error.kind === "engine_not_found" || error.kind === "spawn_failed") {
    return { title: "The engine could not be started", hint: "Check the engine in Settings, then try again." };
  }
  switch (error.engine_error_type) {
    case "model":
      return {
        title: "The model could not be loaded",
        hint: `The first use of a model downloads it: check the internet connection and try again. ${unchanged}`,
      };
    case "separation":
    case "device":
      return {
        title: "The model stopped part-way",
        hint: `If the graphics card ran out of memory, close other programs that use it and try again, or pick a lighter model. ${unchanged}`,
      };
    case "io":
      return {
        title: "The new parts could not be saved",
        hint: `${phone ? "Free some space on the phone, then try again." : "Check the free disk space and try again."} ${unchanged}`,
      };
    case "input":
      return { title: "This change cannot be made", hint: `Pick another model or another part, then try again. ${unchanged}` };
    default:
      return { title: "The change did not finish", hint: `Try again. ${unchanged}` };
  }
}

/**
 * The engine's progress message in a musician's words: model names instead of their ids, "the
 * graphics card" instead of "cuda", "3 of 10 pieces" instead of "chunk 3/10", "saved the bass"
 * instead of "Wrote stems/bass.wav". A message it does not recognise is kept, with any model
 * id or device in it still replaced; one that only repeats the stage's label gives "". The engine
 * log keeps the engine's own words.
 */
export function progressWords(models: ModelList | null, message: string): string {
  const ids = new Set(models?.models.map((m) => m.name) ?? []);
  const model = (id: string) => {
    const name = modelName(models, id);
    return name === "another model" ? id : name;
  };
  const device = deviceWords;
  let m: RegExpMatchArray | null;
  if ((m = message.match(/^Loading (\S+) on (\w+)$/))) return `${model(m[1])}, on ${device(m[2])}`;
  if ((m = message.match(/^(\S+) ready$/)) && ids.has(m[1])) return `${model(m[1])} is ready`;
  if ((m = message.match(/^Separating on (\w+)$/))) return `on ${device(m[1])}`;
  // The stage already says "Reading the audio"; the tool it uses is not the musician's business.
  if (message === "Reading input with ffmpeg" || message === "Reading the file") return "";
  // Float WAV, or 16-bit FLAC (the phone's parts, and the desktop's since the storage prototype);
  // a change's files end in `.e<N>`.
  if ((m = message.match(/^Wrote stems\/(.+?)(?:\.e\d+)?\.(?:wav|flac)$/))) return `saved ${partWords(m[1])}`;
  if (/^Wrote [^/\s]*mix\.(?:wav|flac)$/.test(message)) return "saved the mix";
  let text = message.replace(/^Separating \((\w+)\): /, (_, d: string) => `on ${device(d)}: `);
  text = text.replace(/\bchunk (\d+)\/(\d+)/g, "$1 of $2 pieces");
  text = text.replace(/\((\d+)\/(\d+)\)/g, "($1 of $2)");
  text = text.replace(/\bon (cuda|cpu|mps)\b/gi, (_, d: string) => `on ${device(d)}`);
  text = text.replace(/[A-Za-z0-9_.-]+/g, (word) => (ids.has(word) ? model(word) : word));
  return text;
}
