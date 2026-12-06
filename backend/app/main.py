"""FastAPI server for KengDown Universal Link Downloader."""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from typing import AsyncIterator

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .config import settings
from .engines.detector import detect_target
from .engines.filehost_engine import probe_direct_url, resolve_filehost, scan_webpage_downloads
from .engines.telegram_engine import inspect_telegram
from .engines.ytdlp_engine import (
    DEFAULT_UA,
    get_ffmpeg_info,
    get_ytdlp_version,
    inspect_media,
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
            detail="จำเป็นต้องระบุ API Access Key ให้ถูกต้อง (ตั้งค่าในแท็บเชื่อมต่อ Cloud)",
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
        telegram_bot_configured=bool(settings.TELEGRAM_BOT_TOKEN),
        auth_required=bool(settings.API_ACCESS_KEY),
        active_jobs=job_manager.active_count(),
        total_jobs=job_manager.total_count(),
        supported_engines=["yt-dlp", "ffmpeg" if ffmpeg_ok else "no-ffmpeg", "telegram", "filehost", "direct-stream", "webpage-scan"],
    )


@app.post("/api/inspect", response_model=InspectResponse, dependencies=[Depends(require_api_key)])
async def inspect_url(req: InspectRequest) -> InspectResponse:
    """Inspect any supported URL and return metadata, qualities, or direct files."""
    try:
        clean_url = validate_public_url(req.url)
    except UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    target = detect_target(clean_url)

    try:
        if target.preferred_engine == "telegram":
            try:
                return await inspect_telegram(clean_url)
            except Exception as tg_exc:
                # Fallback to yt-dlp for Telegram video embeds where applicable
                try:
                    return await asyncio.to_thread(
                        inspect_media,
                        clean_url,
                        target.platform,
                        target.platform_label,
                        req.cookies,
                        req.include_playlist,
                    )
                except Exception:
                    raise RuntimeError(str(tg_exc)) from tg_exc

        if target.preferred_engine == "filehost":
            try:
                return await resolve_filehost(clean_url, target.platform, target.platform_label)
            except Exception as fh_exc:
                # Archive.org or similar media host may be supported natively by yt-dlp
                if target.platform in ("archive", "huggingface"):
                    try:
                        return await asyncio.to_thread(
                            inspect_media,
                            clean_url,
                            target.platform,
                            target.platform_label,
                            req.cookies,
                            req.include_playlist,
                        )
                    except Exception:
                        pass
                raise RuntimeError(str(fh_exc)) from fh_exc

        if target.preferred_engine == "direct":
            probed = await probe_direct_url(clean_url, target.platform, target.platform_label)
            if probed:
                return probed
            # URL ended in an extension but served HTML: try yt-dlp, then webpage scan
            try:
                return await asyncio.to_thread(
                    inspect_media,
                    clean_url,
                    target.platform,
                    target.platform_label,
                    req.cookies,
                    req.include_playlist,
                )
            except Exception:
                return await scan_webpage_downloads(clean_url, target.platform, target.platform_label)

        if target.preferred_engine == "yt-dlp":
            return await asyncio.to_thread(
                inspect_media,
                clean_url,
                target.platform,
                target.platform_label,
                req.cookies,
                req.include_playlist,
            )

        # Unknown generic webpage:
        # 1) Check if it's actually a direct binary/file download without extension
        probed = await probe_direct_url(clean_url, "direct", "ลิงก์ไฟล์ตรง")
        if probed:
            return probed

        # 2) Try yt-dlp (handles 1,000+ niche video/audio sites)
        try:
            return await asyncio.to_thread(
                inspect_media,
                clean_url,
                target.platform,
                target.platform_label,
                req.cookies,
                req.include_playlist,
            )
        except Exception:
            # 3) Fall back to HTML downloadable media/file scanner
            return await scan_webpage_downloads(clean_url, target.platform, target.platform_label)

    except HTTPException:
        raise
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"ปลายทางตอบกลับ HTTP {exc.response.status_code} ไม่สามารถดึงข้อมูลได้",
        ) from exc
    except httpx.RequestError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"ไม่สามารถเชื่อมต่อไปยังเว็บปลายทางได้: {exc.__class__.__name__}",
        ) from exc
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


class StreamTicketRequest(BaseModel):
    url: str
    filename: str | None = None
    headers: dict[str, str] = {}


@app.post("/api/stream-ticket", dependencies=[Depends(require_api_key)])
async def create_stream_ticket(req: StreamTicketRequest) -> JSONResponse:
    """Issue a short-lived zero-disk streaming download URL safe for native browser downloads."""
    try:
        clean_url = validate_public_url(req.url)
    except UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Only allow safe pass-through upstream headers (Referer, Cookie, Origin)
    allowed_keys = {"referer", "cookie", "origin", "accept"}
    safe_headers = {
        k: v for k, v in (req.headers or {}).items()
        if k.lower() in allowed_keys and isinstance(v, str) and len(v) < 2048
    }

    ticket = job_manager.create_stream_ticket(
        target_url=clean_url,
        filename=req.filename or "download",
        headers=safe_headers,
    )
    return JSONResponse(
        {
            "ticket_id": ticket.ticket_id,
            "stream_url": f"/api/stream/{ticket.ticket_id}",
            "filename": ticket.filename,
        }
    )


@app.get("/api/stream/{ticket_id}")
async def stream_proxied_file(ticket_id: str, request: Request) -> StreamingResponse:
    """Stream a direct/file-host download straight to the user without storing on cloud disk."""
    ticket = job_manager.get_stream_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="ลิงก์ดาวน์โหลดหมดอายุแล้ว กรุณาวิเคราะห์ลิงก์ใหม่อีกครั้ง")

    try:
        validate_public_url(ticket.target_url)
    except UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    upstream_headers = {"User-Agent": DEFAULT_UA, **ticket.headers}
    range_hdr = request.headers.get("range")
    if range_hdr:
        upstream_headers["Range"] = range_hdr

    client = httpx.AsyncClient(
        follow_redirects=True,
        timeout=httpx.Timeout(connect=20.0, read=300.0, write=60.0, pool=20.0),
    )
    req_obj = client.build_request("GET", ticket.target_url, headers=upstream_headers)
    try:
        upstream = await client.send(req_obj, stream=True)
    except Exception as exc:
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"ไม่สามารถเชื่อมต่อไฟล์ต้นทางได้: {exc}") from exc

    if upstream.status_code >= 400:
        code = upstream.status_code
        await upstream.aclose()
        await client.aclose()
        raise HTTPException(status_code=502, detail=f"ไฟล์ต้นทางตอบกลับ HTTP {code}")

    response_headers: dict[str, str] = {
        "Content-Disposition": build_content_disposition(ticket.filename),
        "Cache-Control": "no-store",
    }
    for passthrough in ("content-length", "content-range", "accept-ranges"):
        if passthrough in upstream.headers:
            response_headers[passthrough.title()] = upstream.headers[passthrough]

    media_type = upstream.headers.get("content-type", "application/octet-stream")

    async def body_iterator() -> AsyncIterator[bytes]:
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=128 * 1024):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        body_iterator(),
        status_code=upstream.status_code,
        media_type=media_type,
        headers=response_headers,
    )


@app.post("/api/jobs", response_model=JobSnapshot, dependencies=[Depends(require_api_key)])
async def start_download_job(req: DownloadRequest) -> JobSnapshot:
    """Queue a background yt-dlp/ffmpeg or direct download job."""
    try:
        return await job_manager.create_job(req)
    except UnsafeURLError as exc:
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
    """Server-Sent Events stream reporting real-time job progress, speed, and ETA."""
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
    """Serve the completed merged media file with Unicode-safe attachment headers."""
    job = job_manager.get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="ไม่พบไฟล์งานนี้หรือไฟล์หมดอายุแล้ว")

    # Authenticate via job's unique file ticket OR master API key
    ticket_ok = bool(ticket and ticket == job.file_ticket)
    key_ok = bool(not settings.API_ACCESS_KEY or (x_api_key and x_api_key == settings.API_ACCESS_KEY))
    if not (ticket_ok or key_ok):
        raise HTTPException(status_code=401, detail="ไม่มีสิทธิ์ดาวน์โหลดไฟล์นี้")

    if job.status != "ready" or not job.file_path or not job.file_path.is_file():
        raise HTTPException(status_code=409, detail="ไฟล์ยังเตรียมไม่เสร็จหรือถูกลบไปแล้ว")

    filename = job.filename or job.file_path.name
    return FileResponse(
        path=str(job.file_path),
        media_type="application/octet-stream",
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
# Safe allowlisted PWA static hosting (serves the exact same PWA from Cloud)
# Never exposes backend/, Dockerfile, .env, or repository internals!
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
