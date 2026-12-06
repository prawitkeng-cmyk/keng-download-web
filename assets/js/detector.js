/* Client-side URL extraction, platform detection, and tabular formatters */

const URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;

const DIRECT_EXTS = new Set([
  ".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".csv", ".txt", ".epub",
  ".mp4", ".mkv", ".webm", ".mov", ".avi", ".m4v",
  ".mp3", ".m4a", ".wav", ".flac", ".ogg", ".opus",
  ".jpg", ".jpeg", ".png", ".webp", ".gif", ".svg", ".avif",
  ".apk", ".ipa", ".exe", ".msi", ".dmg", ".deb", ".iso", ".bin",
]);

const PLATFORM_RULES = [
  { hosts: ["youtube.com", "youtu.be", "music.youtube.com"], platform: "youtube", label: "YouTube", category: "media", directCapable: false },
  { hosts: ["x.com", "twitter.com", "fxtwitter.com", "vxtwitter.com"], platform: "x", label: "X (Twitter)", category: "media", directCapable: false },
  { hosts: ["t.me", "telegram.me", "telegram.dog"], platform: "telegram", label: "Telegram", category: "telegram", directCapable: false },
  { hosts: ["tiktok.com", "vm.tiktok.com", "vt.tiktok.com"], platform: "tiktok", label: "TikTok", category: "media", directCapable: false },
  { hosts: ["instagram.com", "instagr.am"], platform: "instagram", label: "Instagram", category: "media", directCapable: false },
  { hosts: ["facebook.com", "fb.watch", "fb.com"], platform: "facebook", label: "Facebook", category: "media", directCapable: false },
  { hosts: ["reddit.com", "redd.it", "v.redd.it"], platform: "reddit", label: "Reddit", category: "media", directCapable: false },
  { hosts: ["twitch.tv"], platform: "twitch", label: "Twitch", category: "media", directCapable: false },
  { hosts: ["vimeo.com"], platform: "vimeo", label: "Vimeo", category: "media", directCapable: false },
  { hosts: ["bilibili.com", "b23.tv", "bilibili.tv"], platform: "bilibili", label: "Bilibili", category: "media", directCapable: false },
  { hosts: ["soundcloud.com"], platform: "soundcloud", label: "SoundCloud", category: "media", directCapable: false },
  { hosts: ["pinterest.com", "pin.it"], platform: "pinterest", label: "Pinterest", category: "media", directCapable: false },
  { hosts: ["threads.net", "threads.com"], platform: "threads", label: "Threads", category: "media", directCapable: false },
  { hosts: ["mediafire.com"], platform: "mediafire", label: "MediaFire", category: "filehost", directCapable: false },
  { hosts: ["gofile.io"], platform: "gofile", label: "Gofile", category: "filehost", directCapable: false },
  { hosts: ["pixeldrain.com", "pixeldrain.net"], platform: "pixeldrain", label: "Pixeldrain", category: "filehost", directCapable: true },
  { hosts: ["drive.google.com", "docs.google.com", "drive.usercontent.google.com"], platform: "gdrive", label: "Google Drive", category: "filehost", directCapable: true },
  { hosts: ["dropbox.com", "dl.dropboxusercontent.com"], platform: "dropbox", label: "Dropbox", category: "filehost", directCapable: true },
  { hosts: ["github.com", "raw.githubusercontent.com"], platform: "github", label: "GitHub", category: "filehost", directCapable: true },
  { hosts: ["mega.nz", "mega.co.nz"], platform: "mega", label: "MEGA", category: "filehost", directCapable: false },
  { hosts: ["huggingface.co"], platform: "huggingface", label: "Hugging Face", category: "filehost", directCapable: true },
  { hosts: ["archive.org"], platform: "archive", label: "Internet Archive", category: "filehost", directCapable: false },
];

function hostMatches(host, domains) {
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
}

/** Extract clean, deduplicated http(s) URLs from pasted single/batch/shared text. */
export function extractUrls(rawText) {
  if (!rawText) return [];
  const matches = rawText.match(URL_REGEX) || [];
  const seen = new Set();
  const out = [];
  for (let m of matches) {
    m = m.replace(/[),.;!?]+$/, "");
    if (!seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  }
  return out;
}

export function classifyUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.toLowerCase();

    for (const rule of PLATFORM_RULES) {
      if (hostMatches(host, rule.hosts)) {
        return { ...rule, host };
      }
    }

    const extMatch = path.match(/(\.[a-z0-9]{2,5})$/);
    if (extMatch && DIRECT_EXTS.has(extMatch[1])) {
      return {
        platform: "direct",
        label: "ลิงก์ไฟล์ตรง",
        category: "direct",
        directCapable: true,
        host,
      };
    }

    return {
      platform: "web",
      label: host || "เว็บทั่วไป",
      category: "web",
      directCapable: false,
      host,
    };
  } catch {
    return {
      platform: "invalid",
      label: "ลิงก์ไม่ถูกต้อง",
      category: "invalid",
      directCapable: false,
      host: "",
    };
  }
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return "—";
  const n = Number(bytes);
  if (n < 1024) return `${n}\u00A0B`;
  const units = ["KB", "MB", "GB", "TB"];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(val >= 100 ? 0 : 1)}\u00A0${units[idx]}`;
}

export function formatSpeed(bytesPerSec) {
  if (!bytesPerSec || bytesPerSec <= 0) return "—";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return "—";
  const total = Math.max(0, Math.floor(Number(seconds)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (v) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatEta(seconds) {
  if (seconds === null || seconds === undefined || seconds < 0) return "—";
  if (seconds === 0) return "0s";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function formatTimeAgo(ts) {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return "เมื่อสักครู่";
  if (diff < 3600) return `${Math.floor(diff / 60)} นาทีที่แล้ว`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} ชั่วโมงที่แล้ว`;
  return new Date(ts).toLocaleDateString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}
