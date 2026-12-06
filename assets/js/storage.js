/* LocalStorage settings/history + SessionStorage cookies for KengDown */

const SETTINGS_KEY = "kengdown.settings.v1";
const HISTORY_KEY = "kengdown.history.v1";
const THEME_KEY = "kengdown.theme";
const COOKIES_KEY = "kengdown.session.cookies";

const DEFAULT_SETTINGS = {
  apiBase: "",
  apiKey: "",
  mode: "auto",
  audioFormat: "mp3",
  includePlaylist: false,
  autoSave: true,
};

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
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
    // Ignore storage quota errors in private browsing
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
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    url: entry.url,
    title: entry.title || entry.filename || entry.url,
    platform: entry.platform || "web",
    platformLabel: entry.platformLabel || entry.platform || "ลิงก์",
    formatLabel: entry.formatLabel || "",
    filesize: entry.filesize || null,
    createdAt: Date.now(),
  };
  const deduped = list.filter((x) => !(x.url === item.url && x.formatLabel === item.formatLabel));
  const next = [item, ...deduped].slice(0, 120);
  saveHistory(next);
  return next;
}
