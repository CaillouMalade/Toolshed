"""Links instead of files: resolve a page (or a Deezer track) and fetch its audio with yt-dlp.

    urls.py     is this a link, and which site
    http.py     small HTTP client (Deezer API, short links, thumbnails)
    deezer.py   Deezer's public API: track details, album and playlist track lists
    ranking.py  rank YouTube search results against a Deezer track (pure)
    ytdlp.py    the yt-dlp calls and the mapping of its errors
    resolve.py  `resolve`: what would be fetched, without downloading
    fetch.py    the `fetch` stage of `process <link>`
"""

from .errors import LinkError
from .urls import looks_like_link

__all__ = ["LinkError", "looks_like_link"]
