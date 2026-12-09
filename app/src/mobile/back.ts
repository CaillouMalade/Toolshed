// Android's back button (Tauri's `onBackButtonPress`): it closes what is on top, a menu, then a
// dialog, then leaves a track's page for the start screen and its library. Where there is
// nothing to go back from, the page does not listen, and the shell puts the app away
// (MainActivity.kt), so a separation or the music carries on.

import { useEffect, useRef, useState } from "react";
import { onBackButtonPress } from "@tauri-apps/api/app";

/** An open menu or dialog, which back closes the way Escape does. */
const OVERLAY = 'dialog[open], [role="menu"]';

/** Close the menu or the top dialog as Escape would; false when there is none. */
export function closeTop(doc: Document = document): boolean {
  const menu = doc.querySelector<HTMLElement>('[role="menu"]');
  if (menu) {
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    return true;
  }
  const dialogs = doc.querySelectorAll<HTMLDialogElement>("dialog[open]");
  const top = dialogs[dialogs.length - 1];
  if (!top) return false;
  // Modal.tsx closes on `cancel` (unless something running keeps it open).
  top.dispatchEvent(new Event("cancel", { cancelable: true }));
  return true;
}

/** Whether a menu or dialog is open anywhere on the page (they belong to their components). */
export function useOverlayOpen(watch: boolean): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!watch) return;
    const check = () => setOpen(document.querySelector(OVERLAY) !== null);
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
    return () => observer.disconnect();
  }, [watch]);
  return watch && open;
}

/** Listen to the back button while `active`; `onBack` is read when it is pressed. */
export function useBackButton(active: boolean, onBack: () => void): void {
  const handler = useRef(onBack);
  handler.current = onBack;
  useEffect(() => {
    if (!active) return;
    let gone = false;
    let unregister: (() => void) | null = null;
    onBackButtonPress(() => handler.current()).then(
      (listener) => {
        if (gone) void listener.unregister();
        else unregister = () => void listener.unregister();
      },
      () => {},
    );
    return () => {
      gone = true;
      unregister?.();
    };
  }, [active]);
}
