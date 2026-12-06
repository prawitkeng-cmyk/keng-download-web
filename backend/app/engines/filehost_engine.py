"""File-host resolvers (MediaFire, Gofile, Pixeldrain, Google Drive, Dropbox, GitHub)
plus Direct HTTP file probe and Webpage downloadable-media scanner."""

from __future__ import annotations

import mimetypes
import re
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import httpx
from bs4 import BeautifulSoup

from ..config import settings
from ..models import FormatOption, InspectResponse, MediaEntry
from ..security import sanitize_filename, validate_public_url
from .detector import DIRECT_FILE_EXTENSIONS

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "*/*",
}


def _filename_from_disposition(header_val: str | None) -> str | None:
    if not header_val:
        return None
    # RFC 5987 filename*=UTF-8''...
    m_star = re.search(r"filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)", header_val)
    if m_star:
        return sanitize_filename(unquote(m_star.group(1).strip().strip('"')))
    m_plain = re.search(r'filename\s*=\s*"?([^";]+)"?', header_val)
    if m_plain:
        return sanitize_filename(unquote(m_plain.group(1).strip()))
    return None


def _filename_from_url(url: str, mime_type: str | None = None) -> str:
    parsed = urlparse(url)
    leaf = unquote(parsed.path.rstrip("/").split("/")[-1]) if parsed.path else ""
    if leaf and "." in leaf and len(leaf) <= 180:
        return sanitize_filename(leaf)
    ext = mimetypes.guess_extension((mime_type or "").split(";")[0].strip()) or ""
    if ext == ".jpe":
        ext = ".jpg"
    base = sanitize_filename(leaf or parsed.hostname or "download")
    if ext and not base.lower().endswith(ext.lower()):
        return f"{base}{ext}"
    return base


def _kind_from_mime_or_ext(mime: str | None, ext: str) -> str:
    m = (mime or "").lower()
    e = ext.lower().lstrip(".")
    if m.startswith("video/") or e in ("mp4", "mkv", "webm", "mov", "avi", "m4v"):
        return "video"
    if m.startswith("audio/") or e in ("mp3", "m4a", "wav", "flac", "ogg", "opus"):
        return "audio"
    if m.startswith("image/") or e in ("jpg", "jpeg", "png", "webp", "gif", "svg", "avif"):
        return "image"
    return "file"


def _ext_from_filename(filename: str) -> str:
    if "." in filename:
        return filename.rsplit(".", 1)[1].lower()[:10]
    return "bin"


async def probe_direct_url(
    url: str,
    platform: str = "direct",
    platform_label: str = "ลิงก์ไฟล์ตรง",
    extra_headers: dict[str, str] | None = None,
    override_filename: str | None = None,
) -> InspectResponse | None:
    """Probe a direct URL with HEAD (fallback ranged GET) to inspect filename, MIME & size.

    Returns None if the response is an HTML page (not a direct downloadable file).
    """
    validate_public_url(url)
    headers = {**DEFAULT_HEADERS, **(extra_headers or {})}

    async with httpx.AsyncClient(
        headers=headers,
        follow_redirects=True,
        timeout=settings.HTTP_TIMEOUT_SECONDS,
    ) as client:
        resp = await client.head(url)
        if resp.status_code in (403, 405, 501) or (
            resp.status_code >= 400 and resp.status_code != 404
        ):
            async with client.stream("GET", url, headers={**headers, "Range": "bytes=0-1023"}) as r2:
                resp_headers = dict(r2.headers)
                final_url = str(r2.url)
                status = r2.status_code
        else:
            resp_headers = dict(resp.headers)
            final_url = str(resp.url)
            status = resp.status_code

    if status >= 400:
        raise RuntimeError(f"เซิร์ฟเวอร์ปลายทางตอบกลับ HTTP {status}")

    content_type = (resp_headers.get("content-type") or "").split(";")[0].strip().lower()
    disposition = resp_headers.get("content-disposition")

    # If it's a web page and NOT an attachment, let caller fall back to HTML/yt-dlp inspection
    if content_type in ("text/html", "application/xhtml+xml") and not (
        disposition and "attachment" in disposition.lower()
    ):
        return None

    size_header = resp_headers.get("content-length")
    content_range = resp_headers.get("content-range")
    filesize: int | None = None
    if content_range and "/" in content_range:
        total_part = content_range.rsplit("/", 1)[1].strip()
        if total_part.isdigit():
            filesize = int(total_part)
    elif size_header and size_header.isdigit():
        filesize = int(size_header)

    filename = (
        sanitize_filename(override_filename)
        if override_filename
        else (_filename_from_disposition(disposition) or _filename_from_url(final_url, content_type))
    )
    ext = _ext_from_filename(filename)
    kind = _kind_from_mime_or_ext(content_type, ext)

    return InspectResponse(
        url=url,
        platform=platform,
        platform_label=platform_label,
        engine="direct" if platform == "direct" else "filehost",
        title=filename,
        webpage_url=url,
        filename=filename,
        mime_type=content_type or "application/octet-stream",
        filesize=filesize,
        can_direct_stream=True,
        direct_url=final_url,
        direct_headers=extra_headers or {},
        formats=[
            FormatOption(
                id="direct:0",
                label=f"ไฟล์ต้นฉบับ ({ext.upper()})",
                ext=ext,
                kind=kind,  # type: ignore[arg-type]
                resolution="ต้นฉบับ",
                filesize=filesize,
                has_video=(kind == "video"),
                has_audio=(kind in ("video", "audio")),
                direct_url=final_url,
                headers=extra_headers or {},
                recommended=True,
            )
        ],
    )


async def resolve_mediafire(url: str) -> InspectResponse:
    """Resolve a public MediaFire file page into its direct download stream."""
    async with httpx.AsyncClient(
        headers=DEFAULT_HEADERS,
        follow_redirects=True,
        timeout=settings.HTTP_TIMEOUT_SECONDS,
    ) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        html = resp.text

    soup = BeautifulSoup(html, "lxml")
    btn = soup.select_one("a#downloadButton") or soup.select_one("a.popsok")
    if not btn or not btn.get("href"):
        raise RuntimeError(
            "ไม่พบปุ่มดาวน์โหลดตรงในหน้า MediaFire นี้ "
            "(ไฟล์อาจถูกลบ ติดรหัสผ่าน หรือเป็นโฟลเดอร์ที่ต้องเลือกรายไฟล์)"
        )

    direct_url = btn["href"].strip()
    if not direct_url.startswith("http"):
        raise RuntimeError("MediaFire ไม่ได้ส่งลิงก์ดาวน์โหลดตรงที่พร้อมใช้งาน")

    probed = await probe_direct_url(
        direct_url,
        platform="mediafire",
        platform_label="MediaFire",
        extra_headers={"Referer": "https://www.mediafire.com/"},
    )
    if probed:
        probed.url = url
        probed.webpage_url = url
        return probed
    raise RuntimeError("ไม่สามารถตรวจสอบไฟล์ปลายทางของ MediaFire ได้")


async def resolve_gofile(url: str) -> InspectResponse:
    """Resolve a public Gofile.io folder or file link using Gofile's public guest API."""
    parsed = urlparse(url)
    parts = [p for p in parsed.path.strip("/").split("/") if p]
    content_id = parts[1] if len(parts) >= 2 and parts[0] == "d" else (parts[-1] if parts else "")
    if not content_id:
        raise RuntimeError("รูปแบบลิงก์ Gofile ไม่ถูกต้อง (ควรเป็น https://gofile.io/d/XXXXXX)")

    async with httpx.AsyncClient(
        headers=DEFAULT_HEADERS,
        follow_redirects=True,
        timeout=settings.HTTP_TIMEOUT_SECONDS,
    ) as client:
        acc_res = await client.post("https://api.gofile.io/accounts")
        acc_data = acc_res.json()
        token = (acc_data.get("data") or {}).get("token")
        if not token:
            raise RuntimeError("ไม่สามารถขอ Guest Token จาก Gofile API ได้ในขณะนี้")

        content_res = await client.get(
            f"https://api.gofile.io/contents/{content_id}",
            params={"wt": "4fd6sg89d7s6"},
            headers={"Authorization": f"Bearer {token}"},
        )
        data = content_res.json()

    if data.get("status") != "ok":
        raise RuntimeError("ไม่พบไฟล์ Gofile นี้ หรือโฟลเดอร์ติดรหัสผ่าน / หมดอายุแล้ว")

    root = data.get("data") or {}
    children = root.get("children") or {}
    cookie_header = {"Cookie": f"accountToken={token}"}
    entries: list[MediaEntry] = []

    for cid, item in children.items():
        if item.get("type") != "file" or not item.get("link"):
            continue
        fname = sanitize_filename(item.get("name") or f"gofile_{cid}")
        ext = _ext_from_filename(fname)
        kind = _kind_from_mime_or_ext(item.get("mimetype"), ext)
        entries.append(
            MediaEntry(
                id=str(cid),
                title=fname,
                url=item["link"],
                direct_url=item["link"],
                ext=ext,
                kind=kind,  # type: ignore[arg-type]
                filesize=item.get("size"),
                headers=cookie_header,
            )
        )

    if not entries:
        raise RuntimeError("ไม่พบไฟล์ภายในลิงก์ Gofile นี้")

    primary = entries[0]
    formats = [
        FormatOption(
            id=e.id,
            label=f"{e.title} ({(e.ext or 'file').upper()})",
            ext=e.ext or "bin",
            kind=e.kind,
            resolution="ต้นฉบับ",
            filesize=e.filesize,
            direct_url=e.direct_url,
            headers=cookie_header,
            recommended=(e.id == primary.id),
        )
        for e in entries
    ]

    return InspectResponse(
        url=url,
        platform="gofile",
        platform_label="Gofile",
        engine="filehost",
        title=str(root.get("name") or primary.title),
        webpage_url=url,
        filename=primary.title,
        filesize=primary.filesize,
        is_playlist=len(entries) > 1,
        can_direct_stream=True,
        direct_url=primary.direct_url,
        direct_headers=cookie_header,
        formats=formats,
        entries=entries if len(entries) > 1 else [],
    )


async def resolve_pixeldrain(url: str) -> InspectResponse:
    """Resolve Pixeldrain /u/{id} file or /l/{id} list via Pixeldrain public API."""
    parsed = urlparse(url)
    parts = [p for p in parsed.path.strip("/").split("/") if p]
    if len(parts) < 2 or parts[0] not in ("u", "l", "api"):
        raise RuntimeError("รูปแบบลิงก์ Pixeldrain ไม่ถูกต้อง (รองรับ /u/ID และ /l/ID)")

    kind_seg, item_id = parts[0], parts[1]
    if kind_seg == "api" and len(parts) >= 3:
        item_id = parts[2]
        kind_seg = "u"

    async with httpx.AsyncClient(
        headers=DEFAULT_HEADERS,
        follow_redirects=True,
        timeout=settings.HTTP_TIMEOUT_SECONDS,
    ) as client:
        if kind_seg == "l":
            res = await client.get(f"https://pixeldrain.com/api/list/{item_id}")
            res.raise_for_status()
            data = res.json()
            files = data.get("files") or []
            entries: list[MediaEntry] = []
            for f in files:
                fid = f.get("id")
                if not fid:
                    continue
                fname = sanitize_filename(f.get("name") or f"pixeldrain_{fid}")
                ext = _ext_from_filename(fname)
                dl = f"https://pixeldrain.com/api/file/{fid}?download"
                entries.append(
                    MediaEntry(
                        id=str(fid),
                        title=fname,
                        url=dl,
                        direct_url=dl,
                        ext=ext,
                        kind=_kind_from_mime_or_ext(f.get("mime_type"), ext),  # type: ignore[arg-type]
                        filesize=f.get("size"),
                    )
                )
            if not entries:
                raise RuntimeError("ไม่พบไฟล์ในอัลบั้ม Pixeldrain นี้")
            primary = entries[0]
            return InspectResponse(
                url=url,
                platform="pixeldrain",
                platform_label="Pixeldrain",
                engine="filehost",
                title=str(data.get("title") or primary.title),
                webpage_url=url,
                filename=primary.title,
                filesize=primary.filesize,
                is_playlist=len(entries) > 1,
                can_direct_stream=True,
                direct_url=primary.direct_url,
                entries=entries,
                formats=[
                    FormatOption(
                        id=e.id,
                        label=f"{e.title} ({(e.ext or 'file').upper()})",
                        ext=e.ext or "bin",
                        kind=e.kind,
                        resolution="ต้นฉบับ",
                        filesize=e.filesize,
                        direct_url=e.direct_url,
                        recommended=(e.id == primary.id),
                    )
                    for e in entries
                ],
            )

        res = await client.get(f"https://pixeldrain.com/api/file/{item_id}/info")
        res.raise_for_status()
        info = res.json()

    fname = sanitize_filename(info.get("name") or f"pixeldrain_{item_id}")
    ext = _ext_from_filename(fname)
    mime = info.get("mime_type") or "application/octet-stream"
    kind = _kind_from_mime_or_ext(mime, ext)
    dl_url = f"https://pixeldrain.com/api/file/{item_id}?download"

    return InspectResponse(
        url=url,
        platform="pixeldrain",
        platform_label="Pixeldrain",
        engine="filehost",
        title=fname,
        webpage_url=url,
        filename=fname,
        mime_type=mime,
        filesize=info.get("size"),
        can_direct_stream=True,
        direct_url=dl_url,
        formats=[
            FormatOption(
                id=f"pixeldrain:{item_id}",
                label=f"ไฟล์ต้นฉบับ ({ext.upper()})",
                ext=ext,
                kind=kind,  # type: ignore[arg-type]
                resolution="ต้นฉบับ",
                filesize=info.get("size"),
                direct_url=dl_url,
                recommended=True,
            )
        ],
    )


async def resolve_gdrive(url: str) -> InspectResponse:
    """Resolve public Google Drive files & Google Docs/Sheets/Slides export links."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    qs = parse_qs(parsed.query)

    # Google Docs / Sheets / Slides native export
    if host == "docs.google.com":
        m = re.search(r"/(document|spreadsheets|presentation)/d/([a-zA-Z0-9_-]+)", parsed.path)
        if m:
            doc_type, doc_id = m.group(1), m.group(2)
            export_map = {
                "document": [
                    ("pdf", "PDF เอกสาร", f"https://docs.google.com/document/d/{doc_id}/export?format=pdf"),
                    ("docx", "Word (.docx)", f"https://docs.google.com/document/d/{doc_id}/export?format=docx"),
                ],
                "spreadsheets": [
                    ("xlsx", "Excel (.xlsx)", f"https://docs.google.com/spreadsheets/d/{doc_id}/export?format=xlsx"),
                    ("csv", "CSV ตาราง", f"https://docs.google.com/spreadsheets/d/{doc_id}/export?format=csv"),
                    ("pdf", "PDF", f"https://docs.google.com/spreadsheets/d/{doc_id}/export?format=pdf"),
                ],
                "presentation": [
                    ("pdf", "PDF สไลด์", f"https://docs.google.com/presentation/d/{doc_id}/export/pdf"),
                    ("pptx", "PowerPoint (.pptx)", f"https://docs.google.com/presentation/d/{doc_id}/export/pptx"),
                ],
            }
            options = export_map[doc_type]
            first_ext, _, first_url = options[0]
            return InspectResponse(
                url=url,
                platform="gdrive",
                platform_label="Google Docs / Drive",
                engine="filehost",
                title=f"Google {doc_type.title()} ({doc_id[:8]})",
                webpage_url=url,
                filename=f"google_{doc_type}_{doc_id[:8]}.{first_ext}",
                can_direct_stream=True,
                direct_url=first_url,
                formats=[
                    FormatOption(
                        id=f"gdoc:{ext}",
                        label=label,
                        ext=ext,
                        kind="file",
                        resolution="ส่งออกไฟล์",
                        direct_url=exp_url,
                        recommended=(idx == 0),
                    )
                    for idx, (ext, label, exp_url) in enumerate(options)
                ],
            )

    file_id: str | None = None
    m_file = re.search(r"/file/d/([a-zA-Z0-9_-]+)", parsed.path)
    if m_file:
        file_id = m_file.group(1)
    elif "id" in qs and qs["id"]:
        file_id = qs["id"][0]

    if not file_id:
        raise RuntimeError(
            "ไม่พบ File ID ของ Google Drive (รองรับเฉพาะลิงก์ไฟล์สาธารณะ เช่น drive.google.com/file/d/...)"
        )

    direct_url = f"https://drive.usercontent.google.com/download?id={file_id}&export=download&confirm=t"
    probed = await probe_direct_url(
        direct_url,
        platform="gdrive",
        platform_label="Google Drive",
    )
    if probed:
        probed.url = url
        probed.webpage_url = url
        return probed

    raise RuntimeError(
        "ไม่สามารถดาวน์โหลดไฟล์ Google Drive นี้ได้โดยตรง — ตรวจสอบว่าไฟล์ตั้งค่าแชร์เป็น 'ทุกคนที่มีลิงก์'"
    )


async def resolve_dropbox(url: str) -> InspectResponse:
    """Convert a Dropbox share URL into a direct dl=1 download stream."""
    parsed = urlparse(url)
    query_pairs = [
        p for p in parsed.query.split("&")
        if p and not p.startswith(("dl=", "raw="))
    ]
    query_pairs.append("dl=1")
    direct_url = parsed._replace(query="&".join(query_pairs)).geturl()
    probed = await probe_direct_url(
        direct_url,
        platform="dropbox",
        platform_label="Dropbox",
    )
    if probed:
        probed.url = url
        probed.webpage_url = url
        return probed
    raise RuntimeError("ไม่พบไฟล์ที่ดาวน์โหลดได้จากลิงก์ Dropbox นี้ (อาจเป็นโฟลเดอร์หรือลิงก์ส่วนตัว)")


async def resolve_github(url: str) -> InspectResponse:
    """Resolve GitHub raw files, blob links, release assets, or repo ZIP archive."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if host == "github.com" and "/blob/" in parsed.path:
        raw_path = parsed.path.replace("/blob/", "/", 1)
        direct_url = f"https://raw.githubusercontent.com{raw_path}"
        probed = await probe_direct_url(direct_url, platform="github", platform_label="GitHub")
        if probed:
            probed.url = url
            return probed

    # Try direct probe first (e.g. releases/download/... or archive/refs/...)
    probed = await probe_direct_url(url, platform="github", platform_label="GitHub")
    if probed:
        return probed

    # Repo URL fallback -> offer main/master ZIP archive
    parts = [p for p in parsed.path.strip("/").split("/") if p]
    if host == "github.com" and len(parts) == 2:
        owner, repo = parts[0], parts[1].removesuffix(".git")
        zip_url = f"https://github.com/{owner}/{repo}/archive/refs/heads/main.zip"
        return InspectResponse(
            url=url,
            platform="github",
            platform_label="GitHub",
            engine="filehost",
            title=f"{owner}/{repo} (ซอร์สโค้ด ZIP)",
            webpage_url=url,
            filename=f"{repo}-main.zip",
            can_direct_stream=True,
            direct_url=zip_url,
            formats=[
                FormatOption(
                    id="gh:main-zip",
                    label="ดาวน์โหลดซอร์สโค้ด branch main (.zip)",
                    ext="zip",
                    kind="file",
                    resolution="Repository",
                    direct_url=zip_url,
                    recommended=True,
                ),
                FormatOption(
                    id="gh:master-zip",
                    label="ดาวน์โหลดซอร์สโค้ด branch master (.zip)",
                    ext="zip",
                    kind="file",
                    resolution="Repository",
                    direct_url=f"https://github.com/{owner}/{repo}/archive/refs/heads/master.zip",
                ),
            ],
        )

    raise RuntimeError("ไม่พบไฟล์ดาวน์โหลดตรงในหน้า GitHub นี้")


async def resolve_filehost(url: str, platform: str, platform_label: str) -> InspectResponse:
    """Dispatch to specific file-host resolvers, falling back to direct probe or webpage scanner."""
    if platform == "mediafire":
        return await resolve_mediafire(url)
    if platform == "gofile":
        return await resolve_gofile(url)
    if platform == "pixeldrain":
        return await resolve_pixeldrain(url)
    if platform == "gdrive":
        return await resolve_gdrive(url)
    if platform == "dropbox":
        return await resolve_dropbox(url)
    if platform == "github":
        return await resolve_github(url)
    if platform == "mega":
        raise RuntimeError(
            "MEGA เข้ารหัสไฟล์แบบ End-to-End ฝั่งไคลเอนต์ — "
            "กรุณาเปิดลิงก์ MEGA ในเบราว์เซอร์โดยตรงเพื่อถอดรหัสไฟล์"
        )

    # Generic file host: try direct probe first, then scan HTML for downloadable assets
    probed = await probe_direct_url(url, platform=platform, platform_label=platform_label)
    if probed:
        return probed
    return await scan_webpage_downloads(url, platform=platform, platform_label=platform_label)


async def scan_webpage_downloads(
    url: str,
    platform: str = "web",
    platform_label: str = "หน้าเว็บ",
) -> InspectResponse:
    """Scan a general webpage for embedded video, audio, og:media, and direct downloadable file links."""
    validate_public_url(url)
    async with httpx.AsyncClient(
        headers=DEFAULT_HEADERS,
        follow_redirects=True,
        timeout=settings.HTTP_TIMEOUT_SECONDS,
    ) as client:
        resp = await client.get(url)
        resp.raise_for_status()
        final_url = str(resp.url)
        html = resp.text

    soup = BeautifulSoup(html, "lxml")
    page_title = (soup.title.get_text(" ", strip=True) if soup.title else "") or urlparse(final_url).hostname or "Webpage"

    found: list[MediaEntry] = []
    seen: set[str] = set()

    def _add(raw_link: str | None, fallback_kind: str, label_hint: str | None = None) -> None:
        if not raw_link:
            return
        abs_url = urljoin(final_url, raw_link.strip())
        if not abs_url.startswith(("http://", "https://")) or abs_url in seen:
            return
        seen.add(abs_url)
        fname = sanitize_filename(label_hint or _filename_from_url(abs_url))
        ext = _ext_from_filename(fname)
        kind = _kind_from_mime_or_ext(None, ext)
        if kind == "file" and fallback_kind in ("video", "audio", "image"):
            kind = fallback_kind
        found.append(
            MediaEntry(
                id=f"web-{len(found) + 1}",
                title=fname,
                url=abs_url,
                direct_url=abs_url,
                ext=ext,
                kind=kind,  # type: ignore[arg-type]
                headers={"Referer": final_url},
            )
        )

    # OpenGraph video / audio
    for meta in soup.select('meta[property="og:video"], meta[property="og:video:url"], meta[property="og:audio"]'):
        prop = meta.get("property", "")
        _add(meta.get("content"), "video" if "video" in prop else "audio")

    # HTML5 <video>, <audio>, <source>
    for el in soup.select("video[src], video source[src]"):
        _add(el.get("src"), "video")
    for el in soup.select("audio[src], audio source[src]"):
        _add(el.get("src"), "audio")

    # Direct file links in <a href>
    for anchor in soup.select("a[href]"):
        href = (anchor.get("href") or "").strip()
        if not href or href.startswith(("#", "javascript:", "mailto:")):
            continue
        abs_url = urljoin(final_url, href)
        path_lower = urlparse(abs_url).path.lower()
        ext_match = re.search(r"(\.[a-z0-9]{2,5})$", path_lower)
        has_download_attr = anchor.has_attr("download")
        if has_download_attr or (ext_match and ext_match.group(1) in DIRECT_FILE_EXTENSIONS):
            hint = anchor.get("download") if isinstance(anchor.get("download"), str) and anchor.get("download") else None
            _add(abs_url, "file", hint)
        if len(found) >= 40:
            break

    if not found:
        raise RuntimeError(
            "ไม่พบวิดีโอ เสียง หรือลิงก์ไฟล์ดาวน์โหลดในหน้าเว็บนี้ "
            "(บางเว็บอาจต้องล็อกอิน มี CAPTCHA หรือโหลดลิงก์ด้วยสคริปต์ฝั่งเบราว์เซอร์)"
        )

    primary = found[0]
    formats = [
        FormatOption(
            id=e.id,
            label=f"{e.title[:54]} ({(e.ext or 'file').upper()})",
            ext=e.ext or "bin",
            kind=e.kind,
            resolution="พบในหน้าเว็บ",
            direct_url=e.direct_url,
            headers=e.headers,
            recommended=(e.id == primary.id),
        )
        for e in found[:25]
    ]

    return InspectResponse(
        url=url,
        platform=platform,
        platform_label=platform_label,
        engine="webpage",
        title=page_title[:120],
        webpage_url=final_url,
        filename=primary.title,
        is_playlist=len(found) > 1,
        can_direct_stream=True,
        direct_url=primary.direct_url,
        direct_headers=primary.headers,
        formats=formats,
        entries=found if len(found) > 1 else [],
        notes=[f"สแกนพบไฟล์และสื่อที่ดาวน์โหลดได้ทั้งหมด {len(found)} รายการจากหน้าเว็บนี้"],
    )
