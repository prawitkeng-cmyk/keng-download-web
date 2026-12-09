"""Automated backend verification tests for KengDown YouTube MP4/MP3 API."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from backend.app.config import settings
from backend.app.engines.detector import NonYouTubeURLError, parse_youtube_url
from backend.app.engines.ytdlp_engine import _build_youtube_formats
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
    assert body["supported_formats"] == ["mp4", "mp3"]
    assert "yt-dlp" in body["supported_engines"]


def test_pwa_static_routes_and_backend_isolation(client: TestClient) -> None:
    root_res = client.get("/")
    assert root_res.status_code == 200
    assert "YouTube" in root_res.text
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
        "ftp://youtube.com/watch?v=dQw4w9WgXcQ",
        "http://127.0.0.1:8000/secret",
        "http://localhost/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/internal",
        "http://192.168.1.1/",
        "http://[::1]/",
    ],
)
def test_ssrf_guard_blocks_private_and_invalid_urls(bad_url: str) -> None:
    with pytest.raises(UnsafeURLError):
        validate_public_url(bad_url, resolve_dns=False)


@pytest.mark.parametrize(
    ("url", "expected_kind", "expected_vid"),
    [
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "video", "dQw4w9WgXcQ"),
        ("https://youtu.be/dQw4w9WgXcQ?t=42", "video", "dQw4w9WgXcQ"),
        ("https://m.youtube.com/watch?v=dQw4w9WgXcQ", "video", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/shorts/dQw4w9WgXcQ", "shorts", "dQw4w9WgXcQ"),
        ("https://music.youtube.com/watch?v=dQw4w9WgXcQ", "music", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/live/dQw4w9WgXcQ", "live", "dQw4w9WgXcQ"),
        ("https://www.youtube.com/playlist?list=PL1234567890", "playlist", None),
    ],
)
def test_youtube_url_parser_accepts_valid_links(
    url: str, expected_kind: str, expected_vid: str | None
) -> None:
    target = parse_youtube_url(url)
    assert target.kind == expected_kind
    assert target.video_id == expected_vid


@pytest.mark.parametrize(
    "non_yt_url",
    [
        "https://x.com/user/status/1234567890",
        "https://t.me/durov/123",
        "https://www.tiktok.com/@creator/video/12345",
        "https://www.mediafire.com/file/abc123/test.zip/file",
        "https://drive.google.com/file/d/1AbCdEfGhI/view",
        "https://example.org/files/video.mp4",
        "https://www.youtube.com/",
        "https://www.youtube.com/results?search_query=music",
    ],
)
def test_youtube_url_parser_rejects_non_youtube_or_incomplete(non_yt_url: str) -> None:
    with pytest.raises(NonYouTubeURLError):
        parse_youtube_url(non_yt_url)


def test_api_rejects_non_youtube_urls(client: TestClient) -> None:
    res = client.post("/api/inspect", json={"url": "https://x.com/user/status/12345"})
    assert res.status_code == 400
    assert "YouTube" in res.json()["detail"]

    res_job = client.post("/api/jobs", json={"url": "https://t.me/durov/123", "mode": "mp4"})
    assert res_job.status_code == 400


def test_optional_api_key_enforcement(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "API_ACCESS_KEY", "secret-yt-key")
    res_unauth = client.post(
        "/api/inspect",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ"},
    )
    assert res_unauth.status_code == 401

    res_health = client.get("/api/health")
    assert res_health.status_code == 200
    assert res_health.json()["auth_required"] is True


def test_curated_youtube_formats_only_mp4_and_mp3() -> None:
    sample_info = {
        "duration": 180,
        "formats": [
            {"format_id": "137", "height": 1080, "fps": 30, "ext": "mp4", "vcodec": "avc1.640028", "acodec": "none", "tbr": 3200},
            {"format_id": "136", "height": 720, "fps": 30, "ext": "mp4", "vcodec": "avc1.4d401f", "acodec": "none", "tbr": 1500},
            {"format_id": "140", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "tbr": 128},
        ],
    }
    options = _build_youtube_formats(sample_info, ffmpeg_ok=True)
    exts = {opt.ext for opt in options}
    assert exts == {"mp4", "mp3"}
    ids = [opt.id for opt in options]
    assert "best_mp4" in ids
    assert "audio:mp3:320" in ids
    assert "audio:mp3:192" in ids
    assert "audio:mp3:128" in ids


def test_sanitize_filename_and_thai_content_disposition() -> None:
    assert sanitize_filename("../../etc/passwd") == "passwd"
    assert sanitize_filename('เพลงเพราะ: "2026"?.mp3') == "เพลงเพราะ_ _2026__.mp3"
    header = build_content_disposition("เพลงไทย 2026.mp3")
    assert "attachment;" in header
    assert "filename*=UTF-8''" in header
