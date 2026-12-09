"""yt-dlp + ffmpeg engine dedicated to YouTube MP4 and MP3 downloads."""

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
    """Write per-request cookies.txt into an isolated temp file and delete immediately after."""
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
            "YouTube ขอให้ยืนยันตัวตนสำหรับวิดีโอนี้ "
            "กรุณาอัปโหลดไฟล์ cookies.txt ในตัวเลือกเสริมแล้วลองใหม่อีกครั้ง"
        )
    if "private video" in low or "this video is private" in low:
        return "วิดีโอ YouTube นี้ตั้งค่าเป็นส่วนตัว (Private) ไม่สามารถดาวน์โหลดได้"
    if "members-only" in low or "join this channel" in low:
        return "วิดีโอนี้สำหรับสมาชิกช่อง (Members-only) ต้องใช้ cookies.txt ของบัญชีที่เป็นสมาชิก"
    if "unavailable" in low or "video unavailable" in low:
        return "ไม่พบวิดีโอ YouTube นี้ (อาจถูกลบหรือจำกัดภูมิภาค)"
    if "http error 429" in low or "too many requests" in low:
        return "YouTube จำกัดอัตราคำขอชั่วคราว (HTTP 429) กรุณารอสักครู่หรือใส่ cookies.txt"
    clean = raw.replace("ERROR:", "").strip()
    return clean[:320] if clean else "ไม่สามารถดึงข้อมูลจากลิงก์ YouTube นี้ได้"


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


def _build_youtube_formats(info: dict[str, Any], ffmpeg_ok: bool) -> list[FormatOption]:
    """Build clean YouTube MP4 video options (4K -> 360p) + MP3 audio options (320/192/128k)."""
    raw_formats = info.get("formats") or []
    duration = info.get("duration")
    options: list[FormatOption] = []

    # 1. Best automatic MP4 preset
    options.append(
        FormatOption(
            id="best_mp4",
            label="วิดีโอคุณภาพสูงสุดอัตโนมัติ (MP4)",
            ext="mp4",
            kind="video",
            resolution="สูงสุด",
            vcodec="H.264 / Auto",
            acodec="AAC",
            recommended=True,
        )
    )

    # 2. Deduplicated MP4 resolutions (prefer H.264 / MP4 for maximum mobile & desktop playback)
    best_audio_size = 0
    for f in raw_formats:
        vcodec = f.get("vcodec")
        acodec = f.get("acodec")
        if (not vcodec or vcodec == "none") and acodec and acodec != "none":
            a_size = _estimate_size(f, duration) or 0
            if a_size > best_audio_size:
                best_audio_size = a_size

    by_height: dict[int, dict[str, Any]] = {}
    for f in raw_formats:
        vcodec = f.get("vcodec")
        if not vcodec or vcodec == "none":
            continue
        height = f.get("height")
        if not height:
            continue
        height = int(height)
        if height < 240:
            continue
        has_audio = bool(f.get("acodec") and f.get("acodec") != "none")
        if not ffmpeg_ok and not has_audio:
            continue

        ext = (f.get("ext") or "mp4").lower()
        tbr = float(f.get("tbr") or f.get("vbr") or 0)
        score = (
            (25 if ext == "mp4" else 0)
            + (20 if str(vcodec).lower().startswith("avc1") else 0)
            + (10 if has_audio else 0)
            + min(tbr / 500.0, 10.0)
        )
        existing = by_height.get(height)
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
            selector = (
                f"{fmt_id}+bestaudio[ext=m4a]/"
                f"bestvideo[height<={height}][ext=mp4]+bestaudio[ext=m4a]/"
                f"bestvideo[height<={height}]+bestaudio/best[height<={height}]"
            )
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
                ext="mp4",
                kind="video",
                resolution=res_tag,
                fps=fps,
                vcodec=_simplify_codec(f.get("vcodec")),
                acodec="AAC",
                filesize=est_size,
                tbr=round(float(f["tbr"]), 1) if f.get("tbr") else None,
            )
        )

    # 3. Dedicated MP3 bitrate options
    for bitrate, label in (
        ("320", "เสียง MP3 คุณภาพสูง (320 kbps)"),
        ("192", "เสียง MP3 มาตรฐาน (192 kbps)"),
        ("128", "เสียง MP3 ไฟล์เบา (128 kbps)"),
    ):
        est_mp3 = int(float(duration) * (int(bitrate) * 1000 / 8)) if duration else None
        options.append(
            FormatOption(
                id=f"audio:mp3:{bitrate}",
                label=label,
                ext="mp3",
                kind="audio",
                resolution=f"{bitrate} kbps",
                acodec="MP3",
                filesize=est_mp3,
            )
        )

    return options


def inspect_youtube(
    url: str,
    platform_label: str = "YouTube",
    cookies_text: str | None = None,
    include_playlist: bool = False,
) -> InspectResponse:
    """Inspect a YouTube video, Shorts, Music, or playlist URL."""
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
        raise RuntimeError("ไม่พบข้อมูลวิดีโอจากลิงก์ YouTube นี้")

    # Playlist response
    if info.get("_type") == "playlist" and info.get("entries"):
        raw_entries = [e for e in info["entries"] if e][: settings.MAX_PLAYLIST_ITEMS]
        entries: list[MediaEntry] = []
        for idx, item in enumerate(raw_entries, start=1):
            vid = item.get("id")
            item_url = item.get("webpage_url") or item.get("url") or url
            if item_url and not str(item_url).startswith(("http://", "https://")) and vid:
                item_url = f"https://www.youtube.com/watch?v={vid}"
            entries.append(
                MediaEntry(
                    id=str(vid or idx),
                    title=str(item.get("title") or f"วิดีโอที่ {idx}"),
                    url=str(item_url),
                    duration=item.get("duration"),
                    thumbnail=item.get("thumbnail")
                    or (item.get("thumbnails")[-1]["url"] if item.get("thumbnails") else None),
                )
            )
        return InspectResponse(
            url=url,
            platform="youtube",
            platform_label="YouTube Playlist",
            engine="yt-dlp",
            title=str(info.get("title") or "เพลย์ลิสต์ YouTube"),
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
                    vcodec="H.264 / Auto",
                    acodec="AAC",
                    recommended=True,
                ),
                FormatOption(
                    id="audio:mp3:320",
                    label="แยกเสียง MP3 (320 kbps)",
                    ext="mp3",
                    kind="audio",
                    resolution="320 kbps",
                    acodec="MP3",
                ),
            ],
            notes=[f"พบวิดีโอทั้งหมด {len(entries)} รายการ (รองรับสูงสุด {settings.MAX_PLAYLIST_ITEMS} รายการต่อครั้ง)"],
        )

    subtitles_dict = info.get("subtitles") or {}
    sub_langs = sorted(k for k in subtitles_dict.keys() if k != "live_chat")[:20]

    formats = _build_youtube_formats(info, ffmpeg_ok)
    title = str(info.get("title") or "YouTube Video")
    safe_base = sanitize_filename(title, fallback="youtube_video")

    notes: list[str] = []
    if not ffmpeg_ok:
        notes.append("เซิร์ฟเวอร์ยังไม่ได้ติดตั้ง ffmpeg — ไม่สามารถรวม 1080p+/4K หรือแปลงเป็น MP3 ได้")

    return InspectResponse(
        url=url,
        platform="youtube",
        platform_label=platform_label,
        engine="yt-dlp",
        title=title,
        uploader=info.get("uploader") or info.get("channel"),
        duration=float(info["duration"]) if info.get("duration") is not None else None,
        thumbnail=info.get("thumbnail"),
        webpage_url=info.get("webpage_url") or url,
        filename=f"{safe_base}.mp4",
        is_playlist=False,
        formats=formats,
        subtitles=sub_langs,
        notes=notes,
    )


def download_youtube_job(
    url: str,
    dest_dir: Path,
    mode: str = "mp4",
    format_id: str | None = None,
    mp3_bitrate: str = "320",
    subtitle_lang: str | None = None,
    cookies_text: str | None = None,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> Path:
    """Download a YouTube video as MP4 or extract audio as MP3."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg_ok, _ = get_ffmpeg_info()

    class _CancelDownload(Exception):
        pass

    def _hook(d: dict[str, Any]) -> None:
        if cancel_check and cancel_check():
            raise _CancelDownload("ผู้ใช้ยกเลิกการดาวน์โหลด")
        if on_progress:
            on_progress(d)

    want_mp3 = mode in ("mp3", "audio") or (format_id or "").startswith("audio:mp3")
    selected_bitrate = mp3_bitrate if mp3_bitrate in ("320", "192", "128") else "320"
    if format_id and format_id.startswith("audio:mp3:"):
        cand = format_id.split(":")[-1]
        if cand in ("320", "192", "128"):
            selected_bitrate = cand

    if want_mp3 and not ffmpeg_ok:
        raise RuntimeError("ต้องติดตั้ง ffmpeg บนเซิร์ฟเวอร์เพื่อแปลงไฟล์เป็น MP3")

    if want_mp3:
        fmt_selector = "bestaudio/best"
    elif format_id and format_id not in ("best_mp4", "auto", "mp4"):
        fmt_selector = format_id
    else:
        fmt_selector = (
            "bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best[ext=mp4]/best"
            if ffmpeg_ok
            else "best[ext=mp4]/best"
        )

    postprocessors: list[dict[str, Any]] = []
    if want_mp3:
        postprocessors.append(
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": selected_bitrate,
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
        if not want_mp3 and ffmpeg_ok:
            ydl_opts["merge_output_format"] = "mp4"
        if subtitle_lang and ffmpeg_ok and not want_mp3:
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

    candidates = [
        p for p in dest_dir.iterdir()
        if p.is_file() and not p.name.endswith((".part", ".ytdl", ".temp", ".vtt", ".srt"))
    ]
    if not candidates:
        raise RuntimeError("ดาวน์โหลดเสร็จสิ้นแต่ไม่พบไฟล์ปลายทาง")
    candidates.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return candidates[0]
