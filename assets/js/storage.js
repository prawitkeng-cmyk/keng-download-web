/* LocalStorage settings/history + SessionStorage cookies for KengDown YouTube MP4/MP3 */

const SETTINGS_KEY = "kengdown.yt.settings.v2";
const HISTORY_KEY = "kengdown.yt.history.v2";
const THEME_KEY = "kengdown.theme";
const COOKIES_KEY = "kengdown.session.cookies";

const DEFAULT_SETTINGS = {
  apiBase: "",
  apiKey: "",
  mode: "mp4", // "mp4" | "mp3"
  mp3Bitrate: "320", // "320" | "192" | "128"
  includePlaylist: false,
  autoSave: true,
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) {
      // Carry over existing Cloud Backend settings if user already configured v1
      const legacyRaw = localStorage.getItem("kengdown.settings.v1");
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw);
        return {
          ...DEFAULT_SETTINGS,
          apiBase: legacy.apiBase || "",
          apiKey: legacy.apiKey || "",
        };
      }
      return { ...DEFAULT_SETTINGS };
    }
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === "object" ? parsed : {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch) {
  const merged = { ...loadSettings(), ...patch };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  } catch {
    // Ignore quota errors
  }
  return merged;
}

export function loadTheme() {
  try {
    const val = localStorage.getItem(THEME_KEY);
    if (val === "light" || val === "dark") return val;
  } catch {
    // ignore
  }
  return null;
}

export function saveTheme(mode) {
  try {
    if (mode === "light" || mode === "dark") {
      localStorage.setItem(THEME_KEY, mode);
    } else {
      localStorage.removeItem(THEME_KEY);
    }
  } catch {
    // ignore
  }
}

export function loadSessionCookies() {
  try {
    return sessionStorage.getItem(COOKIES_KEY) || "";
  } catch {
    return "";
  }
}

export function saveSessionCookies(text) {
  try {
    const cleaned = (text || "").trim();
    if (cleaned) {
      sessionStorage.setItem(COOKIES_KEY, cleaned);
    } else {
      sessionStorage.removeItem(COOKIES_KEY);
    }
  } catch {
    // ignore
  }
}

export function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveHistory(items) {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, 120)));
  } catch {
    // ignore
  }
}

export function addHistoryItem(entry) {
  const list = loadHistory();
  const ext = entry.ext === "mp3" ? "mp3" : "mp4";
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url: entry.url,
    title: entry.title || entry.filename || entry.url,
    ext,
    formatLabel: entry.formatLabel || ext.toUpperCase(),
    filesize: entry.filesize || null,
    createdAt: Date.now(),
  };
  const deduped = list.filter((x) => !(x.url === item.url && x.formatLabel === item.formatLabel));
  const next = [item, ...deduped].slice(0, 120);
  saveHistory(next);
  return next;
}
