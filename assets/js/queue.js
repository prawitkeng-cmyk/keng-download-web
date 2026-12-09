/* Transfer Queue manager for YouTube MP4 and MP3 downloads */

import {
  cancelJobApi,
  createJobApi,
  normalizeApiBase,
  subscribeJobProgress,
} from "./api.js";

export function triggerBrowserDownload(url, filename = "") {
  const a = document.createElement("a");
  a.href = url;
  if (filename) a.download = filename;
  a.rel = "noopener noreferrer";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export class TransferQueue {
  constructor({ getConnection, onChange, onCompleted }) {
    this.items = [];
    this.subscriptions = new Map();
    this.getConnection = getConnection;
    this.onChange = onChange;
    this.onCompleted = onCompleted;
  }

  emit() {
    if (this.onChange) this.onChange(this.items);
  }

  async startJob({
    url,
    title,
    mode = "mp4",
    formatId = null,
    formatLabel = "MP4",
    mp3Bitrate = "320",
    subtitleLang = null,
    cookies = null,
  }) {
    const conn = this.getConnection();
    const id = `yt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const ext = mode === "mp3" || (formatId || "").startsWith("audio:mp3") ? "mp3" : "mp4";

    const requestPayload = {
      url,
      mode: ext,
      format_id: formatId,
      mp3_bitrate: mp3Bitrate,
      subtitle_lang: subtitleLang || null,
      cookies: cookies || null,
    };

    const item = {
      id,
      jobId: null,
      url,
      ext,
      title: title || url,
      filename: null,
      formatLabel,
      status: "queued",
      progress: 0,
      speed: null,
      eta: null,
      downloadedBytes: 0,
      totalBytes: null,
      filesize: null,
      downloadUrl: null,
      error: null,
      requestPayload,
    };

    this.items.unshift(item);
    this.emit();

    if (!conn.backendConnected) {
      item.status = "error";
      item.error = "ยังไม่ได้เชื่อมต่อ Cloud Backend กรุณาตั้งค่าในแท็บ Cloud ก่อนดาวน์โหลด";
      this.emit();
      return item;
    }

    try {
      const snap = await createJobApi(conn.apiBase, conn.apiKey, requestPayload);
      item.jobId = snap.job_id;
      this._applySnapshot(item, snap, conn.apiBase);
      this.emit();

      const stopSub = subscribeJobProgress(
        conn.apiBase,
        conn.apiKey,
        snap.job_id,
        (nextSnap) => {
          this._applySnapshot(item, nextSnap, conn.apiBase);
          this.emit();
        },
        (finalSnap) => {
          this.subscriptions.delete(item.id);
          this._applySnapshot(item, finalSnap, conn.apiBase);
          this.emit();
          if (item.status === "ready" && item.downloadUrl) {
            if (conn.autoSave) {
              triggerBrowserDownload(item.downloadUrl, item.filename || "");
            }
            if (this.onCompleted) {
              this.onCompleted({
                url: item.url,
                title: item.title,
                ext: item.ext,
                formatLabel: item.formatLabel,
                filesize: item.filesize,
              });
            }
          }
        }
      );
      this.subscriptions.set(item.id, stopSub);
    } catch (err) {
      item.status = "error";
      item.error = err.message || "ไม่สามารถเริ่มงานดาวน์โหลดได้";
      this.emit();
    }

    return item;
  }

  _applySnapshot(item, snap, apiBase) {
    if (!snap) return;
    if (snap.title && snap.title !== "YouTube") item.title = snap.title;
    if (snap.filename) item.filename = snap.filename;
    if (snap.status) item.status = snap.status;
    if (typeof snap.progress === "number") item.progress = snap.progress;
    item.speed = snap.speed ?? null;
    item.eta = snap.eta ?? null;
    item.downloadedBytes = snap.downloaded_bytes ?? item.downloadedBytes;
    item.totalBytes = snap.total_bytes ?? item.totalBytes;
    item.filesize = snap.filesize ?? item.filesize;
    item.error = snap.error ?? null;
    if (snap.download_url) {
      const base = normalizeApiBase(apiBase);
      item.downloadUrl = snap.download_url.startsWith("http")
        ? snap.download_url
        : `${base}${snap.download_url}`;
    }
  }

  async cancelOrRemove(id) {
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx === -1) return;
    const item = this.items[idx];
    const stopSub = this.subscriptions.get(id);
    if (stopSub) {
      stopSub();
      this.subscriptions.delete(id);
    }
    const conn = this.getConnection();
    if (item.jobId && conn.backendConnected) {
      cancelJobApi(conn.apiBase, conn.apiKey, item.jobId).catch(() => {});
    }
    this.items.splice(idx, 1);
    this.emit();
  }

  async retry(id) {
    const item = this.items.find((i) => i.id === id);
    if (!item) return;
    const req = item.requestPayload || {};
    await this.cancelOrRemove(id);
    return this.startJob({
      url: item.url,
      title: item.title,
      mode: req.mode || item.ext,
      formatId: req.format_id || null,
      formatLabel: item.formatLabel,
      mp3Bitrate: req.mp3_bitrate || "320",
      subtitleLang: req.subtitle_lang || null,
      cookies: req.cookies || null,
    });
  }

  clearFinished() {
    const removed = this.items.filter((i) => ["ready", "error", "canceled"].includes(i.status));
    this.items = this.items.filter((i) => !["ready", "error", "canceled"].includes(i.status));
    this.emit();
    return removed;
  }
}
