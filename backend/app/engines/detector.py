"""Strict YouTube URL detector and parser for KengDown."""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import parse_qs, urlparse

YOUTUBE_HOSTS = {
    "youtube.com",
    "m.youtube.com",
    "music.youtube.com",
    "youtu.be",
    "youtube-nocookie.com",
}

VIDEO_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{11}$")


class NonYouTubeURLError(ValueError):
    """Raised when a URL is not a valid YouTube video, Shorts, Music, or playlist link."""


@dataclass(frozen=True)
class YouTubeTarget:
    url: str
    kind: str  # "video" | "shorts" | "music" | "live" | "playlist"
    platform_label: str
    video_id: str | None = None
    playlist_id: str | None = None


def parse_youtube_url(url: str) -> YouTubeTarget:
    """Validate and classify a YouTube URL; raise NonYouTubeURLError for any other site."""
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    host = (parsed.hostname or "").lower().removeprefix("www.")

    if host not in YOUTUBE_HOSTS:
        raise NonYouTubeURLError(
            "รองรับเฉพาะลิงก์ YouTube เท่านั้น (youtube.com, youtu.be, music.youtube.com)"
        )

    path = parsed.path or ""
    parts = [p for p in path.strip("/").split("/") if p]
    qs = parse_qs(parsed.query)
    playlist_id = qs.get("list", [None])[0]
    video_id: str | None = None
    kind = "video"

    if host == "youtu.be":
        if parts and VIDEO_ID_RE.match(parts[0]):
            video_id = parts[0]
    else:
        if parts and parts[0] == "watch":
            cand = qs.get("v", [None])[0]
            if cand and VIDEO_ID_RE.match(cand):
                video_id = cand
        elif len(parts) >= 2 and parts[0] in ("shorts", "live", "embed", "v"):
            if VIDEO_ID_RE.match(parts[1]):
                video_id = parts[1]
            if parts[0] == "shorts":
                kind = "shorts"
            elif parts[0] == "live":
                kind = "live"
        elif parts and parts[0] == "playlist" and playlist_id:
            kind = "playlist"

    if not video_id and not playlist_id:
        raise NonYouTubeURLError(
            "ไม่พบรหัสวิดีโอหรือเพลย์ลิสต์ในลิงก์ YouTube กรุณาวางลิงก์วิดีโอ Shorts หรือเพลย์ลิสต์"
        )

    if host == "music.youtube.com" and kind == "video":
        kind = "music"

    labels = {
        "video": "YouTube",
        "shorts": "YouTube Shorts",
        "music": "YouTube Music",
        "live": "YouTube Live",
        "playlist": "YouTube Playlist",
    }

    return YouTubeTarget(
        url=cleaned,
        kind=kind,
        platform_label=labels.get(kind, "YouTube"),
        video_id=video_id,
        playlist_id=playlist_id,
    )
