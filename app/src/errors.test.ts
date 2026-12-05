import { describe, expect, it } from "vitest";
import type { AppError, AppErrorKind } from "./contract";
import { errorMessage, explainError } from "./errors";

const err = (kind: AppErrorKind, message = "m", engine_error_type?: string): AppError => ({ kind, message, engine_error_type });

describe("explainError", () => {
  it("names what failed for every error kind", () => {
    const kinds: AppErrorKind[] = ["engine_not_found", "spawn_failed", "engine_failed", "cancelled", "bad_result", "busy", "invalid_input", "io"];
    const titles = kinds.map((k) => explainError(err(k)).title);
    expect(titles.every((t) => t.length > 0)).toBe(true);
    // No kind falls back to the generic title (it is left for a kind this app does not know yet).
    expect(titles.filter((t) => t === "Something went wrong")).toHaveLength(0);
    expect(explainError(err("io"))).toMatchObject({ title: "A file could not be read or written" });
  });

  it("sends engine setup problems to Settings", () => {
    expect(explainError(err("engine_not_found"))).toMatchObject({ showSettings: true, canRetry: true });
    // Each build's Settings shows its own route: Set up the engine, or the scripts in a development build.
    expect(explainError(err("engine_not_found")).hint).toBe("Open Settings to set the engine up, or to point the app at an engine installed another way.");
    expect(explainError(err("spawn_failed")).showSettings).toBe(true);
    expect(explainError(err("bad_result")).showSettings).toBe(false);
  });

  it("uses the engine's error type when there is one", () => {
    const decode = explainError(err("engine_failed", "ffmpeg found no audio stream in input (stage: decode)", "decode"));
    expect(decode.title).toMatch(/No audio/);
    expect(decode.canRetry).toBe(false); // the same file will fail the same way
    expect(explainError(err("engine_failed", "x", "model"))).toMatchObject({ showSettings: true, canRetry: true });
    expect(explainError(err("engine_failed", "x", "device")).hint).toMatch(/--device cuda/);
    expect(explainError(err("engine_failed", "x", "separation")).hint).toMatch(/--device cpu/);
    expect(explainError(err("engine_failed", "x", "io")).hint).toMatch(/disk space/);
    expect(explainError(err("engine_failed", "x", "input")).canRetry).toBe(false);
  });

  it("explains rejected options and plain crashes differently", () => {
    const rejected = explainError(err("engine_failed", 'The engine rejected its arguments (exit code 2). It may not know the model "x".'));
    expect(rejected).toMatchObject({ title: "The engine did not accept its options", showSettings: true });
    const crash = explainError(err("engine_failed", "The engine stopped unexpectedly (exit code 3)."));
    expect(crash).toMatchObject({ title: "The engine stopped unexpectedly", showSettings: false, canRetry: true });
    // An unknown future error type still gets a sensible panel.
    expect(explainError(err("engine_failed", "boom", "quota")).title).toBe("The engine stopped unexpectedly");
  });

  it("does not offer a retry for a file that cannot be used", () => {
    expect(explainError(err("invalid_input"))).toMatchObject({ canRetry: false, showSettings: false });
  });
});

describe("errorMessage", () => {
  it("reads the message of errors and error-like objects", () => {
    expect(errorMessage(new Error("a"))).toBe("a");
    expect(errorMessage({ kind: "io", message: "b" })).toBe("b");
    expect(errorMessage("c")).toBe("c");
    expect(errorMessage({ message: 5 })).toBe("[object Object]");
  });
});

describe("link errors", () => {
  it("explains a failed fetch by its reason, without sending the user to Settings", () => {
    const view = explainError({ kind: "engine_failed", message: "Video unavailable. This video is private (stage: fetch)", engine_error_type: "source", reason: "private" });
    expect(view).toMatchObject({ title: "This video is private", canRetry: false, showSettings: false });
    expect(explainError({ kind: "engine_failed", message: "offline", engine_error_type: "network", reason: "network" }).canRetry).toBe(true);
  });

  it("tells a bad link from a bad file", () => {
    expect(explainError(err("invalid_input", "Not a usable link: ftp://x")).title).toBe("This link cannot be used");
    expect(explainError(err("invalid_input", "No such file")).title).toBe("This file cannot be used");
  });
});
