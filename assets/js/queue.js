/* Transfer Queue manager — handles cloud yt-dlp jobs, zero-disk stream proxy, and client direct downloads */

import {
  cancelJobApi,
  createJobApi,
  createStreamTicketApi,
  normalizeApiBase,
  subscribeJobProgress,
} from "./api.js";
import { classifyUrl } from "./detector.js";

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

  activeCount() {
    return this.items.filter((i) =>
      ["queued", "inspecting", "downloading", "merging", "streaming"].includes(i.status)
    ).length;
  }

  /** Trigger a zero-disk direct download (via Cloud Stream Proxy if connected, else direct URL) */
  async startDirectTransfer({ url, directUrl, filename, headers = {}, platform, platformLabel, formatLabel, filesize }) {
    const conn = this.getConnection();
    const id = `dir-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const item = {
      id,
      jobId: null,
      kind: "direct",
      url,
      directUrl: directUrl || url,
      headers,
      platform: platform || classifyUrl(url).platform,
      platformLabel: platformLabel || classifyUrl(url).label,
      title: filename || url,
      filename: filename || "download",
      formatLabel: formatLabel || "Direct Stream",
      status: "streaming",
      progress: 35,
      speed: null,
      eta: null,
      filesize: filesize || null,
      downloadUrl: null,
      error: null,
      requestPayload: null,
    };

    this.items.unshift(item);
    this.emit();

    try {
      let finalUrl = item.directUrl;
      if (conn.backendConnected) {
        const ticket = await createStreamTicketApi(conn.apiBase, conn.apiKey, {
          url: item.directUrl,
          filename: item.filename,
          headers: item.headers,
        });
        finalUrl = ticket.absoluteUrl;
      }

      item.downloadUrl = finalUrl;
      item.status = "ready";
      item.progress = 100;
      this.emit();

      triggerBrowserDownload(finalUrl, item.filename);

      if (this.onCompleted) {
        this.onCompleted({
          url: item.url,
          title: item.title,
          platform: item.platform,
          platformLabel: item.platformLabel,
          formatLabel: item.formatLabel,
          filesize: item.filesize,
        });
      }
    } catch (err) {
      item.status = "error";
      item.error = err.message || "ไม่สามารถสร้างลิงก์สตรีมดาวน์โหลดได้";
      this.emit();
    }
    return item;
  }

  /** Queue a Cloud Backend job (yt-dlp + ffmpeg merge/audio conversion) */
  async startCloudJob({
    url,
    title,
    platform,
    platformLabel,
    mode = "auto",
    formatId = null,
    formatLabel = "Auto",
    audioFormat = "mp3",
    subtitleLang = null,
    filename = null,
    cookies = null,
  }) {
    const conn = this.getConnection();
    const id = `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const detected = classifyUrl(url);

    const requestPayload = {
      url,
      mode,
      format_id: formatId,
      audio_format: audioFormat,
      subtitle_lang: subtitleLang || null,
      filename: filename || null,
      cookies: cookies || null,
    };

    const item = {
      id,
      jobId: null,
      kind: "cloud",
      url,
      platform: platform || detected.platform,
      platformLabel: platformLabel || detected.label,
      title: title || url,
      filename: filename || null,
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
      item.error = "ยังไม่ได้เชื่อมต่อ Cloud Backend สำหรับงานประมวลผลวิดีโอ/เสียง";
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
                platform: item.platform,
                platformLabel: item.platformLabel,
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
    if (snap.title && snap.title !== item.platformLabel) item.title = snap.title;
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
    await this.cancelOrRemove(id);
    if (item.kind === "direct") {
      return this.startDirectTransfer({
        url: item.url,
        directUrl: item.directUrl,
        filename: item.filename,
        headers: item.headers,
        platform: item.platform,
        platformLabel: item.platformLabel,
        formatLabel: item.formatLabel,
        filesize: item.filesize,
      });
    }
    const req = item.requestPayload || {};
    return this.startCloudJob({
      url: item.url,
      title: item.title,
      platform: item.platform,
      platformLabel: item.platformLabel,
      mode: req.mode || "auto",
      formatId: req.format_id || null,
      formatLabel: item.formatLabel,
      audioFormat: req.audio_format || "mp3",
      subtitleLang: req.subtitle_lang || null,
      filename: req.filename || null,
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
