import { expect, it, vi } from "vitest";
import { renderMix } from "./exportMix";

const sent = vi.hoisted(() => vi.fn());
vi.mock("./pitchExport.worker.ts?worker", () => ({
  default: class BlockedWorker {
    onerror?: (e: { message: string }) => void;
    constructor() {
      queueMicrotask(() => this.onerror?.({ message: "blocked" }));
    }
    postMessage = sent;
    terminate() {}
  },
}));

it("keeps the summed channels attached until worker startup succeeds", async () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const channels = [Float32Array.from({ length: 8192 }, (_, i) => Math.sin(i / 20))];
    const stems = [{ name: "guitar", channels }];
    const settings = { gains: {}, speed: 0.8, keepPitch: true };
    const direct = await renderMix(stems, settings, 44100, { worker: false });
    const fallback = await renderMix(stems, settings, 44100, { worker: true });
    expect(sent).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("failed to start"), "blocked");
    expect(fallback).toEqual(direct);
  } finally {
    log.mockRestore();
  }
});
