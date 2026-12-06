"""Automated backend verification tests for KengDown."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.app.config import settings
from backend.app.engines.detector import detect_target
from backend.app.engines.filehost_engine import resolve_gdrive, resolve_github
from backend.app.engines.telegram_engine import _parse_telegram_path
from backend.app.main import app
from backend.app.security import (
    UnsafeURLError,
    build_content_disposition,
    sanitize_filename,
    validate_public_url,
)


@pytest.fixture()
def client() -> TestClient:
    with TestClient(app) as tc:
        yield tc


def test_health_endpoint(client: TestClient) -> None:
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["yt_dlp_version"]
    assert "yt-dlp" in body["supported_engines"]
    assert "telegram" in body["supported_engines"]
    assert "filehost" in body["supported_engines"]


def test_pwa_static_routes_and_backend_isolation(client: TestClient) -> None:
    assert client.get("/").status_code == 200
    assert "KengDown" in client.get("/").text
    assert client.get("/manifest.json").status_code == 200
    assert client.get("/sw.js").status_code == 200
    assert client.get("/assets/css/tokens.css").status_code == 200
    assert client.get("/assets/js/app.js").status_code == 200

    # Ensure backend source and infra files are NEVER exposed via HTTP
    assert client.get("/backend/app/main.py").status_code == 404
    assert client.get("/Dockerfile").status_code == 404
    assert client.get("/render.yaml").status_code == 404


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "file:///etc/passwd",
        "ftp://example.com/file.zip",
        "http://127.0.0.1:8000/secret",
        "http://localhost/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/internal",
        "http://192.168.1.1/",
        "http://[::1]/",
        "http://service.internal/api",
    ],
)
def test_ssrf_guard_blocks_private_and_invalid_urls(bad_url: str) -> None:
    with pytest.raises(UnsafeURLError):
        validate_public_url(bad_url, resolve_dns=False)


def test_inspect_rejects_ssrf_via_api(client: TestClient) -> None:
    res = client.post("/api/inspect", json={"url": "http://169.254.169.254/latest/meta-data/"})
    assert res.status_code == 400


def test_optional_api_key_enforcement(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "API_ACCESS_KEY", "secret-test-key-123")
    res_unauth = client.post("/api/inspect", json={"url": "https://example.com/file.zip"})
    assert res_unauth.status_code == 401

    res_wrong = client.post(
        "/api/inspect",
        json={"url": "https://example.com/file.zip"},
        headers={"X-API-Key": "wrong-key"},
    )
    assert res_wrong.status_code == 401

    # Health remains publicly reachable for cloud container liveness checks
    res_health = client.get("/api/health")
    assert res_health.status_code == 200
    assert res_health.json()["auth_required"] is True


@pytest.mark.parametrize(
    ("url", "expected_platform", "expected_engine"),
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "youtube", "yt-dlp"),
        ("https://youtu.be/dQw4w9WgXcQ", "youtube", "yt-dlp"),
        ("https://x.com/user/status/1234567890", "x", "yt-dlp"),
        ("https://twitter.com/user/status/1234567890", "x", "yt-dlp"),
        ("https://t.me/durov/123", "telegram", "telegram"),
        ("https://t.me/s/durov/123", "telegram", "telegram"),
        ("https://www.tiktok.com/@creator/video/12345", "tiktok", "yt-dlp"),
        ("https://www.mediafire.com/file/abc123/test.zip/file", "mediafire", "filehost"),
        ("https://gofile.io/d/AbCdEf", "gofile", "filehost"),
        ("https://pixeldrain.com/u/XyZ123", "pixeldrain", "filehost"),
        ("https://drive.google.com/file/d/1AbCdEfGhI/view", "gdrive", "filehost"),
        ("https://www.dropbox.com/s/abcdef/archive.zip?dl=0", "dropbox", "filehost"),
        ("https://github.com/prawitkeng-cmyk/keng-download-web", "github", "filehost"),
        ("https://example.org/files/manual.pdf", "direct", "direct"),
        ("https://example.org/blog/post", "web", "webpage"),
    ],
)
def test_platform_detector(url: str, expected_platform: str, expected_engine: str) -> None:
    detected = detect_target(url)
    assert detected.platform == expected_platform
    assert detected.preferred_engine == expected_engine


def test_telegram_path_parsing() -> None:
    assert _parse_telegram_path("https://t.me/durov/312") == ("durov", "312", False)
    assert _parse_telegram_path("https://t.me/s/durov/312") == ("durov", "312", False)
    assert _parse_telegram_path("https://t.me/c/123456789/45") == ("123456789", "45", True)


def test_sanitize_filename_and_thai_content_disposition() -> None:
    assert sanitize_filename("../../etc/passwd") == "passwd"
    assert sanitize_filename('วิดีโอทดสอบ: "ตอนที่ 1"?.mp4') == "วิดีโอทดสอบ_ _ตอนที่ 1__.mp4"
    header = build_content_disposition("สรุปรายงาน 2026.pdf")
    assert "attachment;" in header
    assert "filename*=UTF-8''" in header


@pytest.mark.asyncio
async def test_google_docs_export_resolver() -> None:
    res = await resolve_gdrive("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjK/edit")
    assert res.platform == "gdrive"
    assert res.can_direct_stream is True
    exts = [f.ext for f in res.formats]
    assert "xlsx" in exts and "csv" in exts and "pdf" in exts


@pytest.mark.asyncio
async def test_github_repo_zip_resolver(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake_probe(*_args, **_kwargs):
        return None

    monkeypatch.setattr("backend.app.engines.filehost_engine.probe_direct_url", fake_probe)
    res = await resolve_github("https://github.com/prawitkeng-cmyk/keng-download-web")
    assert res.platform == "github"
    assert res.filename == "keng-download-web-main.zip"
    assert res.direct_url == "https://github.com/prawitkeng-cmyk/keng-download-web/archive/refs/heads/main.zip"


def test_stream_ticket_lifecycle(client: TestClient) -> None:
    res = client.post(
        "/api/stream-ticket",
        json={"url": "https://example.com/sample.pdf", "filename": "เอกสารทดสอบ.pdf"},
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ticket_id"]
    assert body["stream_url"].startswith("/api/stream/")
    assert body["filename"] == "เอกสารทดสอบ.pdf"

    # Non-existent ticket returns 404
    assert client.get("/api/stream/nonexistent-ticket").status_code == 404
