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
  children: ReactNode;
}

/**
 * A modal dialog on the native <dialog> element, opened with showModal(): the browser keeps
 * the keyboard focus inside it, makes the page behind it inert and sends Escape as a `cancel`
 * event. Focus goes back to whatever opened the dialog when it closes.
 */
export function Modal({ titleId, closeLabel, className, onClose, canClose = true, initialFocus, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
    };
  }, [titleId, initialFocus]);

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
