import type { ReactNode } from "react";
import { SCRIBBLE_BOX, SCRIBBLE_PATH } from "../design/scribble";

/**
 * Its text scribbled out in pencil (design/scribble.ts): a part that is not in the track. The
 * text stays readable under the strokes and is what screen readers hear; say "not detected"
 * beside it, the scribble is not the only sign.
 */
export function Scribbled({ children }: { children: ReactNode }) {
  return (
    <span className="scribbled">
      {children}
      <svg className="scribble" viewBox={`0 0 ${SCRIBBLE_BOX.width} ${SCRIBBLE_BOX.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <path d={SCRIBBLE_PATH} vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}
