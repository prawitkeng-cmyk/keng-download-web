/* KengDown YouTube MP4 / MP3 Main Application Controller */

import { checkHealth, inspectYouTubeApi, normalizeApiBase } from "./api.js";
import {
  classifyYouTubeUrl,
  extractUrls,
  formatBytes,
  formatDuration,
  formatEta,
  formatSpeed,
  formatTimeAgo,
} from "./detector.js";
import { TransferQueue, triggerBrowserDownload } from "./queue.js";
import {
  addHistoryItem,
  loadHistory,
  loadSessionCookies,
  loadSettings,
  loadTheme,
  saveHistory,
  saveSessionCookies,
  saveSettings,
  saveTheme,
} from "./storage.js";

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/* ==========================================================================
   App State
   ========================================================================== */
const state = {
  settings: loadSettings(),
  cookies: loadSessionCookies(),
  history: loadHistory(),
  activeTab: "download",
  historyFilter: "all",
  historyQuery: "",
  resultFormatFilter: "all", // "all" | "mp4" | "mp3"
  backendConnected: false,
  backendHealth: null,
  backendLatency: null,
  activeApiBase: "",
  lastInspect: null,
  lastInspectUrl: "",
  deferredInstallPrompt: null,
  snackbarTimer: null,
  undoHandler: null,
};

/* ==========================================================================
   DOM References
   ========================================================================== */
const el = {
  tabs: Array.from(document.querySelectorAll(".nav-tab")),
  panels: {
    download: document.getElementById("panel-download"),
    history: document.getElementById("panel-history"),
    cloud: document.getElementById("panel-cloud"),
  },
  badgeQueue: document.getElementById("badge-queue-count"),
  badgeHistory: document.getElementById("badge-history-count"),
  btnEngineStatus: document.getElementById("btn-engine-status"),
  engineStatusLabel: document.getElementById("engine-status-label"),
  btnInstallPwa: document.getElementById("btn-install-pwa"),
  btnThemeToggle: document.getElementById("btn-theme-toggle"),
  iconSun: document.getElementById("icon-sun"),
  iconMoon: document.getElementById("icon-moon"),

  statActive: document.getElementById("stat-active"),
  statReady: document.getElementById("stat-ready"),
  statMode: document.getElementById("stat-mode"),
  offlineBanner: document.getElementById("backend-offline-banner"),
  btnBannerCloud: document.getElementById("btn-banner-open-cloud"),

  composerForm: document.getElementById("composer-form"),
  urlInput: document.getElementById("url-input"),
  detectedChips: document.getElementById("detected-chips"),
  btnInspect: document.getElementById("btn-inspect"),
  btnInspectLabel: document.getElementById("btn-inspect-label"),
  btnPaste: document.getElementById("btn-paste"),
  btnClearInput: document.getElementById("btn-clear-input"),
  modeButtons: Array.from(document.querySelectorAll("[data-mode]")),
  btnToggleAdvanced: document.getElementById("btn-toggle-advanced"),
  composerAdvanced: document.getElementById("composer-advanced"),
  selectMp3Bitrate: document.getElementById("select-mp3-bitrate"),
  chkIncludePlaylist: document.getElementById("chk-include-playlist"),
  chkAutoSave: document.getElementById("chk-auto-save"),
  cookiesInput: document.getElementById("cookies-input"),
  cookiesPicker: document.getElementById("cookies-file-picker"),
  btnClearCookies: document.getElementById("btn-clear-cookies"),

  inspectorEmpty: document.getElementById("inspector-empty"),
  inspectorLoading: document.getElementById("inspector-loading"),
  inspectorError: document.getElementById("inspector-error"),
  inspectorErrorMsg: document.getElementById("inspector-error-msg"),
  btnErrorCloud: document.getElementById("btn-error-cloud"),
  btnErrorRetry: document.getElementById("btn-error-retry"),
  inspectorResult: document.getElementById("inspector-result"),

  queueEmpty: document.getElementById("queue-empty"),
  queueTableWrap: document.getElementById("queue-table-wrap"),
  queueTbody: document.getElementById("queue-tbody"),
  btnClearFinished: document.getElementById("btn-clear-finished"),

  historySearch: document.getElementById("history-search"),
  historyFilters: Array.from(document.querySelectorAll("[data-hfilter]")),
  btnClearHistory: document.getElementById("btn-clear-history"),
  historyEmpty: document.getElementById("history-empty"),
  historyTableWrap: document.getElementById("history-table-wrap"),
  historyTbody: document.getElementById("history-tbody"),
  btnHistoryGoDownload: document.getElementById("btn-history-go-download"),

  cloudForm: document.getElementById("cloud-form"),
  apiBaseInput: document.getElementById("api-base-input"),
  apiKeyInput: document.getElementById("api-key-input"),
  btnSaveCloud: document.getElementById("btn-save-cloud"),
  btnResetCloud: document.getElementById("btn-reset-cloud"),
  btnRetestHealth: document.getElementById("btn-retest-health"),
  cloudDiagnostics: document.getElementById("cloud-diagnostics"),

  snackbar: document.getElementById("snackbar"),
  snackbarText: document.getElementById("snackbar-text"),
  snackbarAction: document.getElementById("snackbar-action"),

  installDialog: document.getElementById("install-dialog"),
  btnCloseInstallDialog: document.getElementById("btn-close-install-dialog"),
};

/* ==========================================================================
   Transfer Queue Instance
   ========================================================================== */
const queue = new TransferQueue({
  getConnection: () => ({
    backendConnected: state.backendConnected,
    apiBase: state.activeApiBase,
    apiKey: state.settings.apiKey,
    autoSave: state.settings.autoSave,
  }),
  onChange: (items) => renderQueue(items),
  onCompleted: (entry) => {
    state.history = addHistoryItem(entry);
    renderHistory();
  },
});

/* ==========================================================================
   Snackbar with Optional Undo
   ========================================================================== */
function showSnackbar(message, { undoLabel = "", onUndo = null, duration = 6000 } = {}) {
  clearTimeout(state.snackbarTimer);
  el.snackbarText.textContent = message;
  state.undoHandler = onUndo;
  if (onUndo && undoLabel) {
    el.snackbarAction.textContent = undoLabel;
    el.snackbarAction.classList.remove("hidden");
  } else {
    el.snackbarAction.classList.add("hidden");
  }
  el.snackbar.classList.remove("hidden");
  state.snackbarTimer = setTimeout(() => {
    el.snackbar.classList.add("hidden");
    state.undoHandler = null;
  }, duration);
}

el.snackbarAction.addEventListener("click", () => {
  const fn = state.undoHandler;
  state.undoHandler = null;
  clearTimeout(state.snackbarTimer);
  el.snackbar.classList.add("hidden");
  if (fn) fn();
});

/* ==========================================================================
   Theme Toggle (Light + Dark Parity)
   ========================================================================== */
function getEffectiveTheme() {
  const saved = loadTheme();
  if (saved) return saved;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function syncThemeIcons() {
  const mode = getEffectiveTheme();
  el.iconSun.classList.toggle("hidden", mode !== "dark");
  el.iconMoon.classList.toggle("hidden", mode === "dark");
  el.btnThemeToggle.setAttribute("aria-pressed", String(mode === "dark"));
}

el.btnThemeToggle.addEventListener("click", () => {
  const next = getEffectiveTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.mode = next;
  saveTheme(next);
  syncThemeIcons();
});

/* ==========================================================================
   Tab Navigation + URL State Sync
   ========================================================================== */
function switchTab(tabName, { pushUrl = true } = {}) {
  const target = ["download", "history", "cloud"].includes(tabName) ? tabName : "download";
  state.activeTab = target;

  for (const btn of el.tabs) {
    btn.setAttribute("aria-selected", String(btn.dataset.tab === target));
  }
  for (const [key, panel] of Object.entries(el.panels)) {
    panel.classList.toggle("hidden", key !== target);
  }

  if (pushUrl) {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", target);
    if (target === "history" && state.historyQuery) {
      url.searchParams.set("q", state.historyQuery);
    } else {
      url.searchParams.delete("q");
    }
    window.history.replaceState({}, "", url.toString());
  }
}

for (const tabBtn of el.tabs) {
  tabBtn.addEventListener("click", () => switchTab(tabBtn.dataset.tab));
}
el.btnEngineStatus.addEventListener("click", () => switchTab("cloud"));
el.btnBannerCloud.addEventListener("click", () => switchTab("cloud"));
el.btnErrorCloud.addEventListener("click", () => switchTab("cloud"));
el.btnHistoryGoDownload.addEventListener("click", () => switchTab("download"));

/* ==========================================================================
   Cloud Backend Health Probe & Diagnostics Console
   ========================================================================== */
function renderDiagnostics(result, error = null) {
  if (result && result.ok) {
    const d = result.data;
    const baseLabel = result.base || `${window.location.origin} (Same-Origin)`;
    el.cloudDiagnostics.innerHTML = [
      `<span class="dim"># เชื่อมต่อ YouTube Cloud Engine สำเร็จ</span>`,
      `endpoint: <span class="tok">${esc(baseLabel)}</span>`,
      `latency:  <span class="tok">${esc(result.latencyMs)} ms</span>`,
      `formats:  <span class="tok">${esc((d.supported_formats || ["mp4", "mp3"]).join(", "))}</span>`,
      `yt-dlp:   <span class="tok">${esc(d.yt_dlp_version)}</span>`,
      `ffmpeg:   <span class="tok">${d.ffmpeg_available ? "พร้อมใช้งาน" : "ไม่พบ ffmpeg"}</span>`,
      `auth:     <span class="tok">${d.auth_required ? "ล็อกด้วย API Key" : "เปิดใช้งานทั่วไป"}</span>`,
      `jobs:     <span class="tok">${esc(d.active_jobs)} active / ${esc(d.total_jobs)} cached</span>`,
    ].join("\n");
    return;
  }

  const reason = error ? error.message : "ยังไม่ได้ระบุ Cloud Backend URL";
  el.cloudDiagnostics.innerHTML = [
    `<span class="dim"># ยังไม่ได้เชื่อมต่อ Cloud Backend</span>`,
    `status:   <span class="tok">offline</span>`,
    `detail:   <span class="dim">${esc(reason)}</span>`,
    `formats:  <span class="tok">YouTube MP4 / MP3</span>`,
    `action:   <span class="dim">Deploy บน Render หรือ Docker แล้วนำ URL มาใส่ทางซ้าย</span>`,
  ].join("\n");
}

function updateEngineBadge() {
  if (state.backendConnected) {
    el.btnEngineStatus.className = "engine-pill engine-pill--ok";
    el.engineStatusLabel.textContent = `Cloud พร้อม (${state.backendLatency ?? 0}ms)`;
    el.offlineBanner.classList.add("hidden");
  } else {
    el.btnEngineStatus.className = "engine-pill engine-pill--direct";
    el.engineStatusLabel.textContent = "ยังไม่ต่อ Cloud";
    el.offlineBanner.classList.remove("hidden");
  }
}

async function probeBackend(customBase = null, customKey = null) {
  const configuredBase = normalizeApiBase(
    customBase !== null ? customBase : state.settings.apiBase
  );
  const apiKey = customKey !== null ? customKey : state.settings.apiKey;

  el.engineStatusLabel.textContent = "กำลังเชื่อมต่อ...";
  const candidate = configuredBase || "";

  try {
    const res = await checkHealth(candidate, apiKey);
    if (res.data && res.data.status === "ok" && res.data.yt_dlp_version) {
      state.backendConnected = true;
      state.backendHealth = res.data;
      state.backendLatency = res.latencyMs;
      state.activeApiBase = candidate;
      updateEngineBadge();
      renderDiagnostics(res);
      return { ok: true, res };
    }
  } catch (err) {
    state.backendConnected = false;
    state.backendHealth = null;
    state.backendLatency = null;
    state.activeApiBase = "";
    updateEngineBadge();
    renderDiagnostics(null, configuredBase ? err : null);
    return { ok: false, err };
  }
  return { ok: false };
}

el.cloudForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const rawBase = normalizeApiBase(el.apiBaseInput.value);
  const rawKey = el.apiKeyInput.value.trim();

  if (rawBase && !/^https?:\/\//i.test(rawBase)) {
    el.apiBaseInput.setAttribute("aria-invalid", "true");
    showSnackbar("URL ของ Cloud Backend ต้องขึ้นต้นด้วย https:// หรือ http://");
    el.apiBaseInput.focus();
    return;
  }
  el.apiBaseInput.removeAttribute("aria-invalid");

  state.settings = saveSettings({ apiBase: rawBase, apiKey: rawKey });
  el.btnSaveCloud.disabled = true;
  const result = await probeBackend(rawBase, rawKey);
  el.btnSaveCloud.disabled = false;

  if (result.ok) {
    showSnackbar("เชื่อมต่อ Cloud Backend สำเร็จ พร้อมดาวน์โหลด YouTube MP4 / MP3 แล้ว");
  } else {
    showSnackbar("ไม่สามารถเชื่อมต่อ Cloud Backend ได้ กรุณาตรวจสอบ URL หรือรอเซิร์ฟเวอร์ตื่น");
  }
});

el.btnResetCloud.addEventListener("click", async () => {
  el.apiBaseInput.value = "";
  el.apiKeyInput.value = "";
  state.settings = saveSettings({ apiBase: "", apiKey: "" });
  await probeBackend("", "");
  showSnackbar("ล้างค่าการเชื่อมต่อแล้ว");
});

el.btnRetestHealth.addEventListener("click", () => probeBackend());

/* ==========================================================================
   YouTube URL Composer Detection & Controls
   ========================================================================== */
function updateDetectedPreview() {
  const urls = extractUrls(el.urlInput.value);
  if (urls.length === 0) {
    el.detectedChips.innerHTML =
      '<span class="field__helper" id="url-helper">รองรับเฉพาะลิงก์ YouTube (วิดีโอ, Shorts, YouTube Music และเพลย์ลิสต์)</span>';
    el.btnInspectLabel.textContent = "วิเคราะห์วิดีโอ";
    return;
  }

  if (urls.length === 1) {
    const info = classifyYouTubeUrl(urls[0]);
    if (!info.valid) {
      el.detectedChips.innerHTML = `<span class="field__helper field__helper--error">${esc(info.reason)}</span>`;
      el.btnInspectLabel.textContent = "วิเคราะห์วิดีโอ";
      return;
    }
    const tags = [`<span class="source-tag source-tag--accent">${esc(info.label)}</span>`];
    if (info.videoId) {
      tags.push(`<span class="source-tag mono">${esc(info.videoId)}</span>`);
    }
    tags.push(`<span class="source-tag">${state.settings.mode === "mp3" ? "MP3" : "MP4"}</span>`);
    el.detectedChips.innerHTML = tags.join("");
    el.btnInspectLabel.textContent = "วิเคราะห์วิดีโอ";
    return;
  }

  // Batch multi-URL detection
  const validCount = urls.filter((u) => classifyYouTubeUrl(u).valid).length;
  const invalidCount = urls.length - validCount;
  const tags = [
    `<span class="source-tag source-tag--accent">คิว YouTube ${validCount} ลิงก์ (${state.settings.mode.toUpperCase()})</span>`,
  ];
  if (invalidCount > 0) {
    tags.push(`<span class="field__helper field__helper--error">ข้ามลิงก์ที่ไม่ใช่ YouTube ${invalidCount} รายการ</span>`);
  }
  el.detectedChips.innerHTML = tags.join("");
  el.btnInspectLabel.textContent = `ส่งเข้าคิว (${validCount})`;
}

el.urlInput.addEventListener("input", updateDetectedPreview);

el.urlInput.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
    e.preventDefault();
    el.composerForm.requestSubmit();
  }
});

el.btnPaste.addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (!text) {
      showSnackbar("คลิปบอร์ดว่างอยู่");
      return;
    }
    el.urlInput.value = text.trim();
    el.urlInput.focus();
    updateDetectedPreview();
  } catch {
    showSnackbar("เบราว์เซอร์ไม่อนุญาตให้อ่านคลิปบอร์ดอัตโนมัติ กรุณากดวางในช่องข้อความ");
    el.urlInput.focus();
  }
});

el.btnClearInput.addEventListener("click", () => {
  el.urlInput.value = "";
  el.urlInput.removeAttribute("aria-invalid");
  updateDetectedPreview();
  showInspectorState("empty");
  el.urlInput.focus();
});

for (const btn of el.modeButtons) {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.mode === "mp3" ? "mp3" : "mp4";
    state.settings = saveSettings({ mode });
    for (const b of el.modeButtons) {
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
    }
    el.statMode.textContent = mode.toUpperCase();
    updateDetectedPreview();
  });
}

el.btnToggleAdvanced.addEventListener("click", () => {
  const expanded = el.btnToggleAdvanced.getAttribute("aria-expanded") === "true";
  el.btnToggleAdvanced.setAttribute("aria-expanded", String(!expanded));
  el.composerAdvanced.classList.toggle("hidden", expanded);
});

el.selectMp3Bitrate.addEventListener("change", () => {
  state.settings = saveSettings({ mp3Bitrate: el.selectMp3Bitrate.value });
});
el.chkIncludePlaylist.addEventListener("change", () => {
  state.settings = saveSettings({ includePlaylist: el.chkIncludePlaylist.checked });
});
el.chkAutoSave.addEventListener("change", () => {
  state.settings = saveSettings({ autoSave: el.chkAutoSave.checked });
});

el.cookiesInput.addEventListener("input", () => {
  state.cookies = el.cookiesInput.value;
  saveSessionCookies(state.cookies);
});

el.cookiesPicker.addEventListener("change", async () => {
  const file = el.cookiesPicker.files && el.cookiesPicker.files[0];
  if (!file) return;
  const text = await file.text();
  el.cookiesInput.value = text;
  state.cookies = text;
  saveSessionCookies(text);
  showSnackbar(`โหลดไฟล์ ${file.name} สำหรับเซสชันนี้แล้ว`);
  el.cookiesPicker.value = "";
});

el.btnClearCookies.addEventListener("click", () => {
  el.cookiesInput.value = "";
  state.cookies = "";
  saveSessionCookies("");
  showSnackbar("ล้างข้อมูลคุกกี้เรียบร้อย");
});

/* ==========================================================================
   YouTube Inspector & Batch Queue
   ========================================================================== */
function showInspectorState(which) {
  el.inspectorEmpty.classList.toggle("hidden", which !== "empty");
  el.inspectorLoading.classList.toggle("hidden", which !== "loading");
  el.inspectorError.classList.toggle("hidden", which !== "error");
  el.inspectorResult.classList.toggle("hidden", which !== "result");
}

async function inspectSingleUrl(url) {
  const check = classifyYouTubeUrl(url);
  if (!check.valid) {
    el.inspectorErrorMsg.textContent = check.reason;
    el.btnErrorCloud.classList.add("hidden");
    showInspectorState("error");
    return;
  }

  state.lastInspectUrl = url;
  if (!state.backendConnected) {
    el.inspectorErrorMsg.textContent =
      "ยังไม่ได้เชื่อมต่อ Cloud Backend กรุณาตั้งค่า URL เซิร์ฟเวอร์ในแท็บ Cloud ก่อนวิเคราะห์วิดีโอ YouTube";
    el.btnErrorCloud.classList.remove("hidden");
    showInspectorState("error");
    return;
  }

  showInspectorState("loading");
  el.btnInspect.disabled = true;

  try {
    const data = await inspectYouTubeApi(state.activeApiBase, state.settings.apiKey, {
      url,
      cookies: state.cookies || null,
      includePlaylist: state.settings.includePlaylist || check.kind === "playlist",
    });
    state.lastInspect = data;
    state.resultFormatFilter = "all";
    renderInspectResult(data);
    showInspectorState("result");
  } catch (err) {
    el.inspectorErrorMsg.textContent = err.message || "ไม่สามารถวิเคราะห์วิดีโอ YouTube นี้ได้";
    el.btnErrorCloud.classList.add("hidden");
    showInspectorState("error");
  } finally {
    el.btnInspect.disabled = false;
  }
}

async function enqueueBatchUrls(urls) {
  const validUrls = urls.filter((u) => classifyYouTubeUrl(u).valid);
  if (validUrls.length === 0) {
    el.inspectorErrorMsg.textContent = "ไม่พบลิงก์ YouTube ที่ถูกต้องในรายการที่วาง";
    el.btnErrorCloud.classList.add("hidden");
    showInspectorState("error");
    return;
  }

  const mode = state.settings.mode === "mp3" ? "mp3" : "mp4";
  const bitrate = state.settings.mp3Bitrate || "320";
  const formatId = mode === "mp3" ? `audio:mp3:${bitrate}` : "best_mp4";
  const formatLabel = mode === "mp3" ? `MP3 (${bitrate} kbps)` : "MP4 คุณภาพสูงสุด";

  for (const url of validUrls) {
    const info = classifyYouTubeUrl(url);
    await queue.startJob({
      url,
      title: info.videoId ? `YouTube (${info.videoId})` : url,
      mode,
      formatId,
      formatLabel,
      mp3Bitrate: bitrate,
      cookies: state.cookies || null,
    });
  }

  showSnackbar(`ส่ง ${validUrls.length} ลิงก์ YouTube (${mode.toUpperCase()}) เข้าคิวแล้ว`);
}

el.composerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const urls = extractUrls(el.urlInput.value);
  if (urls.length === 0) {
    el.urlInput.setAttribute("aria-invalid", "true");
    el.inspectorErrorMsg.textContent =
      "ไม่พบลิงก์ YouTube กรุณาวางลิงก์ที่ขึ้นต้นด้วย https://www.youtube.com/ หรือ https://youtu.be/";
    el.btnErrorCloud.classList.add("hidden");
    showInspectorState("error");
    el.urlInput.focus();
    return;
  }
  el.urlInput.removeAttribute("aria-invalid");

  if (urls.length === 1) {
    await inspectSingleUrl(urls[0]);
  } else {
    await enqueueBatchUrls(urls);
  }
});

el.btnErrorRetry.addEventListener("click", () => {
  if (state.lastInspectUrl) inspectSingleUrl(state.lastInspectUrl);
});

/* ==========================================================================
   Render Inspected YouTube Result (MP4 + MP3 Quick Actions & Filtered Table)
   ========================================================================== */
function renderInspectResult(data) {
  const hasThumb = Boolean(data.thumbnail);
  const subOptions = (data.subtitles || [])
    .map((lang) => `<option value="${esc(lang)}">${esc(lang)}</option>`)
    .join("");

  const notesHtml = (data.notes || [])
    .map((n) => `<p class="field__helper">${esc(n)}</p>`)
    .join("");

  const metaPairs = [
    `<div class="meta-dl__pair"><dt>แหล่งที่มา</dt><dd>${esc(data.platform_label)}</dd></div>`,
  ];
  if (data.uploader) {
    metaPairs.push(`<div class="meta-dl__pair"><dt>ช่อง</dt><dd>${esc(data.uploader)}</dd></div>`);
  }
  if (data.duration) {
    metaPairs.push(
      `<div class="meta-dl__pair"><dt>ความยาว</dt><dd class="mono">${esc(formatDuration(data.duration))}</dd></div>`
    );
  }

  const allFormats = data.formats || [];
  const filteredFormats = allFormats
    .map((fmt, origIndex) => ({ fmt, origIndex }))
    .filter(({ fmt }) => {
      if (state.resultFormatFilter === "mp4") return fmt.ext === "mp4";
      if (state.resultFormatFilter === "mp3") return fmt.ext === "mp3";
      return true;
    });

  const formatsRows = filteredFormats
    .map(({ fmt, origIndex }) => {
      const codecStr = [fmt.vcodec, fmt.acodec].filter(Boolean).join(" / ") || fmt.ext.toUpperCase();
      return `
        <tr class="${fmt.recommended ? "is-recommended" : ""}">
          <td data-primary="true">
            <div class="cell-title">
              <span class="cell-title__main">${esc(fmt.label)}</span>
              <span class="cell-title__sub mono">${esc(fmt.ext.toUpperCase())}</span>
            </div>
          </td>
          <td data-label="ความละเอียด / บิตเรต"><span class="mono">${esc(fmt.resolution || "-")}</span></td>
          <td data-label="โคเดก"><span class="mono">${esc(codecStr)}</span></td>
          <td data-label="ขนาดโดยประมาณ"><span class="mono">${esc(formatBytes(fmt.filesize))}</span></td>
          <td class="col-actions">
            <button
              type="button"
              class="key key--compact ${fmt.recommended ? "key--primary" : ""}"
              data-dl-format="${origIndex}"
            >
              ดาวน์โหลด ${esc(fmt.ext.toUpperCase())}
            </button>
          </td>
        </tr>
      `;
    })
    .join("");

  const entriesSection =
    data.is_playlist && data.entries && data.entries.length > 0
      ? `
      <div class="section-block">
        <div class="section-bar">
          <h3>วิดีโอในเพลย์ลิสต์ (${data.entries.length} รายการ)</h3>
          <div class="section-bar__actions">
            <button type="button" id="btn-select-all-entries" class="key key--compact">เลือกทั้งหมด</button>
            <button type="button" id="btn-queue-selected-mp4" class="key key--compact key--primary">
              โหลดที่เลือก (MP4)
            </button>
            <button type="button" id="btn-queue-selected-mp3" class="key key--compact">
              โหลดที่เลือก (MP3)
            </button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="ledger-table ledger-table--stack">
            <thead>
              <tr>
                <th scope="col">เลือก</th>
                <th scope="col">ชื่อวิดีโอ</th>
                <th scope="col">ความยาว</th>
                <th scope="col" class="col-actions">ดาวน์โหลด</th>
              </tr>
            </thead>
            <tbody>
              ${data.entries
                .map(
                  (entry, i) => `
                <tr>
                  <td data-label="เลือก">
                    <input type="checkbox" class="entry-chk" data-entry-idx="${i}" checked aria-label="เลือก ${esc(entry.title)}" />
                  </td>
                  <td data-primary="true">
                    <div class="cell-title">
                      <span class="cell-title__main">${esc(entry.title)}</span>
                      <span class="cell-title__sub mono">${esc(entry.url)}</span>
                    </div>
                  </td>
                  <td data-label="ความยาว"><span class="mono">${esc(formatDuration(entry.duration))}</span></td>
                  <td class="col-actions">
                    <div class="cell-actions">
                      <button type="button" class="key key--compact" data-dl-entry-mp4="${i}">MP4</button>
                      <button type="button" class="key key--compact" data-dl-entry-mp3="${i}">MP3</button>
                    </div>
                  </td>
                </tr>
              `
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `
      : "";

  el.inspectorResult.innerHTML = `
    <div class="result-summary ${hasThumb ? "" : "result-summary--no-thumb"}">
      ${
        hasThumb
          ? `<img src="${esc(data.thumbnail)}" alt="" width="210" height="118" class="result-thumb" loading="lazy" referrerpolicy="no-referrer" />`
          : ""
      }
      <div class="result-meta">
        <h2 class="result-meta__title">${esc(data.title)}</h2>
        <dl class="meta-dl">${metaPairs.join("")}</dl>
        ${notesHtml}
        <div class="result-quickbar">
          ${
            data.subtitles && data.subtitles.length > 0
              ? `
              <label for="result-sub-lang" class="sr-only">เลือกซับไตเติลที่ต้องการฝังใน MP4</label>
              <select id="result-sub-lang" class="select select--inline">
                <option value="">ไม่ฝังซับไตเติล</option>
                ${subOptions}
              </select>
            `
              : ""
          }
          <button type="button" id="btn-quick-mp4" class="key key--compact key--primary">
            ดาวน์โหลด MP4 สูงสุด
          </button>
          <button type="button" id="btn-quick-mp3" class="key key--compact">
            แยกเสียง MP3 (${esc(state.settings.mp3Bitrate || "320")}k)
          </button>
        </div>
      </div>
    </div>

    ${
      allFormats.length > 0
        ? `
      <div class="section-bar">
        <div class="key-tray" role="group" aria-label="กรองตารางรูปแบบไฟล์">
          <button type="button" class="tray-btn" data-rf="all" aria-pressed="${state.resultFormatFilter === "all"}">ทั้งหมด (${allFormats.length})</button>
          <button type="button" class="tray-btn" data-rf="mp4" aria-pressed="${state.resultFormatFilter === "mp4"}">วิดีโอ MP4</button>
          <button type="button" class="tray-btn" data-rf="mp3" aria-pressed="${state.resultFormatFilter === "mp3"}">เสียง MP3</button>
        </div>
      </div>
      <div class="table-wrap">
        <table class="ledger-table ledger-table--stack">
          <thead>
            <tr>
              <th scope="col">ตัวเลือกคุณภาพ</th>
              <th scope="col">ความละเอียด / บิตเรต</th>
              <th scope="col">โคเดก</th>
              <th scope="col">ขนาด</th>
              <th scope="col" class="col-actions">ดาวน์โหลด</th>
            </tr>
          </thead>
          <tbody>${formatsRows}</tbody>
        </table>
      </div>
    `
        : ""
    }

    ${entriesSection}
  `;

  wireInspectResultActions(data);
}

function wireInspectResultActions(data) {
  const getSubtitle = () => {
    const sel = document.getElementById("result-sub-lang");
    return sel ? sel.value || null : null;
  };

  const triggerFormatDownload = async (fmtIndex) => {
    const fmt = (data.formats || [])[fmtIndex];
    if (!fmt) return;

    const isMp3 = fmt.ext === "mp3";
    const bitrate = fmt.id.startsWith("audio:mp3:")
      ? fmt.id.split(":").pop()
      : state.settings.mp3Bitrate || "320";

    await queue.startJob({
      url: data.url,
      title: data.title,
      mode: isMp3 ? "mp3" : "mp4",
      formatId: fmt.id,
      formatLabel: fmt.label,
      mp3Bitrate: bitrate,
      subtitleLang: isMp3 ? null : getSubtitle(),
      cookies: state.cookies || null,
    });
    showSnackbar(`ส่ง "${data.title.slice(0, 42)}" (${fmt.ext.toUpperCase()}) เข้าคิวแล้ว`);
  };

  const quickMp4 = document.getElementById("btn-quick-mp4");
  if (quickMp4) {
    quickMp4.addEventListener("click", () => {
      const idx = Math.max(0, (data.formats || []).findIndex((f) => f.ext === "mp4"));
      triggerFormatDownload(idx);
    });
  }

  const quickMp3 = document.getElementById("btn-quick-mp3");
  if (quickMp3) {
    quickMp3.addEventListener("click", async () => {
      const bitrate = state.settings.mp3Bitrate || "320";
      await queue.startJob({
        url: data.url,
        title: data.title,
        mode: "mp3",
        formatId: `audio:mp3:${bitrate}`,
        formatLabel: `เสียง MP3 (${bitrate} kbps)`,
        mp3Bitrate: bitrate,
        cookies: state.cookies || null,
      });
      showSnackbar(`ส่ง "${data.title.slice(0, 42)}" (MP3 ${bitrate}k) เข้าคิวแล้ว`);
    });
  }

  for (const fbtn of el.inspectorResult.querySelectorAll("[data-rf]")) {
    fbtn.addEventListener("click", () => {
      state.resultFormatFilter = fbtn.dataset.rf;
      renderInspectResult(data);
    });
  }

  for (const btn of el.inspectorResult.querySelectorAll("[data-dl-format]")) {
    btn.addEventListener("click", () => triggerFormatDownload(Number(btn.dataset.dlFormat)));
  }

  const triggerEntry = async (entryIndex, mode) => {
    const entry = (data.entries || [])[entryIndex];
    if (!entry) return;
    const bitrate = state.settings.mp3Bitrate || "320";
    await queue.startJob({
      url: entry.url,
      title: entry.title,
      mode,
      formatId: mode === "mp3" ? `audio:mp3:${bitrate}` : "best_mp4",
      formatLabel: mode === "mp3" ? `MP3 (${bitrate} kbps)` : "MP4 คุณภาพสูงสุด",
      mp3Bitrate: bitrate,
      cookies: state.cookies || null,
    });
  };

  for (const btn of el.inspectorResult.querySelectorAll("[data-dl-entry-mp4]")) {
    btn.addEventListener("click", () => triggerEntry(Number(btn.dataset.dlEntryMp4), "mp4"));
  }
  for (const btn of el.inspectorResult.querySelectorAll("[data-dl-entry-mp3]")) {
    btn.addEventListener("click", () => triggerEntry(Number(btn.dataset.dlEntryMp3), "mp3"));
  }

  const btnSelectAll = document.getElementById("btn-select-all-entries");
  if (btnSelectAll) {
    btnSelectAll.addEventListener("click", () => {
      const boxes = Array.from(el.inspectorResult.querySelectorAll(".entry-chk"));
      const allChecked = boxes.every((b) => b.checked);
      boxes.forEach((b) => {
        b.checked = !allChecked;
      });
      btnSelectAll.textContent = allChecked ? "เลือกทั้งหมด" : "ยกเลิกเลือกทั้งหมด";
    });
  }

  const queueSelected = async (mode) => {
    const checked = Array.from(el.inspectorResult.querySelectorAll(".entry-chk:checked"));
    if (checked.length === 0) {
      showSnackbar("กรุณาเลือกอย่างน้อย 1 วิดีโอ");
      return;
    }
    for (const box of checked) {
      await triggerEntry(Number(box.dataset.entryIdx), mode);
    }
    showSnackbar(`ส่ง ${checked.length} วิดีโอ (${mode.toUpperCase()}) เข้าคิวแล้ว`);
  };

  const btnSelMp4 = document.getElementById("btn-queue-selected-mp4");
  if (btnSelMp4) btnSelMp4.addEventListener("click", () => queueSelected("mp4"));
  const btnSelMp3 = document.getElementById("btn-queue-selected-mp3");
  if (btnSelMp3) btnSelMp3.addEventListener("click", () => queueSelected("mp3"));
}

/* ==========================================================================
   Render Live Transfer Queue Table
   ========================================================================== */
const STATUS_META = {
  queued: { text: "รอคิว", cls: "status-text--warn" },
  inspecting: { text: "กำลังตรวจสอบ", cls: "status-text--active" },
  downloading: { text: "กำลังโหลด", cls: "status-text--active" },
  merging: { text: "กำลังรวม/แปลงไฟล์ (ffmpeg)", cls: "status-text--active" },
  ready: { text: "พร้อมบันทึก", cls: "status-text--ok" },
  error: { text: "ล้มเหลว", cls: "status-text--err" },
  canceled: { text: "ยกเลิกแล้ว", cls: "status-text--warn" },
};

function renderQueue(items) {
  const active = items.filter((i) =>
    ["queued", "inspecting", "downloading", "merging"].includes(i.status)
  ).length;
  const ready = items.filter((i) => i.status === "ready").length;
  const hasFinished = items.some((i) => ["ready", "error", "canceled"].includes(i.status));

  el.statActive.textContent = String(active);
  el.statReady.textContent = String(ready);
  el.badgeQueue.textContent = String(items.length);
  el.badgeQueue.classList.toggle("hidden", items.length === 0);
  el.btnClearFinished.classList.toggle("hidden", !hasFinished);

  el.queueEmpty.classList.toggle("hidden", items.length > 0);
  el.queueTableWrap.classList.toggle("hidden", items.length === 0);

  if (items.length === 0) {
    el.queueTbody.innerHTML = "";
    return;
  }

  el.queueTbody.innerHTML = items
    .map((item) => {
      const st = STATUS_META[item.status] || { text: item.status, cls: "" };
      const pct = Math.min(100, Math.max(0, Number(item.progress || 0)));
      const scale = (pct / 100).toFixed(4);
      const fillCls =
        item.status === "ready"
          ? "progress-fill progress-fill--ok"
          : item.status === "error"
            ? "progress-fill progress-fill--err"
            : "progress-fill";

      const sizeText = item.filesize
        ? formatBytes(item.filesize)
        : item.totalBytes
          ? `${formatBytes(item.downloadedBytes)} / ${formatBytes(item.totalBytes)}`
          : item.downloadedBytes > 0
            ? formatBytes(item.downloadedBytes)
            : "-";

      const etaText = item.eta !== null && item.status === "downloading" ? ` (${formatEta(item.eta)})` : "";

      return `
        <tr>
          <td data-primary="true">
            <div class="cell-title">
              <span class="cell-title__main">${esc(item.title)}</span>
              <span class="cell-title__sub">${esc(item.ext.toUpperCase())} (${esc(item.formatLabel)})</span>
              ${item.error ? `<span class="field__helper field__helper--error">${esc(item.error)}</span>` : ""}
            </div>
          </td>
          <td data-label="สถานะ">
            <div class="progress-cell">
              <div class="progress-header">
                <span class="status-text ${st.cls}">${esc(st.text)}</span>
                <span class="mono">${pct.toFixed(0)}%</span>
              </div>
              <div class="progress-track" role="progressbar" aria-valuenow="${pct.toFixed(0)}" aria-valuemin="0" aria-valuemax="100">
                <div class="${fillCls}" style="transform: scaleX(${scale})"></div>
              </div>
            </div>
          </td>
          <td data-label="ความเร็ว"><span class="mono">${esc(formatSpeed(item.speed))}</span></td>
          <td data-label="ขนาด / เวลา"><span class="mono">${esc(sizeText)}${esc(etaText)}</span></td>
          <td class="col-actions">
            <div class="cell-actions">
              ${
                item.status === "ready" && item.downloadUrl
                  ? `<button type="button" class="key key--compact key--primary" data-q-save="${esc(item.id)}">บันทึกไฟล์</button>`
                  : ""
              }
              ${
                item.status === "error"
                  ? `<button type="button" class="key key--compact" data-q-retry="${esc(item.id)}">ลองใหม่</button>`
                  : ""
              }
              <button type="button" class="key key--compact" data-q-remove="${esc(item.id)}">
                ${["queued", "downloading", "merging"].includes(item.status) ? "ยกเลิก" : "ลบ"}
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

el.queueTbody.addEventListener("click", (e) => {
  const saveBtn = e.target.closest("[data-q-save]");
  if (saveBtn) {
    const item = queue.items.find((i) => i.id === saveBtn.dataset.qSave);
    if (item && item.downloadUrl) {
      triggerBrowserDownload(item.downloadUrl, item.filename || "");
    }
    return;
  }
  const retryBtn = e.target.closest("[data-q-retry]");
  if (retryBtn) {
    queue.retry(retryBtn.dataset.qRetry);
    return;
  }
  const removeBtn = e.target.closest("[data-q-remove]");
  if (removeBtn) {
    queue.cancelOrRemove(removeBtn.dataset.qRemove);
  }
});

el.btnClearFinished.addEventListener("click", () => {
  const removed = queue.clearFinished();
  if (removed.length > 0) {
    showSnackbar(`ล้าง ${removed.length} รายการออกจากคิวแล้ว`);
  }
});

/* ==========================================================================
   Render Download History (MP4 / MP3) with Undo Clear
   ========================================================================== */
function renderHistory() {
  const all = state.history;
  el.badgeHistory.textContent = String(all.length);
  el.btnClearHistory.classList.toggle("hidden", all.length === 0);

  const q = state.historyQuery.trim().toLowerCase();
  const filter = state.historyFilter;

  const filtered = all.filter((item) => {
    if (filter === "mp4" && item.ext !== "mp4") return false;
    if (filter === "mp3" && item.ext !== "mp3") return false;
    if (!q) return true;
    return (
      (item.title || "").toLowerCase().includes(q) ||
      (item.url || "").toLowerCase().includes(q) ||
      (item.formatLabel || "").toLowerCase().includes(q)
    );
  });

  el.historyEmpty.classList.toggle("hidden", filtered.length > 0);
  el.historyTableWrap.classList.toggle("hidden", filtered.length === 0);

  if (filtered.length === 0) {
    el.historyTbody.innerHTML = "";
    return;
  }

  el.historyTbody.innerHTML = filtered
    .map(
      (item) => `
      <tr>
        <td data-primary="true">
          <div class="cell-title">
            <span class="cell-title__main">${esc(item.title)}</span>
            <span class="cell-title__sub mono">${esc(item.url)}</span>
          </div>
        </td>
        <td data-label="ชนิดไฟล์"><span class="source-tag mono">${esc((item.ext || "mp4").toUpperCase())}</span></td>
        <td data-label="คุณภาพ / ขนาด">
          <span class="mono">${esc(item.formatLabel || "-")}${item.filesize ? ` (${formatBytes(item.filesize)})` : ""}</span>
        </td>
        <td data-label="เวลา"><span class="tabular">${esc(formatTimeAgo(item.createdAt))}</span></td>
        <td class="col-actions">
          <div class="cell-actions">
            <button type="button" class="key key--compact" data-h-reopen="${esc(item.id)}">โหลดซ้ำ</button>
            <button type="button" class="key key--compact" data-h-copy="${esc(item.id)}">คัดลอก</button>
            <button type="button" class="key key--compact" data-h-del="${esc(item.id)}">ลบ</button>
          </div>
        </td>
      </tr>
    `
    )
    .join("");
}

el.historySearch.addEventListener("input", () => {
  state.historyQuery = el.historySearch.value;
  renderHistory();
});

for (const fbtn of el.historyFilters) {
  fbtn.addEventListener("click", () => {
    state.historyFilter = fbtn.dataset.hfilter;
    for (const b of el.historyFilters) {
      b.setAttribute("aria-pressed", String(b.dataset.hfilter === state.historyFilter));
    }
    renderHistory();
  });
}

el.historyTbody.addEventListener("click", (e) => {
  const reopen = e.target.closest("[data-h-reopen]");
  if (reopen) {
    const item = state.history.find((h) => h.id === reopen.dataset.hReopen);
    if (item) {
      el.urlInput.value = item.url;
      updateDetectedPreview();
      switchTab("download");
      inspectSingleUrl(item.url);
    }
    return;
  }
  const copyBtn = e.target.closest("[data-h-copy]");
  if (copyBtn) {
    const item = state.history.find((h) => h.id === copyBtn.dataset.hCopy);
    if (item) copyText(item.url, "คัดลอกลิงก์ YouTube แล้ว");
    return;
  }
  const delBtn = e.target.closest("[data-h-del]");
  if (delBtn) {
    const backup = [...state.history];
    state.history = state.history.filter((h) => h.id !== delBtn.dataset.hDel);
    saveHistory(state.history);
    renderHistory();
    showSnackbar("ลบรายการออกจากประวัติแล้ว", {
      undoLabel: "เลิกทำ",
      onUndo: () => {
        state.history = backup;
        saveHistory(backup);
        renderHistory();
      },
    });
  }
});

el.btnClearHistory.addEventListener("click", () => {
  const backup = [...state.history];
  state.history = [];
  saveHistory([]);
  renderHistory();
  showSnackbar("ล้างประวัติทั้งหมดแล้ว", {
    undoLabel: "เลิกทำ",
    duration: 8000,
    onUndo: () => {
      state.history = backup;
      saveHistory(backup);
      renderHistory();
    },
  });
});

/* ==========================================================================
   Clipboard Copy Helpers
   ========================================================================== */
async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showSnackbar(successMsg);
  } catch {
    showSnackbar("ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกข้อความด้วยตนเอง");
  }
}

for (const copyBtn of document.querySelectorAll("[data-copy-target]")) {
  copyBtn.addEventListener("click", () => {
    const targetEl = document.getElementById(copyBtn.dataset.copyTarget);
    if (targetEl) copyText(targetEl.textContent.trim(), "คัดลอกคำสั่งแล้ว");
  });
}

/* ==========================================================================
   PWA Install & Service Worker Registration
   ========================================================================== */
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  state.deferredInstallPrompt = event;
});

window.addEventListener("appinstalled", () => {
  state.deferredInstallPrompt = null;
  el.btnInstallPwa.classList.add("hidden");
  showSnackbar("ติดตั้ง KengDown บนหน้าจอเรียบร้อยแล้ว");
});

el.btnInstallPwa.addEventListener("click", async () => {
  if (state.deferredInstallPrompt) {
    state.deferredInstallPrompt.prompt();
    const { outcome } = await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    if (outcome === "accepted") {
      showSnackbar("กำลังติดตั้งเว็บแอป KengDown...");
    }
    return;
  }
  el.installDialog.showModal();
});

el.btnCloseInstallDialog.addEventListener("click", () => el.installDialog.close());
el.installDialog.addEventListener("click", (e) => {
  if (e.target === el.installDialog) el.installDialog.close();
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

/* ==========================================================================
   Bootstrapping
   ========================================================================== */
async function init() {
  syncThemeIcons();

  const savedMode = state.settings.mode === "mp3" ? "mp3" : "mp4";
  el.apiBaseInput.value = state.settings.apiBase || "";
  el.apiKeyInput.value = state.settings.apiKey || "";
  el.selectMp3Bitrate.value = state.settings.mp3Bitrate || "320";
  el.chkIncludePlaylist.checked = Boolean(state.settings.includePlaylist);
  el.chkAutoSave.checked = state.settings.autoSave !== false;
  el.cookiesInput.value = state.cookies || "";
  el.statMode.textContent = savedMode.toUpperCase();

  for (const b of el.modeButtons) {
    b.setAttribute("aria-pressed", String(b.dataset.mode === savedMode));
  }

  const params = new URLSearchParams(window.location.search);

  const apiParam = params.get("api");
  if (apiParam && /^https?:\/\//i.test(apiParam)) {
    const cleanApi = normalizeApiBase(apiParam);
    state.settings = saveSettings({ apiBase: cleanApi });
    el.apiBaseInput.value = cleanApi;
  }

  const tabParam = params.get("tab");
  if (tabParam) switchTab(tabParam, { pushUrl: false });

  const qParam = params.get("q");
  if (qParam) {
    state.historyQuery = qParam;
    el.historySearch.value = qParam;
  }

  renderHistory();
  renderQueue(queue.items);

  await probeBackend();

  // Web Share Target API (Android/mobile Share from YouTube app -> KengDown)
  const sharedRaw = [
    params.get("url"),
    params.get("share_url"),
    params.get("share_text"),
    params.get("share_title"),
  ]
    .filter(Boolean)
    .join(" ");

  const sharedUrls = extractUrls(sharedRaw);
  if (sharedUrls.length > 0) {
    el.urlInput.value = sharedUrls.join("\n");
    updateDetectedPreview();
    switchTab("download", { pushUrl: false });
    if (sharedUrls.length === 1) {
      await inspectSingleUrl(sharedUrls[0]);
    }
  }
}

init();
