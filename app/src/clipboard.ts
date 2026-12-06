// Copy text to the clipboard. The Clipboard API first; where the webview refuses it (WebKit on
// macOS can, outside a secure context or without a permission), the older copy command on a
// hidden text box, which a click is allowed to use. False when neither worked: the caller shows
// the text to copy by hand.

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // refused: try the copy command
  }
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const box = document.createElement("textarea");
  box.value = text;
  box.setAttribute("readonly", "");
  box.setAttribute("aria-hidden", "true");
  box.style.position = "fixed";
  box.style.inset = "0 auto auto 0";
  box.style.opacity = "0";
  document.body.appendChild(box);
  try {
    box.select();
    return typeof document.execCommand === "function" && document.execCommand("copy");
  } catch {
    return false;
  } finally {
    box.remove();
    before?.focus({ preventScroll: true });
  }
}
