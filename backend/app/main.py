"""FastAPI server for KengDown YouTube MP4 / MP3 Downloader."""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .config import settings
from .engines.detector import NonYouTubeURLError, parse_youtube_url
from .engines.ytdlp_engine import (
    get_ffmpeg_info,
    get_ytdlp_version,
    inspect_youtube,
)
from .jobs import job_manager
from .models import DownloadRequest, HealthResponse, InspectRequest, InspectResponse, JobSnapshot
from .security import UnsafeURLError, build_content_disposition, validate_public_url


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    job_manager.start()
    try:
        yield
    finally:
        await job_manager.stop()


app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition", "Content-Length", "Content-Type"],
)


def require_api_key(
    x_api_key: str | None = Header(default=None),
    api_key_query: str | None = Query(default=None, alias="api_key"),
) -> None:
    """Enforce optional API_ACCESS_KEY when configured on the Cloud backend."""
    if not settings.API_ACCESS_KEY:
        return
    provided = (x_api_key or api_key_query or "").strip()
    if provided != settings.API_ACCESS_KEY:
        raise HTTPException(
            status_code=401,
            detail="จำเป็นต้องระบุ API Access Key ให้ถูกต้อง (ตั้งค่าในแท็บ Cloud)",
        )


@app.get("/api/health", response_model=HealthResponse)
async def health() -> HealthResponse:
    ffmpeg_ok, ffmpeg_ver = get_ffmpeg_info()
    return HealthResponse(
        app=settings.APP_NAME,
        version=settings.APP_VERSION,
        yt_dlp_version=get_ytdlp_version(),
        ffmpeg_available=ffmpeg_ok,
        ffmpeg_version=ffmpeg_ver,
        auth_required=bool(settings.API_ACCESS_KEY),
        active_jobs=job_manager.active_count(),
        total_jobs=job_manager.total_count(),
        supported_formats=["mp4", "mp3"],
        supported_engines=["yt-dlp", "ffmpeg" if ffmpeg_ok else "no-ffmpeg"],
    )


@app.post("/api/inspect", response_model=InspectResponse, dependencies=[Depends(require_api_key)])
async def inspect_url(req: InspectRequest) -> InspectResponse:
    """Inspect a YouTube video, Shorts, Music, or playlist URL for MP4/MP3 options."""
    try:
        clean_url = validate_public_url(req.url)
        target = parse_youtube_url(clean_url)
    except (UnsafeURLError, NonYouTubeURLError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    try:
        return await asyncio.to_thread(
            inspect_youtube,
            target.url,
            target.platform_label,
            req.cookies,
            req.include_playlist,
        )
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@app.post("/api/jobs", response_model=JobSnapshot, dependencies=[Depends(require_api_key)])
async def start_download_job(req: DownloadRequest) -> JobSnapshot:
    """Queue a background YouTube MP4 or MP3 download job."""
    try:
        return await job_manager.create_job(req)
    except (UnsafeURLError, NonYouTubeURLError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/jobs", response_model=list[JobSnapshot], dependencies=[Depends(require_api_key)])
async def list_download_jobs() -> list[JobSnapshot]:
    return job_manager.list_jobs()


@app.get("/api/jobs/{job_id}", response_model=JobSnapshot, dependencies=[Depends(require_api_key)])
async def get_download_job(job_id: str) -> JobSnapshot:
    job = job_manager.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="ไม่พบงานดาวน์โหลดนี้")
    return job.snapshot()


@app.get("/api/jobs/{job_id}/events", dependencies=[Depends(require_api_key)])
async def stream_job_events(job_id: str) -> StreamingResponse:
    """Server-Sent Events stream reporting live YouTube MP4/MP3 progress, speed, and ETA."""
    job = job_manager.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="ไม่พบงานดาวน์โหลดนี้")

    async def event_generator() -> AsyncIterator[str]:
        async for snap in job_manager.subscribe(job_id):
            payload = json.dumps(snap.model_dump(), ensure_ascii=False)
            yield f"data: {payload}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.get("/api/jobs/{job_id}/file")
async def download_completed_job_file(
    job_id: str,
    ticket: str | None = Query(default=None),
    x_api_key: str | None = Header(default=None),
) -> FileResponse:
    """Serve the completed MP4 or MP3 file with Unicode-safe attachment headers."""
    job = job_manager.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="ไม่พบไฟล์งานนี้หรือไฟล์หมดอายุแล้ว")

    ticket_ok = bool(ticket and ticket == job.file_ticket)
    key_ok = bool(not settings.API_ACCESS_KEY or (x_api_key and x_api_key == settings.API_ACCESS_KEY))
    if not (ticket_ok or key_ok):
        raise HTTPException(status_code=401, detail="ไม่มีสิทธิ์ดาวน์โหลดไฟล์นี้")

    if job.status != "ready" or not job.file_path or not job.file_path.is_file():
        raise HTTPException(status_code=409, detail="ไฟล์ยังเตรียมไม่เสร็จหรือถูกลบไปแล้ว")

    filename = job.filename or job.file_path.name
    media_type = "audio/mpeg" if filename.lower().endswith(".mp3") else "video/mp4"
    return FileResponse(
        path=str(job.file_path),
        media_type=media_type,
        headers={
            "Content-Disposition": build_content_disposition(filename),
            "Cache-Control": "no-store",
        },
    )


@app.delete("/api/jobs/{job_id}", dependencies=[Depends(require_api_key)])
async def cancel_download_job(job_id: str) -> JSONResponse:
    ok = job_manager.cancel_job(job_id)
    if not ok:
        raise HTTPException(status_code=404, detail="ไม่พบงานดาวน์โหลดนี้")
    return JSONResponse({"deleted": True, "job_id": job_id})


# ---------------------------------------------------------------------------
# Safe allowlisted PWA static hosting (never exposes backend/, Dockerfile, etc.)
# ---------------------------------------------------------------------------
_ASSETS_DIR = settings.REPO_ROOT / "assets"
if _ASSETS_DIR.is_dir():
    app.mount("/assets", StaticFiles(directory=str(_ASSETS_DIR)), name="assets")


@app.get("/", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
async def serve_pwa_index() -> FileResponse:
    index_path = settings.REPO_ROOT / "index.html"
    if not index_path.is_file():
        raise HTTPException(status_code=404, detail="Frontend index.html not found")
    return FileResponse(str(index_path), media_type="text/html; charset=utf-8")


@app.get("/manifest.json", include_in_schema=False)
async def serve_pwa_manifest() -> FileResponse:
    manifest_path = settings.REPO_ROOT / "manifest.json"
    if not manifest_path.is_file():
        raise HTTPException(status_code=404, detail="manifest.json not found")
    return FileResponse(str(manifest_path), media_type="application/manifest+json")


@app.get("/sw.js", include_in_schema=False)
async def serve_pwa_sw() -> FileResponse:
    sw_path = settings.REPO_ROOT / "sw.js"
    if not sw_path.is_file():
        raise HTTPException(status_code=404, detail="sw.js not found")
    return FileResponse(
        str(sw_path),
        media_type="application/javascript; charset=utf-8",
        headers={"Cache-Control": "no-cache"},
    )
