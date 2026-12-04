// Reading the "extra engine options" the way the engine's argument parser will.
//
// The app passes these options to the engine untouched. It only reads two of them, to tell
// the user what will really run: `--model` (it overrides the model picked in Settings) and
// `--device` (on the processor the engine's default model is a different, faster one).

import type { ModelList } from "./contract";

/** Options of `music-encoder-engine process` that take a value (engine/CONTRACT.md). */
const VALUE_OPTIONS = ["--out", "--device", "--model"] as const;
/** Every option of `process`: Python's argparse accepts any prefix that matches only one. */
const ALL_OPTIONS = [...VALUE_OPTIONS, "--json", "--help"];

/**
 * The value the engine will use for `option`, or null if the arguments do not set it.
 * Understands `--model x`, `--model=x` and unambiguous prefixes (`--mod x`); as in argparse
 * the last one wins.
 */
export function optionValue(args: readonly string[], option: (typeof VALUE_OPTIONS)[number]): string | null {
  let value: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("--") || arg.length < 3) continue;
    const eq = arg.indexOf("=");
    const key = eq === -1 ? arg : arg.slice(0, eq);
    const matches = ALL_OPTIONS.filter((o) => o === key || o.startsWith(key));
    const exact = ALL_OPTIONS.includes(key);
    if (!(exact ? key === option : matches.length === 1 && matches[0] === option)) {
      // Another option that takes a value: its value is not an option, skip it.
      const other = exact ? key : matches.length === 1 ? matches[0] : null;
      if (eq === -1 && other && (VALUE_OPTIONS as readonly string[]).includes(other)) i++;
      continue;
    }
    if (eq !== -1) value = arg.slice(eq + 1);
    else if (i + 1 < args.length) value = args[++i];
  }
  return value;
}

/**
 * The model the engine runs when none is chosen, given the extra options: on a run forced
 * onto the processor (`--device cpu`) it is the engine's `default_cpu` when it names one.
 */
export function effectiveDefault(list: ModelList, extraArgs: readonly string[]): string | null {
  if (optionValue(extraArgs, "--device") === "cpu" && list.default_cpu) return list.default_cpu;
  return list.default;
}
