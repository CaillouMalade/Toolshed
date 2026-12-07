// Work that can wait until the page has been drawn once (main.tsx).

/** Runs `fn` once a frame has been drawn and the page is idle (WebKit has no idle callback). */
export function afterFirstPaint(fn: () => void, win: Pick<Window, "requestAnimationFrame" | "setTimeout"> & { requestIdleCallback?: Window["requestIdleCallback"] } = window): void {
  win.requestAnimationFrame(() =>
    win.setTimeout(() => {
      if (win.requestIdleCallback) win.requestIdleCallback(fn, { timeout: 1000 });
      else win.setTimeout(fn, 100);
    }, 0),
  );
}
