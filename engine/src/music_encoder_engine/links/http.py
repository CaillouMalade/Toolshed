"""A small HTTP client on the standard library: the Deezer API, short links and thumbnails.

Every network failure becomes a `LinkError` with reason `network` (no connection, DNS,
timeout) or a source reason (404, 403...). Tests replace `Http` with a fake; nothing in the
test suite opens a connection.
"""

from __future__ import annotations

import json
import socket
import ssl
import urllib.error
import urllib.request
from dataclasses import dataclass

from .errors import LinkError

TIMEOUT_S = 15
# A plain client name: no user or machine detail is sent.
USER_AGENT = "Mozilla/5.0 (compatible; music-encoder-engine)"


@dataclass
class Response:
    url: str            # after redirects
    content_type: str
    body: bytes


class Http:
    def __init__(self, timeout: float = TIMEOUT_S):
        self.timeout = timeout

    def get(self, url: str, max_bytes: int = 2_000_000) -> Response:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept-Language": "en"})
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                body = resp.read(max_bytes + 1)
                if len(body) > max_bytes:
                    raise LinkError(f"The answer from {_host(url)} was larger than expected.", "unavailable")
                return Response(resp.geturl(), resp.headers.get("Content-Type", ""), body)
        except urllib.error.HTTPError as exc:
            raise http_status_error(exc.code, url) from None
        except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, ssl.SSLError) as exc:
            raise network_error(url, exc) from None

    def get_json(self, url: str) -> dict:
        resp = self.get(url)
        try:
            data = json.loads(resp.body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise LinkError(f"{_host(url)} sent an answer that is not JSON.", "unavailable") from None
        if not isinstance(data, dict):
            raise LinkError(f"{_host(url)} sent an unexpected answer.", "unavailable")
        return data


def _host(url: str) -> str:
    from .urls import host_of

    return host_of(url) or url


def network_error(url: str, exc: BaseException) -> LinkError:
    reason = getattr(exc, "reason", exc)
    if isinstance(reason, ssl.SSLError):
        detail = "a secure connection could not be made"
    elif isinstance(reason, (socket.timeout, TimeoutError)) or "timed out" in str(reason):
        detail = "the connection timed out"
    elif isinstance(reason, socket.gaierror):
        detail = "the name could not be looked up"
    else:
        detail = str(reason) or type(reason).__name__
    return LinkError(f"No connection to {_host(url)} ({detail}). Check the internet connection.", "network")


def http_status_error(code: int, url: str) -> LinkError:
    if code == 404:
        return LinkError(f"Nothing was found at this link ({_host(url)} answered 404).", "not_found")
    if code == 429:
        return LinkError(f"{_host(url)} is refusing requests for now (too many). Wait a little and try again.",
                         "rate_limited")
    if code in (401, 403):
        return LinkError(f"{_host(url)} refused access (HTTP {code}).", "login_required")
    return LinkError(f"{_host(url)} answered with an error (HTTP {code}).", "unavailable")
