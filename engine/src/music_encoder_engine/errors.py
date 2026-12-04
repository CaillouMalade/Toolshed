"""One exception type that carries the contract's `error_type` and the failing stage."""

from __future__ import annotations


class EngineError(Exception):
    """A failure the engine reports to the app. `error_type` is one of the contract categories:
    input, decode, device, model, separation, io, internal."""

    def __init__(self, message: str, error_type: str, stage: str | None = None):
        super().__init__(message)
        self.message = message
        self.error_type = error_type
        self.stage = stage
