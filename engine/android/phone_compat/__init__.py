"""What the desktop engine imports but the phone's Python does not have (docs/mobile/PARITY.md).

`install()` registers these modules under the names the engine imports (librosa, scipy.ndimage,
scipy.signal, pyloudnorm, soundfile), so the engine's own files run on the phone unchanged.
Only the phone calls it: on the desktop the real libraries are there, and the tests import
these modules by their own names.
"""

from __future__ import annotations

import sys
import types


def install() -> None:
    from . import librosa, pyloudnorm, scipy_ndimage, scipy_signal, soundfile

    sys.modules.setdefault("librosa", librosa)
    for name, mod in librosa.SUBMODULES.items():
        sys.modules.setdefault(f"librosa.{name}", mod)
    scipy = types.ModuleType("scipy")
    scipy.__path__ = []  # a package, so "import scipy.signal" looks in sys.modules
    scipy.ndimage = scipy_ndimage
    scipy.signal = scipy_signal
    sys.modules.setdefault("scipy", scipy)
    sys.modules.setdefault("scipy.ndimage", scipy_ndimage)
    sys.modules.setdefault("scipy.signal", scipy_signal)
    sys.modules.setdefault("pyloudnorm", pyloudnorm)
    sys.modules.setdefault("soundfile", soundfile)
