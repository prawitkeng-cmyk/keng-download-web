"""Pydantic request and response models for the KengDown API."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class InspectRequest(BaseModel):
    url: str = Field(..., description="Target URL to inspect")
    cookies: str | None = Field(default=None, description="Optional Netscape cookies.txt text")
    include_playlist: bool = Field(default=False, description="Expand playlist entries if available")


class FormatOption(BaseModel):
    id: str
    label: str
    ext: str
    kind: Literal["video", "audio", "file", "image", "subtitle"] = "video"
    resolution: str | None = None
    fps: int | None = None
    vcodec: str | None = None
    acodec: str | None = None
    filesize: int | None = None
    tbr: float | None = None
    has_video: bool = True
    has_audio: bool = True
    direct_url: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    recommended: bool = False


class MediaEntry(BaseModel):
    id: str
    title: str
    url: str
    ext: str | None = None
    kind: Literal["video", "audio", "file", "image"] = "file"
    filesize: int | None = None
    duration: float | None = None
    thumbnail: str | None = None
    direct_url: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)


class InspectResponse(BaseModel):
    url: str
    platform: str
    platform_label: str
    engine: Literal["yt-dlp", "telegram", "filehost", "direct", "webpage"]
    title: str
    uploader: str | None = None
    duration: float | None = None
    thumbnail: str | None = None
    webpage_url: str | None = None
    filename: str | None = None
    mime_type: str | None = None
    filesize: int | None = None
    is_playlist: bool = False
    can_direct_stream: bool = False
    direct_url: str | None = None
    direct_headers: dict[str, str] = Field(default_factory=dict)
    formats: list[FormatOption] = Field(default_factory=list)
    subtitles: list[str] = Field(default_factory=list)
    entries: list[MediaEntry] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class DownloadRequest(BaseModel):
    url: str
    mode: Literal["auto", "video", "audio", "direct"] = "auto"
    format_id: str | None = None
    audio_format: Literal["mp3", "m4a", "opus", "wav"] = "mp3"
    subtitle_lang: str | None = None
    filename: str | None = None
    cookies: str | None = None
    direct_url: str | None = None
    direct_headers: dict[str, str] = Field(default_factory=dict)


class JobSnapshot(BaseModel):
    job_id: str
    url: str
    platform: str
    title: str
    status: Literal["queued", "inspecting", "downloading", "merging", "ready", "error", "canceled"]
    progress: float = 0.0
    speed: float | None = None
    eta: int | None = None
    downloaded_bytes: int = 0
    total_bytes: int | None = None
    filename: str | None = None
    filesize: int | None = None
    download_url: str | None = None
    error: str | None = None
    created_at: float
    updated_at: float
    meta: dict[str, Any] = Field(default_factory=dict)


class HealthResponse(BaseModel):
    status: Literal["ok"] = "ok"
    app: str
    version: str
    yt_dlp_version: str
    ffmpeg_available: bool
    ffmpeg_version: str | None = None
    telegram_bot_configured: bool
    auth_required: bool
    active_jobs: int
    total_jobs: int
    supported_engines: list[str]
