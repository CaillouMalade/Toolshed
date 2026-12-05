"""Ranking YouTube search results against a known track (from Deezer). Pure functions.

The target is the recording Deezer describes: artist, title, version note, duration. Each
candidate (a search result: title, channel, duration, views...) gets a score from:

- how many words of the title and of the artist it contains,
- how close its duration is (the strongest single sign that it is the same recording),
- signs of an official upload of the studio recording: an auto-generated "<artist> - Topic"
  channel (YouTube's own copy of the label's audio), "official audio", the artist's own or a
  verified channel,
- penalties for other versions: live, cover, remix, karaoke or instrumental, sped up or
  slowed, acoustic, lessons and reactions, hour-long loops. A marker that the Deezer title
  itself carries (a live track, a remix) is not penalised but preferred.

The weights are a judgement, not fitted to data; docs/justification/engine.md section 14
gives the reasoning and what was checked.
"""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass, field

# Version markers: a candidate whose title (or channel) has one that the target lacks is
# probably another recording. Patterns run on normalised text (lower case, no accents).
VERSION_MARKERS: dict[str, tuple[str, ...]] = {
    "live": (r"\blive\b", r"\bin concert\b", r"\bunplugged\b", r"\bconcert\b"),
    "cover": (r"\bcover\b", r"\btribute\b"),
    "remix": (r"\bremix\b", r"\brmx\b", r"\bbootleg\b", r"\bmashup\b", r"\bvip mix\b", r"\bclub mix\b"),
    "karaoke": (r"\bkaraoke\b", r"\binstrumental\b", r"\bbacking track\b", r"\bminus one\b", r"\bno vocals\b"),
    "sped_up": (r"\bsped up\b", r"\bspeed up\b", r"\bslowed\b", r"\breverb\b", r"\bnightcore\b", r"\b8d\b",
                r"\bdaycore\b", r"\bbass boosted\b"),
    "acoustic": (r"\bacoustic\b",),
    "lesson": (r"\btutorial\b", r"\blesson\b", r"\bhow to play\b", r"\breaction\b", r"\breacts\b",
               r"\bplay along\b", r"\bplayalong\b", r"\btabs?\b"),
    "loop": (r"\b\d+ hours?\b", r"\b\d+h\b", r"\bloop\b", r"\bextended\b"),
}

MARKER_LABELS = {
    "live": "live version", "cover": "cover", "remix": "remix", "karaoke": "karaoke or instrumental",
    "sped_up": "sped-up or slowed edit", "acoustic": "acoustic version", "lesson": "lesson or reaction",
    "loop": "loop or extended version",
}

# Words that say nothing about which song it is.
_NOISE = {"the", "a", "an", "and", "of", "official", "audio", "video", "music", "lyrics", "lyric", "hd", "hq",
          "4k", "visualizer", "visualiser", "remastered", "remaster", "version", "original", "mv", "clip",
          "feat", "ft", "featuring", "with", "x", "vs", "prod", "by", "topic"}

DURATION_FULL_S = 2.0      # within this, "same length"
DURATION_NEAR_S = 5.0
DURATION_FAR_S = 10.0
DURATION_WRONG_S = 20.0    # beyond this, almost surely another edit (or an intro, a skit)


def normalise(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = text.replace("&", " and ").replace("’", "'")
    text = re.sub(r"[^\w\s']+", " ", text).replace("_", " ").replace("'", "")
    return re.sub(r"\s+", " ", text).strip()


def tokens(text: str) -> list[str]:
    return [t for t in normalise(text).split() if t not in _NOISE]


def strip_featuring(title: str) -> str:
    """'Song (feat. X)' -> 'Song'; also '[ft. X]' and '- feat. X'."""
    title = re.sub(r"[\(\[][^\)\]]*\b(?:feat|ft|featuring|with)\b\.?[^\)\]]*[\)\]]", " ", title, flags=re.I)
    return re.sub(r"\s[-–]?\s*\b(?:feat|ft|featuring)\b\.?\s.*$", " ", title, flags=re.I).strip()


def markers_in(text: str) -> set[str]:
    norm = normalise(text)
    return {kind for kind, pats in VERSION_MARKERS.items() if any(re.search(p, norm) for p in pats)}


@dataclass
class Target:
    title: str
    artist: str
    duration_s: float | None = None
    version: str = ""                       # Deezer's title_version, e.g. "(Live at Wembley)"
    other_artists: list[str] = field(default_factory=list)

    @property
    def markers(self) -> set[str]:
        return markers_in(f"{self.title} {self.version}")


@dataclass
class Candidate:
    url: str
    title: str
    channel: str = ""
    duration_s: float | None = None
    view_count: int | None = None
    channel_verified: bool = False
    description: str = ""
    thumbnail_url: str | None = None
    id: str | None = None
    live: bool = False

    @classmethod
    def from_search_entry(cls, e: dict) -> "Candidate":
        vid = e.get("id")
        url = e.get("webpage_url") or e.get("url") or (f"https://www.youtube.com/watch?v={vid}" if vid else "")
        if vid and "youtube.com" in url or (vid and "youtu.be" in url):
            url = f"https://www.youtube.com/watch?v={vid}"
        duration = e.get("duration")
        return cls(
            url=url, title=e.get("title") or "", channel=e.get("channel") or e.get("uploader") or "",
            duration_s=float(duration) if isinstance(duration, (int, float)) and duration > 0 else None,
            view_count=e.get("view_count") if isinstance(e.get("view_count"), int) else None,
            channel_verified=bool(e.get("channel_is_verified")), description=e.get("description") or "",
            thumbnail_url=f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg" if vid else None, id=vid,
            live=e.get("live_status") in ("is_live", "is_upcoming", "post_live"),
        )


@dataclass
class Scored:
    candidate: Candidate
    score: float
    confidence: str                         # high, medium or low
    reasons: list[str]                      # what speaks for it, in plain words
    warnings: list[str]                     # what speaks against it
    duration_diff_s: float | None

    def as_dict(self) -> dict:
        c = self.candidate
        return {"url": c.url, "title": c.title, "channel": c.channel, "duration_s": c.duration_s,
                "thumbnail_url": c.thumbnail_url, "score": round(self.score, 1), "confidence": self.confidence,
                "duration_diff_s": None if self.duration_diff_s is None else round(self.duration_diff_s, 1),
                "reasons": self.reasons, "warnings": self.warnings}


def _coverage(wanted: list[str], have: set[str]) -> float:
    return sum(1 for w in wanted if w in have) / len(wanted) if wanted else 0.0


def score(target: Target, cand: Candidate) -> Scored:
    reasons: list[str] = []
    warnings: list[str] = []
    title_words = tokens(strip_featuring(target.title)) or tokens(target.title)
    artist_words = tokens(target.artist)
    channel_norm = normalise(cand.channel)
    topic = channel_norm.endswith(" topic")
    channel_name = normalise(re.sub(r"\s*-\s*topic\s*$", "", cand.channel, flags=re.I))
    have = set(tokens(cand.title)) | set(tokens(cand.channel))
    title_have = set(tokens(cand.title))

    title_cov = _coverage(title_words, title_have | (set(tokens(cand.channel)) if topic else set()))
    artist_cov = _coverage(artist_words, have)
    s = 35.0 * title_cov + 20.0 * artist_cov
    if title_cov == 1.0:
        reasons.append("same title")
    elif title_cov < 0.5:
        warnings.append("title differs")
    if artist_cov == 1.0:
        reasons.append("same artist")
    elif artist_cov < 0.5:
        warnings.append("artist not named")

    # Duration: the strongest single sign of the same recording.
    diff = None
    if target.duration_s and cand.duration_s:
        diff = abs(cand.duration_s - target.duration_s)
        if diff <= DURATION_FULL_S:
            s += 25
            reasons.append("same length")
        elif diff <= DURATION_NEAR_S:
            s += 18
            reasons.append(f"length within {math.ceil(diff)} s")
        elif diff <= DURATION_FAR_S:
            s += 8
            warnings.append(f"{round(diff)} s longer" if cand.duration_s > target.duration_s else f"{round(diff)} s shorter")
        elif diff <= DURATION_WRONG_S:
            warnings.append(f"{round(diff)} s longer" if cand.duration_s > target.duration_s else f"{round(diff)} s shorter")
        else:
            s -= 25
            warnings.append(f"length differs by {_mmss(diff)}")

    # Signs of the official studio recording.
    if topic:
        s += 10
        reasons.append("YouTube's official audio copy (Topic channel)")
        if channel_name == normalise(target.artist):
            s += 5
    elif "provided to youtube by" in normalise(cand.description):
        s += 10
        reasons.append("official audio copy (provided by the label)")
    title_norm = normalise(cand.title)
    if re.search(r"\bofficial (?:hd )?audio\b", title_norm):
        s += 8
        reasons.append("official audio")
    elif re.search(r"\bofficial (?:music )?video\b", title_norm):
        s += 3
        reasons.append("official video")
    elif re.search(r"\baudio\b", title_norm):
        s += 3
    if not topic and channel_name and channel_name == normalise(target.artist):
        s += 6
        reasons.append("the artist's channel")
    if "vevo" in channel_norm:
        s += 4
    if cand.channel_verified:
        s += 3
    if cand.view_count:
        s += min(3.0, math.log10(cand.view_count + 1) / 3)

    # Other versions.
    wanted = target.markers
    found = markers_in(f"{cand.title} {cand.channel}") - ({"acoustic"} if "acoustic" in normalise(target.artist) else set())
    unwanted = sorted(found - wanted)
    for i, kind in enumerate(unwanted):
        s -= 35 if i == 0 else 10
        warnings.append(MARKER_LABELS[kind])
    for kind in sorted(found & wanted):
        s += 5
        reasons.append(f"{MARKER_LABELS[kind]}, as on Deezer")
    for kind in sorted(wanted - found):
        s -= 8
        warnings.append(f"not marked as {MARKER_LABELS[kind]}")
    if cand.live:
        s -= 100
        warnings.append("live stream")

    if title_cov == 1.0 and artist_cov == 1.0 and diff is not None and diff <= 3 and not unwanted and not cand.live:
        confidence = "high"
    elif title_cov >= 0.6 and artist_cov >= 0.5 and (diff is None or diff <= DURATION_FAR_S) and not unwanted \
            and not cand.live:
        confidence = "medium"
    else:
        confidence = "low"
    return Scored(cand, s, confidence, reasons, warnings, diff)


def rank(target: Target, candidates: list[Candidate]) -> list[Scored]:
    """Best first. Duplicate URLs are kept once; live streams are dropped."""
    seen: set[str] = set()
    scored = []
    for c in candidates:
        if not c.url or c.url in seen or c.live:
            continue
        seen.add(c.url)
        scored.append(score(target, c))
    # Score first; then the smaller duration difference; then the original search order.
    order = {id(s): i for i, s in enumerate(scored)}
    return sorted(scored, key=lambda s: (-round(s.score, 6),
                                         s.duration_diff_s if s.duration_diff_s is not None else 1e9, order[id(s)]))


def search_query(target: Target) -> str:
    title = strip_featuring(target.title) or target.title
    version = target.version.strip("()[] ") if target.version and normalise(target.version) not in normalise(title) else ""
    return " ".join(p for p in (target.artist, "-", title, version) if p).strip()


def _mmss(seconds: float) -> str:
    seconds = int(round(seconds))
    return f"{seconds // 60}:{seconds % 60:02d}" if seconds >= 60 else f"{seconds} s"
