/* KengDown Main Application Controller */

import { checkHealth, inspectUrlApi, normalizeApiBase } from "./api.js";
import {
  classifyUrl,
  extractUrls,
  formatBytes,
  formatDuration,
  formatEta,
  formatSpeed,
  formatTimeAgo,
} from "./detector.js";
import { inspectDirectClientSide } from "./direct-resolver.js";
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

/* ==========================================================================
   Safe HTML Escape Utility (zero XSS from untrusted remote titles/filenames)
   ========================================================================== */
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
  directBanner: document.getElementById("direct-mode-banner"),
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
  selectAudioFormat: document.getElementById("select-audio-format"),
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
      `<span class="dim"># เชื่อมต่อ Cloud Backend สำเร็จ</span>`,
      `endpoint: <span class="tok">${esc(baseLabel)}</span>`,
      `latency:  <span class="tok">${esc(result.latencyMs)} ms</span>`,
      `yt-dlp:   <span class="tok">${esc(d.yt_dlp_version)}</span>`,
      `ffmpeg:   <span class="tok">${d.ffmpeg_available ? "พร้อมใช้งาน" : "ไม่พบ ffmpeg"}</span>`,
      `auth:     <span class="tok">${d.auth_required ? "ล็อกด้วย API Key" : "เปิดใช้งานทั่วไป"}</span>`,
      `jobs:     <span class="tok">${esc(d.active_jobs)} active / ${esc(d.total_jobs)} cached</span>`,
      `engines:  <span class="dim">${esc((d.supported_engines || []).join(", "))}</span>`,
    ].join("\n");
    return;
  }

  const reason = error ? error.message : "ยังไม่ได้ระบุ Cloud Backend URL";
  el.cloudDiagnostics.innerHTML = [
    `<span class="dim"># โหมดลิงก์ตรง (Client Direct Mode)</span>`,
    `status:   <span class="tok">standalone-pwa</span>`,
    `detail:   <span class="dim">${esc(reason)}</span>`,
    `direct:   <span class="tok">Google Drive, Docs, Dropbox, Pixeldrain, GitHub, ไฟล์ตรง</span>`,
    `cloud:    <span class="dim">ต้องเชื่อมต่อ Cloud Backend สำหรับ YouTube, X, Telegram, MediaFire, Gofile</span>`,
  ].join("\n");
}

function updateEngineBadge() {
  if (state.backendConnected) {
    el.btnEngineStatus.className = "engine-pill engine-pill--ok";
    el.engineStatusLabel.textContent = `Cloud พร้อม (${state.backendLatency ?? 0}ms)`;
    el.statMode.textContent = "Cloud";
    el.directBanner.classList.add("hidden");
  } else {
    el.btnEngineStatus.className = "engine-pill engine-pill--direct";
    el.engineStatusLabel.textContent = "โหมดลิงก์ตรง";
    el.statMode.textContent = "Direct";
    el.directBanner.classList.remove("hidden");
  }
}

async function probeBackend(customBase = null, customKey = null) {
  const configuredBase = normalizeApiBase(
    customBase !== null ? customBase : state.settings.apiBase
  );
  const apiKey = customKey !== null ? customKey : state.settings.apiKey;

  el.engineStatusLabel.textContent = "กำลังเชื่อมต่อ...";

  // If user configured an explicit Cloud URL, test that; otherwise probe same-origin /api/health
  const candidates = configuredBase ? [configuredBase] : [""];

  for (const candidate of candidates) {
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
    showSnackbar("เชื่อมต่อ Cloud Backend สำเร็จ พร้อมดาวน์โหลดทุกลิงก์แล้ว");
  } else {
    showSnackbar("ไม่สามารถเชื่อมต่อ Cloud Backend ได้ ตรวจสอบ URL หรือสถานะเซิร์ฟเวอร์");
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
   URL Composer Detection & Controls
   ========================================================================== */
function updateDetectedPreview() {
  const urls = extractUrls(el.urlInput.value);
  if (urls.length === 0) {
    el.detectedChips.innerHTML =
      '<span class="field__helper" id="url-helper">ระบบจะจำแนกแหล่งที่มาและเอนจินที่เหมาะสมให้อัตโนมัติเมื่อวางลิงก์</span>';
    el.btnInspectLabel.textContent = "วิเคราะห์ลิงก์";
    return;
  }

  if (urls.length === 1) {
    const info = classifyUrl(urls[0]);
    const engineHint =
      info.directCapable && !state.backendConnected
        ? "พร้อมโหลดตรง"
        : state.backendConnected
          ? "Cloud Engine"
          : "ต้องเชื่อมต่อ Cloud";
    el.detectedChips.innerHTML = [
      `<span class="source-tag source-tag--accent">${esc(info.label)}</span>`,
      `<span class="source-tag">${esc(engineHint)}</span>`,
    ].join("");
    el.btnInspectLabel.textContent = "วิเคราะห์ลิงก์";
    return;
  }

  // Batch multi-URL detection
  const counts = new Map();
  for (const u of urls) {
    const info = classifyUrl(u);
    counts.set(info.label, (counts.get(info.label) || 0) + 1);
  }
  const tags = [
    `<span class="source-tag source-tag--accent">โหมดคิวรวม ${urls.length} ลิงก์</span>`,
  ];
  for (const [label, n] of Array.from(counts.entries()).slice(0, 4)) {
    tags.push(`<span class="source-tag">${esc(label)} (${n})</span>`);
  }
  el.detectedChips.innerHTML = tags.join("");
  el.btnInspectLabel.textContent = `ส่งเข้าคิวทั้งหมด (${urls.length})`;
}

el.urlInput.addEventListener("input", updateDetectedPreview);

// Submit on Ctrl/Cmd+Enter inside textarea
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
    const mode = btn.dataset.mode;
    state.settings = saveSettings({ mode });
    for (const b of el.modeButtons) {
      b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
    }
  });
}

el.btnToggleAdvanced.addEventListener("click", () => {
  const expanded = el.btnToggleAdvanced.getAttribute("aria-expanded") === "true";
  el.btnToggleAdvanced.setAttribute("aria-expanded", String(!expanded));
  el.composerAdvanced.classList.toggle("hidden", expanded);
});

el.selectAudioFormat.addEventListener("change", () => {
  state.settings = saveSettings({ audioFormat: el.selectAudioFormat.value });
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
   Inspector Execution (Single Inspect & Multi-URL Batch Queue)
   ========================================================================== */
function showInspectorState(which) {
  el.inspectorEmpty.classList.toggle("hidden", which !== "empty");
  el.inspectorLoading.classList.toggle("hidden", which !== "loading");
  el.inspectorError.classList.toggle("hidden", which !== "error");
  el.inspectorResult.classList.toggle("hidden", which !== "result");
}

async function inspectSingleUrl(url) {
  state.lastInspectUrl = url;
  showInspectorState("loading");
  el.btnInspect.disabled = true;

  try {
    let data;
    if (state.backendConnected) {
      data = await inspectUrlApi(state.activeApiBase, state.settings.apiKey, {
        url,
        cookies: state.cookies || null,
        includePlaylist: state.settings.includePlaylist,
      });
    } else {
      data = inspectDirectClientSide(url);
    }
    state.lastInspect = data;
    renderInspectResult(data);
    showInspectorState("result");
  } catch (err) {
    el.inspectorErrorMsg.textContent = err.message || "ไม่สามารถวิเคราะห์ลิงก์นี้ได้";
    el.btnErrorCloud.classList.toggle("hidden", err.code !== "NEEDS_BACKEND");
    showInspectorState("error");
  } finally {
    el.btnInspect.disabled = false;
  }
}

async function enqueueBatchUrls(urls) {
  const mode = state.settings.mode;
  let queued = 0;

  for (const url of urls) {
    const info = classifyUrl(url);
    if (!state.backendConnected) {
      try {
        const resolved = inspectDirectClientSide(url);
        await queue.startDirectTransfer({
          url,
          directUrl: resolved.direct_url,
          filename: resolved.filename,
          platform: resolved.platform,
          platformLabel: resolved.platform_label,
          formatLabel: "Direct Link",
        });
        queued += 1;
      } catch (err) {
        await queue.startCloudJob({
          url,
          title: url,
          platform: info.platform,
          platformLabel: info.label,
          mode,
          formatLabel: err.message,
        });
      }
      continue;
    }

    await queue.startCloudJob({
      url,
      title: `${info.label} — ${url.slice(0, 48)}`,
      platform: info.platform,
      platformLabel: info.label,
      mode,
      formatId: mode === "audio" ? `audio:${state.settings.audioFormat}` : null,
      formatLabel:
        mode === "audio"
          ? `Audio ${state.settings.audioFormat.toUpperCase()}`
          : mode === "direct"
            ? "Direct"
            : "Best MP4",
      audioFormat: state.settings.audioFormat,
      cookies: state.cookies || null,
    });
    queued += 1;
  }

  showSnackbar(`เพิ่ม ${queued} ลิงก์เข้าคิวดาวน์โหลดแล้ว`);
}

el.composerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const urls = extractUrls(el.urlInput.value);
  if (urls.length === 0) {
    el.urlInput.setAttribute("aria-invalid", "true");
    el.inspectorErrorMsg.textContent =
      "ไม่พบลิงก์ URL ที่ถูกต้อง กรุณาวางลิงก์ที่ขึ้นต้นด้วย https:// หรือ http://";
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
   Render Inspected Media / File Result & Interactive Format Ledger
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
    `<div class="meta-dl__pair"><dt>แพลตฟอร์ม</dt><dd>${esc(data.platform_label)}</dd></div>`,
    `<div class="meta-dl__pair"><dt>เอนจิน</dt><dd class="mono">${esc(data.engine)}</dd></div>`,
  ];
  if (data.uploader) {
    metaPairs.push(`<div class="meta-dl__pair"><dt>เจ้าของช่อง</dt><dd>${esc(data.uploader)}</dd></div>`);
  }
  if (data.duration) {
    metaPairs.push(
      `<div class="meta-dl__pair"><dt>ความยาว</dt><dd class="mono">${esc(formatDuration(data.duration))}</dd></div>`
    );
  }
  if (data.filesize) {
    metaPairs.push(
      `<div class="meta-dl__pair"><dt>ขนาดไฟล์</dt><dd class="mono">${esc(formatBytes(data.filesize))}</dd></div>`
    );
  }
  if (data.mime_type) {
    metaPairs.push(
      `<div class="meta-dl__pair"><dt>ชนิดไฟล์</dt><dd class="mono">${esc(data.mime_type)}</dd></div>`
    );
  }

  const formatsRows = (data.formats || [])
    .map((fmt, idx) => {
      const codecStr = [fmt.vcodec, fmt.acodec].filter(Boolean).join(" / ") || fmt.kind;
      const isDirect = Boolean(fmt.direct_url && (data.can_direct_stream || data.client_direct_only));
      return `
        <tr class="${fmt.recommended ? "is-recommended" : ""}">
          <td data-primary="true">
            <div class="cell-title">
              <span class="cell-title__main">${esc(fmt.label)}</span>
              <span class="cell-title__sub mono">${esc(fmt.ext.toUpperCase())}</span>
            </div>
          </td>
          <td data-label="ความละเอียด"><span class="mono">${esc(fmt.resolution || "ต้นฉบับ")}</span></td>
          <td data-label="โคเดก / ประเภท"><span class="mono">${esc(codecStr)}</span></td>
          <td data-label="ขนาดโดยประมาณ"><span class="mono">${esc(formatBytes(fmt.filesize))}</span></td>
          <td class="col-actions">
            <div class="cell-actions">
              <button
                type="button"
                class="key key--compact ${fmt.recommended ? "key--primary" : ""}"
                data-dl-format="${idx}"
              >
                ${isDirect ? "สตรีมดาวน์โหลด" : "ดาวน์โหลด"}
              </button>
              ${
                fmt.direct_url
                  ? `<button type="button" class="key key--compact" data-copy-direct="${idx}">คัดลอกลิงก์</button>`
                  : ""
              }
            </div>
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
          <h3>รายการทั้งหมด (${data.entries.length} ไฟล์)</h3>
          <div class="section-bar__actions">
            <button type="button" id="btn-select-all-entries" class="key key--compact">เลือกทั้งหมด</button>
            <button type="button" id="btn-queue-selected-entries" class="key key--compact key--primary">
              ส่งที่เลือกลงคิว
            </button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="ledger-table ledger-table--stack">
            <thead>
              <tr>
                <th scope="col">เลือก</th>
                <th scope="col">ชื่อรายการ</th>
                <th scope="col">ชนิด / ขนาด</th>
                <th scope="col" class="col-actions">คำสั่ง</th>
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
                  <td data-label="ชนิด / ขนาด">
                    <span class="mono">${esc((entry.ext || entry.kind).toUpperCase())} ${entry.filesize ? formatBytes(entry.filesize) : entry.duration ? formatDuration(entry.duration) : ""}</span>
                  </td>
                  <td class="col-actions">
                    <button type="button" class="key key--compact" data-dl-entry="${i}">ดาวน์โหลด</button>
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
              <label for="result-sub-lang" class="sr-only">เลือกซับไตเติลที่ต้องการฝัง</label>
              <select id="result-sub-lang" class="select select--inline">
                <option value="">ไม่ฝังซับไตเติล</option>
                ${subOptions}
              </select>
            `
              : ""
          }
          <button type="button" id="btn-quick-best" class="key key--compact key--primary">
            ดาวน์โหลดตัวเลือกแนะนำทันที
          </button>
          <button type="button" id="btn-copy-source-url" class="key key--compact">
            คัดลอกลิงก์ต้นทาง
          </button>
        </div>
      </div>
    </div>

    ${
      formatsRows
        ? `
      <div class="table-wrap">
        <table class="ledger-table ledger-table--stack">
          <thead>
            <tr>
              <th scope="col">ตัวเลือกคุณภาพ / รูปแบบ</th>
              <th scope="col">ความละเอียด</th>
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
  const triggerFormatDownload = async (fmtIndex) => {
    const fmt = (data.formats || [])[fmtIndex];
    if (!fmt) return;

    const subSelect = document.getElementById("result-sub-lang");
    const subtitleLang = subSelect ? subSelect.value || null : null;

    // Direct stream path (Direct URL, File Host, Telegram CDN, Client Mode)
    if (fmt.direct_url && (data.can_direct_stream || data.client_direct_only)) {
      const targetFilename =
        data.filename && data.formats.length === 1
          ? data.filename
          : `${(data.title || "download").slice(0, 90)}.${fmt.ext || "bin"}`;

      await queue.startDirectTransfer({
        url: data.url,
        directUrl: fmt.direct_url,
        filename: targetFilename,
        headers: fmt.headers || data.direct_headers || {},
        platform: data.platform,
        platformLabel: data.platform_label,
        formatLabel: fmt.label,
        filesize: fmt.filesize || data.filesize,
      });
      showSnackbar(`เริ่มสตรีมดาวน์โหลด: ${fmt.label}`);
      return;
    }

    // Cloud yt-dlp + ffmpeg job
    const mode = fmt.kind === "audio" ? "audio" : "video";
    const audioExt = fmt.id.startsWith("audio:") ? fmt.id.split(":")[1] : state.settings.audioFormat;
    await queue.startCloudJob({
      url: data.url,
      title: data.title,
      platform: data.platform,
      platformLabel: data.platform_label,
      mode,
      formatId: fmt.id,
      formatLabel: fmt.label,
      audioFormat: audioExt,
      subtitleLang,
      cookies: state.cookies || null,
    });
    showSnackbar(`ส่ง "${data.title.slice(0, 42)}" เข้าคิวประมวลผลแล้ว`);
  };

  const quickBest = document.getElementById("btn-quick-best");
  if (quickBest) {
    quickBest.addEventListener("click", () => {
      const recIdx = Math.max(
        0,
        (data.formats || []).findIndex((f) => f.recommended)
      );
      triggerFormatDownload(recIdx);
    });
  }

  const copySrc = document.getElementById("btn-copy-source-url");
  if (copySrc) {
    copySrc.addEventListener("click", () => copyText(data.url, "คัดลอกลิงก์ต้นทางแล้ว"));
  }

  for (const btn of el.inspectorResult.querySelectorAll("[data-dl-format]")) {
    btn.addEventListener("click", () => triggerFormatDownload(Number(btn.dataset.dlFormat)));
  }

  for (const btn of el.inspectorResult.querySelectorAll("[data-copy-direct]")) {
    btn.addEventListener("click", () => {
      const fmt = data.formats[Number(btn.dataset.copyDirect)];
      if (fmt && fmt.direct_url) copyText(fmt.direct_url, "คัดลอกลิงก์ดาวน์โหลดตรงแล้ว");
    });
  }

  const triggerEntryDownload = async (entryIndex) => {
    const entry = (data.entries || [])[entryIndex];
    if (!entry) return;
    if (entry.direct_url) {
      await queue.startDirectTransfer({
        url: entry.url,
        directUrl: entry.direct_url,
        filename: entry.title,
        headers: entry.headers || data.direct_headers || {},
        platform: data.platform,
        platformLabel: data.platform_label,
        formatLabel: (entry.ext || entry.kind).toUpperCase(),
        filesize: entry.filesize,
      });
    } else {
      await queue.startCloudJob({
        url: entry.url,
        title: entry.title,
        platform: data.platform,
        platformLabel: data.platform_label,
        mode: state.settings.mode,
        formatId: state.settings.mode === "audio" ? `audio:${state.settings.audioFormat}` : "best_mp4",
        formatLabel: state.settings.mode === "audio" ? `Audio ${state.settings.audioFormat.toUpperCase()}` : "Best MP4",
        audioFormat: state.settings.audioFormat,
        cookies: state.cookies || null,
      });
    }
  };

  for (const btn of el.inspectorResult.querySelectorAll("[data-dl-entry]")) {
    btn.addEventListener("click", () => triggerEntryDownload(Number(btn.dataset.dlEntry)));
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

  const btnQueueSelected = document.getElementById("btn-queue-selected-entries");
  if (btnQueueSelected) {
    btnQueueSelected.addEventListener("click", async () => {
      const checked = Array.from(el.inspectorResult.querySelectorAll(".entry-chk:checked"));
      if (checked.length === 0) {
        showSnackbar("กรุณาเลือกอย่างน้อย 1 รายการ");
        return;
      }
      for (const box of checked) {
        await triggerEntryDownload(Number(box.dataset.entryIdx));
      }
      showSnackbar(`ส่ง ${checked.length} รายการเข้าคิวดาวน์โหลดแล้ว`);
    });
  }
}

/* ==========================================================================
   Render Live Transfer Queue Table
   ========================================================================== */
const STATUS_META = {
  queued: { text: "รอคิว", cls: "status-text--warn" },
  inspecting: { text: "กำลังตรวจสอบ", cls: "status-text--active" },
  downloading: { text: "กำลังโหลด", cls: "status-text--active" },
  streaming: { text: "กำลังสร้างสตรีม", cls: "status-text--active" },
  merging: { text: "กำลังรวมไฟล์ (ffmpeg)", cls: "status-text--active" },
  ready: { text: "พร้อมบันทึก", cls: "status-text--ok" },
  error: { text: "ล้มเหลว", cls: "status-text--err" },
  canceled: { text: "ยกเลิกแล้ว", cls: "status-text--warn" },
};

function renderQueue(items) {
  const active = items.filter((i) =>
    ["queued", "inspecting", "downloading", "merging", "streaming"].includes(i.status)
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
            : "—";

      const etaText = item.eta !== null && item.status === "downloading" ? ` (${formatEta(item.eta)})` : "";

      return `
        <tr>
          <td data-primary="true">
            <div class="cell-title">
              <span class="cell-title__main">${esc(item.title)}</span>
              <span class="cell-title__sub">${esc(item.platformLabel)} — ${esc(item.formatLabel)}</span>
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
   Render Download History with Filters & Undo Clear
   ========================================================================== */
function renderHistory() {
  const all = state.history;
  el.badgeHistory.textContent = String(all.length);
  el.btnClearHistory.classList.toggle("hidden", all.length === 0);

  const q = state.historyQuery.trim().toLowerCase();
  const filter = state.historyFilter;

  const filtered = all.filter((item) => {
    if (filter === "youtube" && item.platform !== "youtube") return false;
    if (filter === "x" && item.platform !== "x") return false;
    if (filter === "telegram" && item.platform !== "telegram") return false;
    if (
      filter === "file" &&
      !["mediafire", "gofile", "pixeldrain", "gdrive", "dropbox", "github", "direct"].includes(
        item.platform
      )
    ) {
      return false;
    }
    if (!q) return true;
    return (
      (item.title || "").toLowerCase().includes(q) ||
      (item.url || "").toLowerCase().includes(q) ||
      (item.platformLabel || "").toLowerCase().includes(q)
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
        <td data-label="แหล่งที่มา"><span class="source-tag">${esc(item.platformLabel)}</span></td>
        <td data-label="รูปแบบ / ขนาด">
          <span class="mono">${esc(item.formatLabel || "—")}${item.filesize ? ` (${formatBytes(item.filesize)})` : ""}</span>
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
    if (item) copyText(item.url, "คัดลอกลิงก์แล้ว");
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
   Bootstrapping (Hydrate settings, URL params, Web Share Target, Health probe)
   ========================================================================== */
async function init() {
  syncThemeIcons();

  // Hydrate controls from persisted settings
  el.apiBaseInput.value = state.settings.apiBase || "";
  el.apiKeyInput.value = state.settings.apiKey || "";
  el.selectAudioFormat.value = state.settings.audioFormat || "mp3";
  el.chkIncludePlaylist.checked = Boolean(state.settings.includePlaylist);
  el.chkAutoSave.checked = state.settings.autoSave !== false;
  el.cookiesInput.value = state.cookies || "";

  for (const b of el.modeButtons) {
    b.setAttribute("aria-pressed", String(b.dataset.mode === (state.settings.mode || "auto")));
  }

  // Handle query parameters (?api=..., ?tab=..., ?q=..., Web Share Target)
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

  // Check backend health first so shared URLs immediately use Cloud Engine if available
  await probeBackend();

  // Web Share Target API (Android/mobile Share -> KengDown) or direct ?url=...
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
