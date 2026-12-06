"""Public Telegram link media extractor (t.me/channel/post)."""

from __future__ import annotations

import re
from urllib.parse import urlparse

import httpx
from bs4 import BeautifulSoup

from ..config import settings
from ..models import FormatOption, InspectResponse, MediaEntry
from ..security import sanitize_filename

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9,th;q=0.8",
}

BG_URL_RE = re.compile(r"background-image:\s*url\(['\"]?(https?://[^'\")]+)['\"]?\)")


def _parse_telegram_path(url: str) -> tuple[str | None, str | None, bool]:
    """Return (channel, post_id, is_private_c_link)."""
    parsed = urlparse(url.strip())
    parts = [p for p in parsed.path.strip("/").split("/") if p]
    if not parts:
        return None, None, False
    if parts[0] == "s" and len(parts) >= 2:
        channel = parts[1]
        post_id = parts[2] if len(parts) >= 3 and parts[2].isdigit() else None
        return channel, post_id, False
    if parts[0] == "c" and len(parts) >= 3:
        return parts[1], parts[2], True
    if parts[0].startswith("+") or parts[0] == "joinchat":
        return None, None, True
    channel = parts[0]
    post_id = parts[1] if len(parts) >= 2 and parts[1].isdigit() else None
    return channel, post_id, False


async def inspect_telegram(url: str) -> InspectResponse:
    """Extract media (video, photos, documents) from a public Telegram post URL."""
    channel, post_id, is_private = _parse_telegram_path(url)
    if is_private:
        raise RuntimeError(
            "ลิงก์ Telegram นี้เป็นช่องหรือกลุ่มส่วนตัว (t.me/c/...) "
            "ไม่สามารถดึงแบบสาธารณะได้ ต้องเข้าถึงผ่าน Telegram Client ที่เป็นสมาชิกกลุ่ม"
        )
    if not channel or not post_id:
        raise RuntimeError(
            "กรุณาระบุลิงก์โพสต์ Telegram แบบเจาะจง เช่น https://t.me/channel_name/123"
        )

    embed_url = f"https://t.me/{channel}/{post_id}?embed=1&mode=tme"
    async with httpx.AsyncClient(
        headers=DEFAULT_HEADERS,
        follow_redirects=True,
        timeout=settings.HTTP_TIMEOUT_SECONDS,
    ) as client:
        resp = await client.get(embed_url)
        resp.raise_for_status()
        html = resp.text

    soup = BeautifulSoup(html, "lxml")

    # Author / channel title
    author_el = soup.select_one(".tgme_widget_message_author_name")
    uploader = author_el.get_text(" ", strip=True) if author_el else f"@{channel}"

    text_el = soup.select_one(".tgme_widget_message_text")
    caption = text_el.get_text(" ", strip=True) if text_el else ""
    title = caption[:96].strip() if caption else f"Telegram {channel} #{post_id}"

    entries: list[MediaEntry] = []
    seen_urls: set[str] = set()
    notes: list[str] = []

    # 1. Videos (<video src> or <source src>)
    for idx, video_el in enumerate(soup.select("video"), start=1):
        src = video_el.get("src")
        if not src:
            source_el = video_el.select_one("source[src]")
            src = source_el.get("src") if source_el else None
        if src and src.startswith("http") and src not in seen_urls:
            seen_urls.add(src)
            entries.append(
                MediaEntry(
                    id=f"tg-video-{idx}",
                    title=f"{sanitize_filename(title, 'telegram_video')}_{idx}.mp4",
                    url=src,
                    direct_url=src,
                    ext="mp4",
                    kind="video",
                    headers={"Referer": "https://t.me/"},
                )
            )

    # 2. Photos (.tgme_widget_message_photo_wrap background-image)
    for idx, photo_el in enumerate(soup.select(".tgme_widget_message_photo_wrap"), start=1):
        style = photo_el.get("style") or ""
        m = BG_URL_RE.search(style)
        if m:
            img_url = m.group(1)
            if img_url not in seen_urls:
                seen_urls.add(img_url)
                entries.append(
                    MediaEntry(
                        id=f"tg-photo-{idx}",
                        title=f"{sanitize_filename(title, 'telegram_photo')}_{idx}.jpg",
                        url=img_url,
                        direct_url=img_url,
                        ext="jpg",
                        kind="image",
                        thumbnail=img_url,
                        headers={"Referer": "https://t.me/"},
                    )
                )

    # 3. Video too big for Telegram web preview check
    too_big = soup.select_one(".message_media_not_supported_label")
    if too_big and not entries:
        notes.append(
            "ไฟล์ในโพสต์ Telegram นี้มีขนาดใหญ่กว่าที่หน้าเว็บสาธารณะของ Telegram อนุญาตให้พรีวิว (เกิน ~20 MB) "
            "จึงไม่สามารถดึงผ่านโหมดสาธารณะได้โดยตรง"
        )
        raise RuntimeError(notes[0])

    if not entries:
        raise RuntimeError(
            "ไม่พบวิดีโอหรือรูปภาพที่ดาวน์โหลดได้ในโพสต์ Telegram นี้ "
            "(อาจเป็นโพสต์ข้อความอย่างเดียว หรือช่องถูกปิดการแชร์สาธารณะ)"
        )

    primary = entries[0]
    formats: list[FormatOption] = []
    for item in entries:
        formats.append(
            FormatOption(
                id=item.id,
                label=f"{'วิดีโอ' if item.kind == 'video' else 'รูปภาพ'} ({(item.ext or 'file').upper()}) — {item.title[:48]}",
                ext=item.ext or "bin",
                kind=item.kind,
                resolution="ต้นฉบับ",
                has_video=item.kind == "video",
                has_audio=item.kind == "video",
                direct_url=item.direct_url,
                headers=item.headers,
                recommended=(item.id == primary.id),
            )
        )

    return InspectResponse(
        url=url,
        platform="telegram",
        platform_label="Telegram",
        engine="telegram",
        title=title,
        uploader=uploader,
        thumbnail=next((e.thumbnail for e in entries if e.thumbnail), None),
        webpage_url=f"https://t.me/{channel}/{post_id}",
        filename=primary.title,
        is_playlist=len(entries) > 1,
        can_direct_stream=True,
        direct_url=primary.direct_url,
        direct_headers=primary.headers,
        formats=formats,
        entries=entries if len(entries) > 1 else [],
        notes=notes,
    )
