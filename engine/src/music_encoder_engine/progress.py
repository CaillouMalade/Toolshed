"""Progress events. In JSON mode: one JSON object per line on the event stream (see CONTRACT.md)."""

from __future__ import annotations

import json
from typing import TextIO

# Overall percent range covered by each stage (CONTRACT.md). `fetch` only happens when the
# input is a link; `decode` then moves from 4 to 5, because the percent never goes back.
STAGES: dict[str, tuple[float, float]] = {
    "start": (0.0, 0.0),
    "fetch": (0.0, 4.0),
    "decode": (0.0, 5.0),
    "load_model": (5.0, 10.0),
    "separate": (10.0, 85.0),
    "write": (85.0, 90.0),
    "describe": (90.0, 99.0),
    "done": (100.0, 100.0),
}


class Reporter:
    def __init__(self, stream: TextIO, json_mode: bool):
        self.stream = stream
        self.json_mode = json_mode
        self.percent = 0.0
        self.stage = "start"

    def _emit(self, payload: dict) -> None:
        if self.json_mode:
            self.stream.write(json.dumps(payload, ensure_ascii=True) + "\n")
        else:
            self.stream.write(f"[{payload['percent']:5.1f}%] {payload['stage']}: {payload['message']}\n")
        self.stream.flush()

    def update(self, stage: str, fraction: float, message: str, **extra) -> None:
        """`fraction` is progress within `stage`, 0 to 1. Overall percent never decreases.
        `extra` adds optional fields the contract allows on that event (`duration_s`)."""
        lo, hi = STAGES[stage]
        pct = lo + (hi - lo) * min(max(fraction, 0.0), 1.0)
        self.percent = round(max(self.percent, pct), 1)
        self.stage = stage
        self._emit({"event": "progress", "stage": stage, "percent": self.percent, "message": message, **extra})

    def done(self, result_path: str, message: str) -> None:
        self.percent = 100.0
        self._emit({"event": "done", "stage": "done", "percent": 100, "message": message,
                    "result_path": result_path})

    def error(self, stage: str, message: str, error_type: str, reason: str | None = None) -> None:
        payload = {"event": "error", "stage": stage, "percent": self.percent, "message": message,
                   "error_type": error_type}
        if reason:
            payload["reason"] = reason
        self._emit(payload)
