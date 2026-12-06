"""URL platform and engine classifier for KengDown."""

from __future__ import annotations

import re
from dataclasses import dataclass
from urllib.parse import urlparse


@dataclass(frozen=True)
class DetectedTarget:
    platform: str
    platform_label: str
    preferred_engine: str  # "yt-dlp" | "telegram" | "filehost" | "direct" | "webpage"


DIRECT_FILE_EXTENSIONS = {
    ".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".zst",
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".csv", ".txt", ".epub",
    ".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v", ".flv", ".ts",
    ".mp3", ".m4a", ".wav", ".flac", ".ogg", ".opus", ".aac",
    ".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".avif", ".bmp", ".tiff",
    ".apk", ".ipa", ".exe", ".msi", ".dmg", ".pkg", ".deb", ".rpm", ".iso", ".bin", ".img",
    ".json", ".xml", ".sql", ".wasm", ".ttf", ".otf", ".woff2",
}

MEDIA_HOST_MAP: list[tuple[tuple[str, ...], str, str]] = [
    (("youtube.com", "youtu.be", "music.youtube.com"), "youtube", "YouTube"),
    (("x.com", "twitter.com", "fxtwitter.com", "vxtwitter.com", "fixupx.com"), "x", "X (Twitter)"),
    (("tiktok.com", "vm.tiktok.com", "vt.tiktok.com"), "tiktok", "TikTok"),
    (("instagram.com", "instagr.am"), "instagram", "Instagram"),
    (("facebook.com", "fb.watch", "fb.com", "m.facebook.com"), "facebook", "Facebook"),
    (("reddit.com", "redd.it", "v.redd.it"), "reddit", "Reddit"),
    (("twitch.tv", "clips.twitch.tv"), "twitch", "Twitch"),
    (("vimeo.com", "player.vimeo.com"), "vimeo", "Vimeo"),
    (("bilibili.com", "b23.tv", "bilibili.tv"), "bilibili", "Bilibili"),
    (("soundcloud.com", "on.soundcloud.com"), "soundcloud", "SoundCloud"),
    (("dailymotion.com", "dai.ly"), "dailymotion", "Dailymotion"),
    (("pinterest.com", "pin.it"), "pinterest", "Pinterest"),
    (("threads.net", "threads.com"), "threads", "Threads"),
    (("bandcamp.com",), "bandcamp", "Bandcamp"),
    (("kick.com",), "kick", "Kick"),
    (("rumble.com",), "rumble", "Rumble"),
    (("loom.com",), "loom", "Loom"),
    (("streamable.com",), "streamable", "Streamable"),
]

FILEHOST_MAP: list[tuple[tuple[str, ...], str, str]] = [
    (("mediafire.com",), "mediafire", "MediaFire"),
    (("gofile.io",), "gofile", "Gofile"),
    (("pixeldrain.com", "pixeldrain.net"), "pixeldrain", "Pixeldrain"),
    (("drive.google.com", "docs.google.com", "drive.usercontent.google.com"), "gdrive", "Google Drive"),
    (("dropbox.com", "dl.dropboxusercontent.com"), "dropbox", "Dropbox"),
    (("onedrive.live.com", "1drv.ms"), "onedrive", "OneDrive"),
    (("mega.nz", "mega.co.nz"), "mega", "MEGA"),
    (("krakenfiles.com",), "krakenfiles", "Krakenfiles"),
    (("buzzheavier.com",), "buzzheavier", "Buzzheavier"),
    (("github.com", "raw.githubusercontent.com", "objects.githubusercontent.com"), "github", "GitHub"),
    (("sourceforge.net",), "sourceforge", "SourceForge"),
    (("huggingface.co",), "huggingface", "Hugging Face"),
    (("archive.org",), "archive", "Internet Archive"),
]

TELEGRAM_HOSTS = ("t.me", "telegram.me", "telegram.dog")


def _host_matches(host: str, domains: tuple[str, ...]) -> bool:
    for d in domains:
        if host == d or host.endswith(f".{d}"):
            return True
    return False


def detect_target(url: str) -> DetectedTarget:
    """Classify a URL to pick the optimal inspection & download engine."""
    parsed = urlparse(url.strip())
    host = (parsed.hostname or "").lower().removeprefix("www.")
    path = (parsed.path or "").lower()

    if _host_matches(host, TELEGRAM_HOSTS):
        return DetectedTarget("telegram", "Telegram", "telegram")

    for domains, slug, label in FILEHOST_MAP:
        if _host_matches(host, domains):
            # GitHub raw/releases/archive are filehost; regular pages fall through nicely
            if slug == "github" and not any(
                seg in path for seg in ("/releases/", "/raw/", "/archive/", "/blob/")
            ) and host == "github.com":
                return DetectedTarget("github", "GitHub", "filehost")
            return DetectedTarget(slug, label, "filehost")

    for domains, slug, label in MEDIA_HOST_MAP:
        if _host_matches(host, domains):
            return DetectedTarget(slug, label, "yt-dlp")

    # Direct file extension heuristic
    ext_match = re.search(r"(\.[a-z0-9]{2,5})$", path)
    if ext_match and ext_match.group(1) in DIRECT_FILE_EXTENSIONS:
        return DetectedTarget("direct", "ลิงก์ไฟล์ตรง", "direct")

    # Unknown web page — backend probes Content-Type first, then tries yt-dlp / webpage media scan
    clean_host = host or "web"
    return DetectedTarget("web", clean_host, "webpage")
