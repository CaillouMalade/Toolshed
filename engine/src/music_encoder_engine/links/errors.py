"""Link failures: one exception with a `reason` code, mapped onto the contract's error types.

`reason` values (CONTRACT.md, "Links"): network, private, unavailable, age_restricted,
geo_blocked, login_required, drm, drm_site, unsupported, live, too_long, not_found, no_match,
collection, rate_limited, site_changed. `network` is error_type `network`; every other reason
is error_type `source`.
"""

from __future__ import annotations

from ..errors import EngineError


class LinkError(EngineError):
    def __init__(self, message: str, reason: str, stage: str | None = None):
        super().__init__(message, "network" if reason == "network" else "source", stage, reason)

    def at(self, stage: str) -> "LinkError":
        if self.stage is None:
            self.stage = stage
        return self
