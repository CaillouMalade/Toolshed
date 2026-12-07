import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "./Icon";

interface Props {
  /** id of the heading inside `children` that names the dialog. */
  titleId: string;
  /** What the corner button closes, for its accessible name: "Close settings". */
  closeLabel: string;
  className?: string;
  onClose: () => void;
  /** False while something is running that must not be interrupted by Escape or a click outside. */
  canClose?: boolean;
  /** id of the control to start on instead of the title, when opening the dialog was asking
   *  for it ("New track" goes straight to the search field). */
  initialFocus?: string;
  /** id of the control the focus goes back to when what opened the dialog is gone (a menu item
   *  closes with its menu): the menu's button. */
  returnFocus?: string;
  children: ReactNode;
}

/**
 * A modal dialog on the native <dialog> element, opened with showModal(): the browser keeps
 * the keyboard focus inside it, makes the page behind it inert and sends Escape as a `cancel`
 * event. Focus goes back to whatever opened the dialog when it closes.
 */
export function Modal({ titleId, closeLabel, className, onClose, canClose = true, initialFocus, returnFocus, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // The page itself is no opener: a menu item that opened the dialog has already gone with its
    // menu when this runs, and the focus fell to the body.
    const active = document.activeElement;
    const opener = active instanceof HTMLElement && active !== document.body ? active : null;
    if (!dialog.open) dialog.showModal();
    // Start on the title, not on the first control: a screen reader then reads what opened,
    // and a key pressed straight away cannot change a field nobody looked at yet.
    const first = initialFocus ? document.getElementById(initialFocus) : null;
    const title = document.getElementById(titleId);
    if (first) first.focus();
    else if (title) {
      title.tabIndex = -1;
      title.focus();
    }
    return () => {
      if (dialog.open) dialog.close();
      if (opener?.isConnected) opener.focus();
      else if (returnFocus) document.getElementById(returnFocus)?.focus();
    };
  }, [titleId, initialFocus, returnFocus]);

  return (
    <dialog
      ref={ref}
      className={className ? `sketch dialog ${className}` : "sketch dialog"}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // Escape: React decides whether the dialog goes away, never the browser on its own.
        // A dialog opened from inside another one (a confirmation) closes alone: React would
        // otherwise pass the event on to the outer dialog too.
        e.preventDefault();
        e.stopPropagation();
        if (canClose) onClose();
      }}
      onClick={(e) => {
        // A click on the dimmed page lands on the <dialog> itself, outside its box.
        if (!canClose || e.target !== e.currentTarget) return;
        const box = e.currentTarget.getBoundingClientRect();
        const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
        if (!inside) onClose();
      }}
    >
      <button type="button" className="btn btn-icon btn-ghost btn-sm dialog-close" aria-label={closeLabel} disabled={!canClose} onClick={onClose}>
        <Icon name="close" />
      </button>
      <div className="dialog-scroll">{children}</div>
    </dialog>
  );
}
