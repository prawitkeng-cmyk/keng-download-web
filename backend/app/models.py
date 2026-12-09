"""Pydantic request and response models for KengDown YouTube MP4/MP3 API."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class InspectRequest(BaseModel):
    url: str = Field(..., description="YouTube URL to inspect")
    cookies: str | None = Field(default=None, description="Optional Netscape cookies.txt text")
    include_playlist: bool = Field(default=False, description="Expand playlist entries if available")


class FormatOption(BaseModel):
    id: str
    label: str
    ext: Literal["mp4", "mp3"]
    kind: Literal["video", "audio"]
    resolution: str | None = None
    fps: int | None = None
    vcodec: str | None = None
    acodec: str | None = None
    filesize: int | None = None
    tbr: float | None = None
    recommended: bool = False


class MediaEntry(BaseModel):
    id: str
    title: str
    url: str
    duration: float | None = None
    thumbnail: str | None = None


class InspectResponse(BaseModel):
    url: str
    platform: Literal["youtube"] = "youtube"
    platform_label: str = "YouTube"
    engine: Literal["yt-dlp"] = "yt-dlp"
    title: str
    uploader: str | None = None
    duration: float | None = None
    thumbnail: str | None = None
    webpage_url: str | None = None
    filename: str | None = None
    is_playlist: bool = False
    formats: list[FormatOption] = Field(default_factory=list)
    subtitles: list[str] = Field(default_factory=list)
    entries: list[MediaEntry] = Field(default_factory=list)
    notes: list[str] = Field(default_factory=list)


class DownloadRequest(BaseModel):
    url: str
    mode: Literal["mp4", "mp3", "video", "audio", "auto"] = "mp4"
    format_id: str | None = None
    mp3_bitrate: Literal["320", "192", "128"] = "320"
    subtitle_lang: str | None = None
    cookies: str | None = None


class JobSnapshot(BaseModel):
    job_id: str
    url: str
    platform: str = "youtube"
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
    auth_required: bool
    active_jobs: int
    total_jobs: int
    supported_formats: list[str] = Field(default_factory=lambda: ["mp4", "mp3"])
    supported_engines: list[str]
