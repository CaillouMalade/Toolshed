import { describe, expect, it } from "vitest";
import { afterFirstPaint } from "./afterFirstPaint";

/** A window whose frame, timers and idle callbacks run only when the test says so. */
function fakeWindow(idle: boolean) {
  const queue: { kind: string; fn: () => void }[] = [];
  const win = {
    requestAnimationFrame: (fn: FrameRequestCallback) => (queue.push({ kind: "frame", fn: () => fn(0) }), 1),
    setTimeout: ((fn: () => void) => (queue.push({ kind: "timeout", fn }), 1)) as unknown as Window["setTimeout"],
    ...(idle ? { requestIdleCallback: ((fn: () => void) => (queue.push({ kind: "idle", fn }), 1)) as unknown as Window["requestIdleCallback"] } : {}),
  };
  const step = () => queue.shift()!;
  return { win, queue, step };
}

describe("afterFirstPaint", () => {
  it("waits for a drawn frame, then a task, then the page to be idle", () => {
    const { win, step } = fakeWindow(true);
    let ran = false;
    afterFirstPaint(() => (ran = true), win);
    const kinds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const s = step();
      kinds.push(s.kind);
      s.fn();
    }
    expect(kinds).toEqual(["frame", "timeout", "idle"]);
    expect(ran).toBe(true);
  });

  it("falls back to a short timeout where there is no idle callback (WebKit)", () => {
    const { win, step, queue } = fakeWindow(false);
    let ran = false;
    afterFirstPaint(() => (ran = true), win);
    step().fn(); // the frame
    step().fn(); // the task after it
    expect(ran).toBe(false);
    expect(queue.map((q) => q.kind)).toEqual(["timeout"]);
    step().fn();
    expect(ran).toBe(true);
  });
});
