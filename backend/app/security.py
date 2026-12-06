"""Security helpers: SSRF URL validation, safe filenames, and header sanitization."""

from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import quote, urlparse

BLOCKED_HOSTNAMES = {
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata.google.internal",
    "metadata",
    "169.254.169.254",
    "100.100.100.200",
}

INVALID_FILENAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


class UnsafeURLError(ValueError):
    """Raised when a URL fails scheme or SSRF safety validation."""


def _is_ip_blocked(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    )


def validate_public_url(url: str, resolve_dns: bool = True) -> str:
    """Validate that URL is http(s) and does not point to internal/private hosts.

    Raises UnsafeURLError on invalid scheme, missing host, or private/loopback target.
    """
    cleaned = (url or "").strip()
    if not cleaned:
        raise UnsafeURLError("กรุณาระบุลิงก์ URL")

    if len(cleaned) > 4096:
        raise UnsafeURLError("ลิงก์ URL ยาวเกินกำหนด")

    parsed = urlparse(cleaned)
    if parsed.scheme.lower() not in ("http", "https"):
        raise UnsafeURLError("รองรับเฉพาะลิงก์ http:// หรือ https:// เท่านั้น")

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise UnsafeURLError("ไม่พบชื่อโดเมนในลิงก์ URL")

    if hostname in BLOCKED_HOSTNAMES or hostname.endswith(".local") or hostname.endswith(".internal"):
        raise UnsafeURLError("ไม่อนุญาตให้เข้าถึงที่อยู่เครือข่ายภายใน (Local/Internal)")

    # Direct IP literal check
    try:
        ip_literal = ipaddress.ip_address(hostname)
    except ValueError:
        ip_literal = None

    if ip_literal is not None:
        if _is_ip_blocked(ip_literal):
            raise UnsafeURLError("ไม่อนุญาตให้เชื่อมต่อ IP เครือข่ายส่วนตัวหรือ Loopback")
        return cleaned

    if resolve_dns:
        try:
            infos = socket.getaddrinfo(hostname, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
        except socket.gaierror:
            # Let downstream HTTP client report DNS error clearly if offline or invalid domain
            return cleaned

        for info in infos:
            addr = info[4][0]
            try:
                ip_obj = ipaddress.ip_address(addr)
            except ValueError:
                continue
            if _is_ip_blocked(ip_obj):
                raise UnsafeURLError("โดเมนนี้ชี้ไปยัง IP เครือข่ายส่วนตัวซึ่งถูกบล็อกเพื่อความปลอดภัย")

    return cleaned


def sanitize_filename(name: str, fallback: str = "download") -> str:
    """Return a clean, cross-platform safe filename without path traversal."""
    if not name:
        return fallback
    # Strip any directory components
    base = name.replace("\\", "/").split("/")[-1].strip()
    base = INVALID_FILENAME_CHARS.sub("_", base)
    base = re.sub(r"\s+", " ", base).strip(" .")
    if not base or base in (".", ".."):
        return fallback
    # Limit length while preserving extension
    if len(base) > 180:
        parts = base.rsplit(".", 1)
        if len(parts) == 2 and len(parts[1]) <= 12:
            base = f"{parts[0][:165]}.{parts[1]}"
        else:
            base = base[:180]
    return base


def build_content_disposition(filename: str) -> str:
    """Build RFC 5987 Content-Disposition header supporting Thai & Unicode filenames."""
    safe = sanitize_filename(filename)
    ascii_fallback = safe.encode("ascii", "ignore").decode("ascii").strip()
    if not ascii_fallback or ascii_fallback.startswith("."):
        ext = f".{safe.rsplit('.', 1)[1]}" if "." in safe else ""
        ascii_fallback = f"download{ext}"
    ascii_fallback = ascii_fallback.replace('"', "")
    utf8_encoded = quote(safe, safe="")
    return f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{utf8_encoded}'
