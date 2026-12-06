"""yt-dlp + ffmpeg engine for 1,000+ video & audio platforms."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterator

import yt_dlp

from ..config import settings
from ..models import FormatOption, InspectResponse, MediaEntry
from ..security import sanitize_filename

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)


def get_ytdlp_version() -> str:
    return getattr(yt_dlp.version, "__version__", "unknown")


def get_ffmpeg_info() -> tuple[bool, str | None]:
    ffmpeg_path = shutil.which("ffmpeg")
    if not ffmpeg_path:
        return False, None
    try:
        res = subprocess.run(
            [ffmpeg_path, "-version"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        first_line = (res.stdout or "").splitlines()[0] if res.stdout else "ffmpeg"
        return True, first_line.strip()
    except Exception:
        return True, "ffmpeg"


@contextmanager
def temporary_cookies(cookies_text: str | None) -> Iterator[str | None]:
    """Write per-request cookies.txt into an isolated 0600 temp file and delete immediately after."""
    if cookies_text and cookies_text.strip():
        fd, path = tempfile.mkstemp(prefix="kengdown_ck_", suffix=".txt")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(cookies_text.strip() + "\n")
            yield path
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass
        return

    if settings.SERVER_COOKIES_FILE and Path(settings.SERVER_COOKIES_FILE).is_file():
        yield settings.SERVER_COOKIES_FILE
        return

    yield None


def friendly_ytdlp_error(exc: Exception) -> str:
    raw = str(exc)
    low = raw.lower()
    if "sign in to confirm" in low or "not a bot" in low or "confirm your age" in low:
        return (
            "แพลตฟอร์มนี้ต้องการการยืนยันตัวตน (Cookies) สำหรับวิดีโอนี้ "
            "กรุณาอัปโหลดไฟล์ cookies.txt ในหน้าตั้งค่าหรือตัวเลือกเสริมแล้วลองใหม่"
        )
    if "private video" in low or "this video is private" in low:
        return "วิดีโอนี้ตั้งค่าเป็นส่วนตัว (Private) ไม่สามารถดาวน์โหลดได้โดยไม่มีสิทธิ์เข้าถึง"
    if "drm" in low or "widevine" in low:
        return "เนื้อหานี้มีการป้องกัน DRM ไม่รองรับการดาวน์โหลด"
    if "unavailable" in low or "video unavailable" in low:
        return "ไม่พบวิดีโอหรือเนื้อหานี้ถูกลบ / จำกัดพื้นที่รับชม"
    if "unsupported url" in low:
        return "yt-dlp ไม่รองรับรูปแบบลิงก์นี้โดยตรง"
    if "http error 429" in low or "too many requests" in low:
        return "ปลายทางจำกัดอัตราคำขอชั่วคราว (HTTP 429) กรุณารอสักครู่หรือใช้ cookies.txt"
    if "http error 403" in low:
        return "เซิร์ฟเวอร์ปลายทางปฏิเสธการเข้าถึง (HTTP 403) ลองใส่ cookies.txt หรือลองใหม่อีกครั้ง"
    # Strip verbose yt-dlp ANSI/prefix noise
    clean = raw.replace("ERROR:", "").strip()
    return clean[:320] if clean else "ไม่สามารถดึงข้อมูลจากลิงก์นี้ได้"


def _simplify_codec(codec: str | None) -> str | None:
    if not codec or codec == "none":
        return None
    low = codec.lower()
    if low.startswith("avc1") or "h264" in low:
        return "H.264"
    if low.startswith("hev1") or low.startswith("hvc1") or "hevc" in low:
        return "HEVC"
    if low.startswith("av01"):
        return "AV1"
    if low.startswith("vp09") or low.startswith("vp9"):
        return "VP9"
    if low.startswith("mp4a"):
        return "AAC"
    if "opus" in low:
        return "Opus"
    return codec.split(".")[0].upper()


def _estimate_size(fmt: dict[str, Any], duration: float | None) -> int | None:
    size = fmt.get("filesize") or fmt.get("filesize_approx")
    if size:
        return int(size)
    tbr = fmt.get("tbr")
    if tbr and duration:
        return int((float(tbr) * 1000.0 / 8.0) * float(duration))
    return None


def _build_curated_formats(info: dict[str, Any], ffmpeg_ok: bool) -> list[FormatOption]:
    """Build clean, deduplicated quality options (4K -> 360p + MP3/M4A)."""
    raw_formats = info.get("formats") or []
    duration = info.get("duration")
    options: list[FormatOption] = []

    # 1. Best combined preset
    options.append(
        FormatOption(
            id="best_mp4",
            label="คุณภาพสูงสุดอัตโนมัติ (MP4)",
            ext="mp4",
            kind="video",
            resolution="สูงสุด",
            vcodec="Auto",
            acodec="AAC",
            has_video=True,
            has_audio=True,
            recommended=True,
        )
    )

    # 2. Group video formats by height, picking the best codec/bitrate per resolution
    by_height: dict[int, dict[str, Any]] = {}
    best_audio_size = 0
    for f in raw_formats:
        vcodec = f.get("vcodec")
        acodec = f.get("acodec")
        if (not vcodec or vcodec == "none") and acodec and acodec != "none":
            a_size = _estimate_size(f, duration) or 0
            if a_size > best_audio_size:
                best_audio_size = a_size

    for f in raw_formats:
        vcodec = f.get("vcodec")
        if not vcodec or vcodec == "none":
            continue
        height = f.get("height")
        if not height:
            continue
        height = int(height)
        has_audio = bool(f.get("acodec") and f.get("acodec") != "none")
        # If ffmpeg is unavailable, prefer muxed formats
        if not ffmpeg_ok and not has_audio:
            continue

        existing = by_height.get(height)
        ext = (f.get("ext") or "mp4").lower()
        tbr = float(f.get("tbr") or f.get("vbr") or 0)
        # Prefer mp4/h264 for wide mobile/iOS compatibility at same resolution
        score = (
            (20 if ext == "mp4" else 0)
            + (15 if str(vcodec).lower().startswith("avc1") else 0)
            + (10 if has_audio else 0)
            + min(tbr / 500.0, 10.0)
        )
        if existing is None or score > existing["_score"]:
            f_copy = dict(f)
            f_copy["_score"] = score
            by_height[height] = f_copy

    for height in sorted(by_height.keys(), reverse=True):
        f = by_height[height]
        fps = int(round(f["fps"])) if f.get("fps") else None
        has_audio = bool(f.get("acodec") and f.get("acodec") != "none")
        fmt_id = str(f.get("format_id"))
        if not has_audio and ffmpeg_ok:
            selector = f"{fmt_id}+bestaudio[ext=m4a]/bestvideo[height<={height}]+bestaudio/best[height<={height}]"
            est = (_estimate_size(f, duration) or 0) + best_audio_size
            est_size = est if est > 0 else None
        else:
            selector = fmt_id
            est_size = _estimate_size(f, duration)

        res_tag = f"{height}p{fps}" if fps and fps >= 50 else f"{height}p"
        quality_name = {
            2160: "4K UHD",
            1440: "2K QHD",
            1080: "Full HD",
            720: "HD",
            480: "SD",
            360: "ประหยัดเน็ต",
        }.get(height, f"วิดีโอ {height}p")

        options.append(
            FormatOption(
                id=selector,
                label=f"{quality_name} ({res_tag})",
                ext="mp4" if ffmpeg_ok else (f.get("ext") or "mp4"),
                kind="video",
                resolution=res_tag,
                fps=fps,
                vcodec=_simplify_codec(f.get("vcodec")),
                acodec="AAC" if ffmpeg_ok else _simplify_codec(f.get("acodec")),
                filesize=est_size,
                tbr=round(float(f["tbr"]), 1) if f.get("tbr") else None,
                has_video=True,
                has_audio=True,
                direct_url=f.get("url") if has_audio and f.get("protocol") in ("http", "https") else None,
            )
        )

    # 3. Audio-only presets
    if ffmpeg_ok:
        options.append(
            FormatOption(
                id="audio:mp3",
                label="แยกเสียงอย่างเดียว (MP3 320kbps)",
                ext="mp3",
                kind="audio",
                resolution="Audio",
                acodec="MP3",
                filesize=int(duration * 40000) if duration else None,
                has_video=False,
                has_audio=True,
            )
        )
        options.append(
            FormatOption(
                id="audio:m4a",
                label="แยกเสียงต้นฉบับ (M4A / AAC)",
                ext="m4a",
                kind="audio",
                resolution="Audio",
                acodec="AAC",
                filesize=best_audio_size or None,
                has_video=False,
                has_audio=True,
            )
        )
    else:
        # Direct audio format fallback without ffmpeg conversion
        audio_fmts = [
            f for f in raw_formats
            if (not f.get("vcodec") or f.get("vcodec") == "none")
            and f.get("acodec") and f.get("acodec") != "none"
        ]
        if audio_fmts:
            top_audio = sorted(audio_fmts, key=lambda x: float(x.get("abr") or x.get("tbr") or 0), reverse=True)[0]
            options.append(
                FormatOption(
                    id=str(top_audio.get("format_id")),
                    label=f"เสียงต้นฉบับ ({(top_audio.get('ext') or 'm4a').upper()})",
                    ext=top_audio.get("ext") or "m4a",
                    kind="audio",
                    resolution="Audio",
                    acodec=_simplify_codec(top_audio.get("acodec")),
                    filesize=_estimate_size(top_audio, duration),
                    has_video=False,
                    has_audio=True,
                    direct_url=top_audio.get("url") if top_audio.get("protocol") in ("http", "https") else None,
                )
            )

    return options


def inspect_media(
    url: str,
    platform: str,
    platform_label: str,
    cookies_text: str | None = None,
    include_playlist: bool = False,
) -> InspectResponse:
    """Inspect a URL via yt-dlp without downloading the media file."""
    ffmpeg_ok, _ = get_ffmpeg_info()

    with temporary_cookies(cookies_text) as cookie_path:
        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "skip_download": True,
            "noplaylist": not include_playlist,
            "extract_flat": "in_playlist" if include_playlist else False,
            "playlistend": settings.MAX_PLAYLIST_ITEMS,
            "socket_timeout": settings.HTTP_TIMEOUT_SECONDS,
            "http_headers": {"User-Agent": DEFAULT_UA},
        }
        if cookie_path:
            ydl_opts["cookiefile"] = cookie_path

        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(url, download=False)
        except Exception as exc:
            raise RuntimeError(friendly_ytdlp_error(exc)) from exc

    if not info:
        raise RuntimeError("ไม่พบข้อมูลสื่อจากลิงก์นี้")

    extractor_label = info.get("extractor_key") or platform_label
    final_label = platform_label if platform != "web" else str(extractor_label)

    # Playlist or multi-video post (e.g. X post with multiple videos, YouTube playlist)
    if info.get("_type") in ("playlist", "multi_video") and info.get("entries"):
        raw_entries = [e for e in info["entries"] if e][: settings.MAX_PLAYLIST_ITEMS]
        entries: list[MediaEntry] = []
        for idx, item in enumerate(raw_entries, start=1):
            item_url = item.get("webpage_url") or item.get("url") or url
            if item_url and not str(item_url).startswith(("http://", "https://")):
                # YouTube flat playlist IDs
                if "youtube" in str(info.get("extractor", "")).lower():
                    item_url = f"https://www.youtube.com/watch?v={item_url}"
            entries.append(
                MediaEntry(
                    id=str(item.get("id") or idx),
                    title=str(item.get("title") or f"รายการที่ {idx}"),
                    url=str(item_url),
                    ext=item.get("ext") or "mp4",
                    kind="video",
                    duration=item.get("duration"),
                    thumbnail=item.get("thumbnail")
                    or (item.get("thumbnails")[-1]["url"] if item.get("thumbnails") else None),
                )
            )
        return InspectResponse(
            url=url,
            platform=platform,
            platform_label=final_label,
            engine="yt-dlp",
            title=str(info.get("title") or "รายการเพลย์ลิสต์"),
            uploader=info.get("uploader") or info.get("channel"),
            thumbnail=info.get("thumbnail") or (entries[0].thumbnail if entries else None),
            webpage_url=info.get("webpage_url") or url,
            is_playlist=True,
            entries=entries,
            formats=[
                FormatOption(
                    id="best_mp4",
                    label="วิดีโอคุณภาพสูงสุด (MP4)",
                    ext="mp4",
                    kind="video",
                    resolution="สูงสุด",
                    recommended=True,
                ),
                FormatOption(
                    id="audio:mp3",
                    label="แยกเสียง MP3",
                    ext="mp3",
                    kind="audio",
                    resolution="Audio",
                    has_video=False,
                ),
            ],
            notes=[f"พบทั้งหมด {len(entries)} รายการ (รองรับสูงสุด {settings.MAX_PLAYLIST_ITEMS} รายการต่อครั้ง)"],
        )

    subtitles_dict = info.get("subtitles") or {}
    sub_langs = sorted(k for k in subtitles_dict.keys() if k != "live_chat")[:20]

    formats = _build_curated_formats(info, ffmpeg_ok)
    title = str(info.get("title") or "Untitled Media")
    safe_base = sanitize_filename(title, fallback="media")

    notes: list[str] = []
    if not ffmpeg_ok:
        notes.append("เซิร์ฟเวอร์ยังไม่ได้ติดตั้ง ffmpeg — จะเลือกเฉพาะไฟล์ที่มีภาพและเสียงรวมอยู่แล้ว")

    return InspectResponse(
        url=url,
        platform=platform,
        platform_label=final_label,
        engine="yt-dlp",
        title=title,
        uploader=info.get("uploader") or info.get("channel") or info.get("creator"),
        duration=float(info["duration"]) if info.get("duration") is not None else None,
        thumbnail=info.get("thumbnail"),
        webpage_url=info.get("webpage_url") or url,
        filename=f"{safe_base}.mp4",
        is_playlist=False,
        can_direct_stream=False,
        formats=formats,
        subtitles=sub_langs,
        notes=notes,
    )


def download_media_job(
    url: str,
    dest_dir: Path,
    mode: str = "auto",
    format_id: str | None = None,
    audio_format: str = "mp3",
    subtitle_lang: str | None = None,
    cookies_text: str | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> Path:
    """Download and optionally merge/convert media into dest_dir, returning final file path."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_ok, _ = get_ffmpeg_info()

    class _CancelDownload(Exception):
        pass

    def _hook(d: dict[str, Any]) -> None:
        if cancel_check and cancel_check():
            raise _CancelDownload("ผู้ใช้ยกเลิกการดาวน์โหลด")
        if on_progress:
            on_progress(d)

    want_audio = mode == "audio" or (format_id or "").startswith("audio:")
    selected_audio_ext = audio_format
    if format_id and format_id.startswith("audio:"):
        selected_audio_ext = format_id.split(":", 1)[1]

    if want_audio:
        fmt_selector = "bestaudio/best"
    elif format_id and format_id not in ("best_mp4", "auto"):
        fmt_selector = format_id
    else:
        fmt_selector = (
            "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best"
            if ffmpeg_ok
            else "best[ext=mp4]/best"
        )

    postprocessors: list[dict[str, Any]] = []
    if want_audio and ffmpeg_ok:
        postprocessors.append(
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": selected_audio_ext,
                "preferredquality": "320" if selected_audio_ext == "mp3" else "0",
            }
        )

    outtmpl = str(dest_dir / "%(title).140B.%(ext)s")

    with temporary_cookies(cookies_text) as cookie_path:
        ydl_opts: dict[str, Any] = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "format": fmt_selector,
            "outtmpl": outtmpl,
            "restrictfilenames": False,
            "windowsfilenames": True,
            "socket_timeout": settings.HTTP_TIMEOUT_SECONDS,
            "retries": 3,
            "fragment_retries": 3,
            "progress_hooks": [_hook],
            "postprocessors": postprocessors,
            "http_headers": {"User-Agent": DEFAULT_UA},
        }
        if not want_audio and ffmpeg_ok:
            ydl_opts["merge_output_format"] = "mp4"
        if subtitle_lang and ffmpeg_ok and not want_audio:
            ydl_opts["writesubtitles"] = True
            ydl_opts["subtitleslangs"] = [subtitle_lang]
            ydl_opts["embedsubtitles"] = True
        if cookie_path:
            ydl_opts["cookiefile"] = cookie_path

        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                ydl.extract_info(url, download=True)
        except _CancelDownload:
            raise
        except Exception as exc:
            raise RuntimeError(friendly_ytdlp_error(exc)) from exc

    # Locate the final produced media file in dest_dir
    candidates = [
        p for p in dest_dir.iterdir()
        if p.is_file() and not p.name.endswith((".part", ".ytdl", ".temp", ".vtt", ".srt"))
    ]
    if not candidates:
        raise RuntimeError("ดาวน์โหลดเสร็จสิ้นแต่ไม่พบไฟล์ปลายทาง")
    candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return candidates[0]
