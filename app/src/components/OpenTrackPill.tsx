// The top bar's way to another track, once one is open: one hand-drawn pill split by a pencil
// line. "Library" (left) opens the tracks already separated; "New track" (right) goes straight
// to the search and link field, focused. v0.2 had one "Open a track" button and a dialog that
// held both, with the library under the field.

import { Icon } from "./Icon";

export function OpenTrackPill({ disabled, onLibrary, onNew }: { disabled: boolean; onLibrary: () => void; onNew: () => void }) {
  return (
    <div className="split-pill" role="group" aria-label="Tracks" data-testid="open-track">
      <button type="button" className="btn btn-sm split-half" onClick={onLibrary} disabled={disabled} data-testid="open-library">
        <Icon name="shelf" size={18} />
        Library
      </button>
      <span className="split-line" aria-hidden="true" />
      <button type="button" className="btn btn-sm split-half" onClick={onNew} disabled={disabled} data-testid="open-new">
        <Icon name="plus" size={18} />
        New track
      </button>
    </div>
  );
}
