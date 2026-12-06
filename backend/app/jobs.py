"""Async background download job manager with SSE broadcasting and TTL cleanup."""

from __future__ import annotations

import asyncio
import secrets
import shutil
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, AsyncIterator

import httpx

from .config import settings
from .engines.detector import detect_target
from .engines.ytdlp_engine import DEFAULT_UA, download_media_job
from .models import DownloadRequest, JobSnapshot
from .security import sanitize_filename, validate_public_url


@dataclass
class StreamTicket:
    ticket_id: str
    target_url: str
    filename: str
    headers: dict[str, str]
    created_at: float
    expires_at: float


@dataclass
class JobRecord:
    job_id: str
    file_ticket: str
    url: str
    platform: str
    title: str
    status: str = "queued"
    progress: float = 0.0
    speed: float | None = None
    eta: int | None = None
    downloaded_bytes: int = 0
    total_bytes: int | None = None
    filename: str | None = None
    filesize: int | None = None
    file_path: Path | None = None
    work_dir: Path | None = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    canceled: bool = False
    meta: dict[str, Any] = field(default_factory=dict)
    subscribers: list[asyncio.Queue[JobSnapshot]] = field(default_factory=list)

    def snapshot(self) -> JobSnapshot:
        download_url = (
            f"/api/jobs/{self.job_id}/file?ticket={self.file_ticket}"
            if self.status == "ready" and self.file_path and self.file_path.is_file()
            else None
        )
        return JobSnapshot(
            job_id=self.job_id,
            url=self.url,
            platform=self.platform,
            title=self.title,
            status=self.status,  # type: ignore[arg-type]
            progress=round(min(max(self.progress, 0.0), 100.0), 2),
            speed=round(self.speed, 1) if self.speed is not None else None,
            eta=int(self.eta) if self.eta is not None else None,
            downloaded_bytes=self.downloaded_bytes,
            total_bytes=self.total_bytes,
            filename=self.filename,
            filesize=self.filesize,
            download_url=download_url,
            error=self.error,
            created_at=self.created_at,
            updated_at=self.updated_at,
            meta=self.meta,
        )


class JobManager:
    """Coordinates download jobs, SSE listeners, stream tickets, and disk cleanup."""

    def __init__(self) -> None:
        self._jobs: dict[str, JobRecord] = {}
        self._tickets: dict[str, StreamTicket] = {}
        self._semaphore = asyncio.Semaphore(settings.MAX_CONCURRENT_JOBS)
        self._cleanup_task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    def start(self) -> None:
        self._loop = asyncio.get_running_loop()
        if self._cleanup_task is None or self._cleanup_task.done():
            self._cleanup_task = asyncio.create_task(self._cleanup_loop())

    async def stop(self) -> None:
        if self._cleanup_task and not self._cleanup_task.done():
            self._cleanup_task.cancel()
            try:
                await self._cleanup_task
            except asyncio.CancelledError:
                pass
        for job in list(self._jobs.values()):
            self._cleanup_job_files(job)

    def active_count(self) -> int:
        return sum(
            1 for j in self._jobs.values()
            if j.status in ("queued", "inspecting", "downloading", "merging")
        )

    def total_count(self) -> int:
        return len(self._jobs)

    def list_jobs(self) -> list[JobSnapshot]:
        items = sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)
        return [j.snapshot() for j in items[:50]]

    def get_job(self, job_id: str) -> JobRecord | None:
        return self._jobs.get(job_id)

    def create_stream_ticket(
        self,
        target_url: str,
        filename: str,
        headers: dict[str, str] | None = None,
        ttl_seconds: int = 600,
    ) -> StreamTicket:
        validate_public_url(target_url)
        now = time.time()
        ticket_id = secrets.token_urlsafe(24)
        ticket = StreamTicket(
            ticket_id=ticket_id,
            target_url=target_url,
            filename=sanitize_filename(filename or "download"),
            headers=dict(headers or {}),
            created_at=now,
            expires_at=now + ttl_seconds,
        )
        self._tickets[ticket_id] = ticket
        return ticket

    def get_stream_ticket(self, ticket_id: str) -> StreamTicket | None:
        ticket = self._tickets.get(ticket_id)
        if not ticket:
            return None
        if time.time() > ticket.expires_at:
            self._tickets.pop(ticket_id, None)
            return None
        return ticket

    def _notify(self, job: JobRecord) -> None:
        job.updated_at = time.time()
        snap = job.snapshot()
        for q in list(job.subscribers):
            try:
                q.put_nowait(snap)
            except asyncio.QueueFull:
                try:
                    q.get_nowait()
                    q.put_nowait(snap)
                except Exception:
                    pass

    def _notify_threadsafe(self, job: JobRecord) -> None:
        if self._loop and self._loop.is_running():
            self._loop.call_soon_threadsafe(self._notify, job)

    async def subscribe(self, job_id: str) -> AsyncIterator[JobSnapshot]:
        job = self._jobs.get(job_id)
        if not job:
            return
        q: asyncio.Queue[JobSnapshot] = asyncio.Queue(maxsize=32)
        job.subscribers.append(q)
        try:
            yield job.snapshot()
            while True:
                if job.status in ("ready", "error", "canceled"):
                    break
                try:
                    snap = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield snap
                    if snap.status in ("ready", "error", "canceled"):
                        break
                except asyncio.TimeoutError:
                    # Heartbeat snapshot keeps cloud proxies from closing SSE stream
                    yield job.snapshot()
        finally:
            if q in job.subscribers:
                job.subscribers.remove(q)

    async def create_job(self, req: DownloadRequest) -> JobSnapshot:
        validate_public_url(req.url)
        if req.direct_url:
            validate_public_url(req.direct_url)

        detected = detect_target(req.url)
        job_id = secrets.token_hex(8)
        file_ticket = secrets.token_urlsafe(20)
        work_dir = settings.DOWNLOAD_DIR / job_id
        work_dir.mkdir(parents=True, exist_ok=True)

        title = req.filename or detected.platform_label
        job = JobRecord(
            job_id=job_id,
            file_ticket=file_ticket,
            url=req.url,
            platform=detected.platform,
            title=title,
            work_dir=work_dir,
            meta={
                "mode": req.mode,
                "format_id": req.format_id or "auto",
                "platform_label": detected.platform_label,
            },
        )
        self._jobs[job_id] = job
        asyncio.create_task(self._run_job(job, req))
        return job.snapshot()

    async def _run_job(self, job: JobRecord, req: DownloadRequest) -> None:
        async with self._semaphore:
            if job.canceled:
                job.status = "canceled"
                self._notify(job)
                self._cleanup_job_files(job)
                return

            job.status = "downloading"
            self._notify(job)

            try:
                if req.mode == "direct" or req.direct_url:
                    target = req.direct_url or req.url
                    file_path = await self._download_direct_to_disk(
                        job, target, req.filename, req.direct_headers
                    )
                else:
                    file_path = await asyncio.to_thread(
                        self._run_ytdlp_sync, job, req
                    )

                if job.canceled:
                    job.status = "canceled"
                    self._notify(job)
                    self._cleanup_job_files(job)
                    return

                job.file_path = file_path
                job.filename = sanitize_filename(req.filename or file_path.name)
                job.title = job.filename
                job.filesize = file_path.stat().st_size
                job.downloaded_bytes = job.filesize
                job.total_bytes = job.filesize
                job.progress = 100.0
                job.speed = None
                job.eta = 0
                job.status = "ready"
                self._notify(job)
            except Exception as exc:
                if job.canceled:
                    job.status = "canceled"
                    job.error = None
                else:
                    job.status = "error"
                    job.error = str(exc)[:320]
                self._notify(job)
                self._cleanup_job_files(job)

    def _run_ytdlp_sync(self, job: JobRecord, req: DownloadRequest) -> Path:
        last_push = 0.0

        def on_progress(d: dict[str, Any]) -> None:
            nonlocal last_push
            status = d.get("status")
            now = time.monotonic()
            if status == "downloading":
                downloaded = int(d.get("downloaded_bytes") or 0)
                total = d.get("total_bytes") or d.get("total_bytes_estimate")
                total_int = int(total) if total else None
                job.downloaded_bytes = downloaded
                job.total_bytes = total_int
                if total_int and total_int > 0:
                    job.progress = min(99.0, (downloaded / total_int) * 100.0)
                job.speed = float(d["speed"]) if d.get("speed") else None
                job.eta = int(d["eta"]) if d.get("eta") is not None else None
                info = d.get("info_dict") or {}
                if info.get("title"):
                    job.title = str(info["title"])
                if now - last_push >= 0.25:
                    last_push = now
                    self._notify_threadsafe(job)
            elif status == "finished":
                job.status = "merging"
                job.progress = 99.0
                job.speed = None
                job.eta = 0
                self._notify_threadsafe(job)

        assert job.work_dir is not None
        return download_media_job(
            url=req.url,
            dest_dir=job.work_dir,
            mode=req.mode,
            format_id=req.format_id,
            audio_format=req.audio_format,
            subtitle_lang=req.subtitle_lang,
            cookies_text=req.cookies,
            on_progress=on_progress,
            cancel_check=lambda: job.canceled,
        )

    async def _download_direct_to_disk(
        self,
        job: JobRecord,
        target_url: str,
        filename_hint: str | None,
        extra_headers: dict[str, str],
    ) -> Path:
        assert job.work_dir is not None
        validate_public_url(target_url)
        headers = {"User-Agent": DEFAULT_UA, **extra_headers}
        safe_name = sanitize_filename(filename_hint or "download.bin")
        out_path = job.work_dir / safe_name

        started = time.monotonic()
        last_push = 0.0
        downloaded = 0

        async with httpx.AsyncClient(
            headers=headers,
            follow_redirects=True,
            timeout=httpx.Timeout(connect=20.0, read=120.0, write=60.0, pool=20.0),
        ) as client:
            async with client.stream("GET", target_url) as resp:
                resp.raise_for_status()
                total_hdr = resp.headers.get("content-length")
                total = int(total_hdr) if total_hdr and total_hdr.isdigit() else None
                job.total_bytes = total

                with out_path.open("wb") as fh:
                    async for chunk in resp.aiter_bytes(chunk_size=128 * 1024):
                        if job.canceled:
                            raise RuntimeError("ผู้ใช้ยกเลิกการดาวน์โหลด")
                        fh.write(chunk)
                        downloaded += len(chunk)
                        job.downloaded_bytes = downloaded
                        now = time.monotonic()
                        elapsed = max(now - started, 0.05)
                        job.speed = downloaded / elapsed
                        if total and total > 0:
                            job.progress = min(99.5, (downloaded / total) * 100.0)
                            if job.speed > 0:
                                job.eta = int((total - downloaded) / job.speed)
                        if now - last_push >= 0.25:
                            last_push = now
                            self._notify(job)

        return out_path

    def cancel_job(self, job_id: str) -> bool:
        job = self._jobs.get(job_id)
        if not job:
            return False
        job.canceled = True
        if job.status in ("queued", "inspecting", "downloading", "merging"):
            job.status = "canceled"
            self._notify(job)
        self._cleanup_job_files(job)
        self._jobs.pop(job_id, None)
        return True

    def _cleanup_job_files(self, job: JobRecord) -> None:
        if job.work_dir and job.work_dir.exists():
            shutil.rmtree(job.work_dir, ignore_errors=True)

    async def _cleanup_loop(self) -> None:
        while True:
            await asyncio.sleep(120)
            now = time.time()
            # Expire stream tickets
            for tid, t in list(self._tickets.items()):
                if now > t.expires_at:
                    self._tickets.pop(tid, None)
            # Expire completed / errored jobs past TTL
            for jid, job in list(self._jobs.items()):
                if job.status in ("ready", "error", "canceled"):
                    if now - job.updated_at > settings.JOB_TTL_SECONDS:
                        self._cleanup_job_files(job)
                        self._jobs.pop(jid, None)


job_manager = JobManager()
