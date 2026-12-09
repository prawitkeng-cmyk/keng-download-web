/* Client-side YouTube URL validator, classifier, and tabular formatters */

const URL_REGEX = /https?:\/\/[^\s<>"'`]+/gi;
const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
]);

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

/** Validate and classify a YouTube URL. */
export function classifyYouTubeUrl(url) {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!YOUTUBE_HOSTS.has(host)) {
      return {
        valid: false,
        kind: "unsupported",
        label: "ไม่ใช่ลิงก์ YouTube",
        reason: "รองรับเฉพาะลิงก์ YouTube (youtube.com, youtu.be, music.youtube.com)",
      };
    }

    const parts = parsed.pathname.split("/").filter(Boolean);
    const listId = parsed.searchParams.get("list");
    let videoId = null;
    let kind = "video";

    if (host === "youtu.be") {
      if (parts[0] && VIDEO_ID_RE.test(parts[0])) videoId = parts[0];
    } else if (parts[0] === "watch") {
      const v = parsed.searchParams.get("v");
      if (v && VIDEO_ID_RE.test(v)) videoId = v;
    } else if (parts.length >= 2 && ["shorts", "live", "embed", "v"].includes(parts[0])) {
      if (VIDEO_ID_RE.test(parts[1])) videoId = parts[1];
      if (parts[0] === "shorts") kind = "shorts";
      else if (parts[0] === "live") kind = "live";
    } else if (parts[0] === "playlist" && listId) {
      kind = "playlist";
    }

    if (!videoId && !listId) {
      return {
        valid: false,
        kind: "invalid_yt",
        label: "ไม่พบรหัสวิดีโอ",
        reason: "กรุณาวางลิงก์วิดีโอ Shorts หรือเพลย์ลิสต์ YouTube ที่สมบูรณ์",
      };
    }

    if (host === "music.youtube.com" && kind === "video") {
      kind = "music";
    }

    const labelMap = {
      video: "YouTube Video",
      shorts: "YouTube Shorts",
      music: "YouTube Music",
      live: "YouTube Live",
      playlist: "YouTube Playlist",
    };

    return {
      valid: true,
      kind,
      label: labelMap[kind] || "YouTube",
      videoId,
      playlistId: listId,
      thumbnail: videoId ? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg` : null,
    };
  } catch {
    return {
      valid: false,
      kind: "invalid",
      label: "ลิงก์ไม่ถูกต้อง",
      reason: "รูปแบบ URL ไม่ถูกต้อง",
    };
  }
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(Number(bytes))) return "-";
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
  if (!bytesPerSec || bytesPerSec <= 0) return "-";
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return "-";
  const total = Math.max(0, Math.floor(Number(seconds)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (v) => String(v).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatEta(seconds) {
  if (seconds === null || seconds === undefined || seconds < 0) return "-";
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
  return new Date(ts).toLocaleDateString("th-TH", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
