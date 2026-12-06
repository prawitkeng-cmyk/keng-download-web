/* Client-side Direct/Cloud-link normalizer — works immediately even before connecting a Cloud Backend */

import { classifyUrl } from "./detector.js";

function guessFilename(url, fallback = "download") {
  try {
    const parsed = new URL(url);
    const seg = decodeURIComponent(parsed.pathname.replace(/\/+$/, "").split("/").pop() || "");
    if (seg && seg.includes(".")) return seg;
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Inspect supported direct/file-host URLs purely client-side when Cloud Backend is offline/unconfigured.
 * Throws an actionable Thai error for platforms that require server-side yt-dlp/ffmpeg or CORS bypass.
 */
export function inspectDirectClientSide(url) {
  const info = classifyUrl(url);
  if (info.platform === "invalid") {
    throw new Error("รูปแบบลิงก์ URL ไม่ถูกต้อง กรุณาตรวจสอบให้ขึ้นต้นด้วย http:// หรือ https://");
  }

  const parsed = new URL(url);

  // 1. Google Docs / Sheets / Slides native export
  if (parsed.hostname === "docs.google.com") {
    const m = parsed.pathname.match(/\/(document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]+)/);
    if (m) {
      const [, docType, docId] = m;
      const exportMap = {
        document: [
          { id: "gdoc-pdf", label: "ส่งออกเป็น PDF", ext: "pdf", url: `https://docs.google.com/document/d/${docId}/export?format=pdf` },
          { id: "gdoc-docx", label: "ส่งออกเป็น Word (.docx)", ext: "docx", url: `https://docs.google.com/document/d/${docId}/export?format=docx` },
        ],
        spreadsheets: [
          { id: "gsheet-xlsx", label: "ส่งออกเป็น Excel (.xlsx)", ext: "xlsx", url: `https://docs.google.com/spreadsheets/d/${docId}/export?format=xlsx` },
          { id: "gsheet-csv", label: "ส่งออกเป็น CSV", ext: "csv", url: `https://docs.google.com/spreadsheets/d/${docId}/export?format=csv` },
          { id: "gsheet-pdf", label: "ส่งออกเป็น PDF", ext: "pdf", url: `https://docs.google.com/spreadsheets/d/${docId}/export?format=pdf` },
        ],
        presentation: [
          { id: "gslide-pdf", label: "ส่งออกเป็น PDF", ext: "pdf", url: `https://docs.google.com/presentation/d/${docId}/export/pdf` },
          { id: "gslide-pptx", label: "ส่งออกเป็น PowerPoint (.pptx)", ext: "pptx", url: `https://docs.google.com/presentation/d/${docId}/export/pptx` },
        ],
      };
      const opts = exportMap[docType];
      return {
        url,
        platform: "gdrive",
        platform_label: "Google Docs / Drive",
        engine: "direct",
        title: `Google ${docType} (${docId.slice(0, 8)})`,
        filename: `google_${docType}_${docId.slice(0, 8)}.${opts[0].ext}`,
        can_direct_stream: true,
        client_direct_only: true,
        direct_url: opts[0].url,
        formats: opts.map((o, idx) => ({
          id: o.id,
          label: o.label,
          ext: o.ext,
          kind: "file",
          resolution: "ส่งออกตรง",
          direct_url: o.url,
          recommended: idx === 0,
        })),
        subtitles: [],
        entries: [],
        notes: ["โหมดลิงก์ตรง (Client Mode) — ดาวน์โหลดส่งออกตรงจาก Google โดยไม่ต้องผ่านเซิร์ฟเวอร์"],
      };
    }
  }

  // 2. Google Drive public file
  if (info.platform === "gdrive") {
    const fileMatch = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    const id = fileMatch ? fileMatch[1] : parsed.searchParams.get("id");
    if (id) {
      const directUrl = `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
      return {
        url,
        platform: "gdrive",
        platform_label: "Google Drive",
        engine: "direct",
        title: `Google Drive File (${id.slice(0, 10)})`,
        filename: `gdrive_${id.slice(0, 10)}`,
        can_direct_stream: true,
        client_direct_only: true,
        direct_url: directUrl,
        formats: [
          {
            id: "gdrive-direct",
            label: "ดาวน์โหลดไฟล์ต้นฉบับ (Direct Link)",
            ext: "file",
            kind: "file",
            resolution: "ต้นฉบับ",
            direct_url: directUrl,
            recommended: true,
          },
        ],
        subtitles: [],
        entries: [],
        notes: ["โหมดลิงก์ตรง (Client Mode) — ต้องตั้งค่าแชร์ไฟล์เป็น 'ทุกคนที่มีลิงก์'"],
      };
    }
  }

  // 3. Dropbox share link -> dl=1
  if (info.platform === "dropbox") {
    const out = new URL(url);
    out.searchParams.delete("raw");
    out.searchParams.set("dl", "1");
    const fname = guessFilename(url, "dropbox_file");
    const ext = fname.includes(".") ? fname.split(".").pop().toLowerCase() : "file";
    return {
      url,
      platform: "dropbox",
      platform_label: "Dropbox",
      engine: "direct",
      title: fname,
      filename: fname,
      can_direct_stream: true,
      client_direct_only: true,
      direct_url: out.toString(),
      formats: [
        {
          id: "dropbox-direct",
          label: `ไฟล์ต้นฉบับ (${ext.toUpperCase()})`,
          ext,
          kind: "file",
          resolution: "ต้นฉบับ",
          direct_url: out.toString(),
          recommended: true,
        },
      ],
      subtitles: [],
      entries: [],
      notes: ["แปลงลิงก์ Dropbox เป็นลิงก์ดาวน์โหลดตรง (dl=1) อัตโนมัติ"],
    };
  }

  // 4. Pixeldrain /u/{id}
  if (info.platform === "pixeldrain") {
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts[0] === "u" && parts[1]) {
      const dl = `https://pixeldrain.com/api/file/${parts[1]}?download`;
      return {
        url,
        platform: "pixeldrain",
        platform_label: "Pixeldrain",
        engine: "direct",
        title: `Pixeldrain File (${parts[1]})`,
        filename: `pixeldrain_${parts[1]}`,
        can_direct_stream: true,
        client_direct_only: true,
        direct_url: dl,
        formats: [
          {
            id: "pixeldrain-direct",
            label: "ดาวน์โหลดไฟล์ต้นฉบับ (Pixeldrain API)",
            ext: "file",
            kind: "file",
            resolution: "ต้นฉบับ",
            direct_url: dl,
            recommended: true,
          },
        ],
        subtitles: [],
        entries: [],
        notes: ["โหมดลิงก์ตรง — หากต้องการดูชื่อไฟล์และขนาดจริงหรือโหลดทั้งอัลบั้ม ให้เชื่อมต่อ Cloud Backend"],
      };
    }
  }

  // 5. GitHub blob/raw/repo
  if (info.platform === "github") {
    if (parsed.hostname === "github.com" && parsed.pathname.includes("/blob/")) {
      const rawUrl = `https://raw.githubusercontent.com${parsed.pathname.replace("/blob/", "/")}`;
      const fname = guessFilename(rawUrl, "github_file");
      const ext = fname.includes(".") ? fname.split(".").pop().toLowerCase() : "txt";
      return {
        url,
        platform: "github",
        platform_label: "GitHub",
        engine: "direct",
        title: fname,
        filename: fname,
        can_direct_stream: true,
        client_direct_only: true,
        direct_url: rawUrl,
        formats: [
          {
            id: "gh-raw",
            label: `ดาวน์โหลดไฟล์ดิบ Raw (${ext.toUpperCase()})`,
            ext,
            kind: "file",
            resolution: "ต้นฉบับ",
            direct_url: rawUrl,
            recommended: true,
          },
        ],
        subtitles: [],
        entries: [],
        notes: ["แปลงลิงก์ GitHub เป็น raw.githubusercontent.com อัตโนมัติ"],
      };
    }
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parsed.hostname === "github.com" && parts.length === 2) {
      const [owner, repoRaw] = parts;
      const repo = repoRaw.replace(/\.git$/, "");
      const mainZip = `https://github.com/${owner}/${repo}/archive/refs/heads/main.zip`;
      return {
        url,
        platform: "github",
        platform_label: "GitHub",
        engine: "direct",
        title: `${owner}/${repo} (ZIP)`,
        filename: `${repo}-main.zip`,
        can_direct_stream: true,
        client_direct_only: true,
        direct_url: mainZip,
        formats: [
          {
            id: "gh-main",
            label: "ซอร์สโค้ด branch main (.zip)",
            ext: "zip",
            kind: "file",
            resolution: "Repository",
            direct_url: mainZip,
            recommended: true,
          },
          {
            id: "gh-master",
            label: "ซอร์สโค้ด branch master (.zip)",
            ext: "zip",
            kind: "file",
            resolution: "Repository",
            direct_url: `https://github.com/${owner}/${repo}/archive/refs/heads/master.zip`,
          },
        ],
        subtitles: [],
        entries: [],
        notes: ["พร้อมดาวน์โหลดซอร์สโค้ด ZIP ตรงจาก GitHub"],
      };
    }
  }

  // 6. Direct file URL
  if (info.platform === "direct") {
    const fname = guessFilename(url, "download.bin");
    const ext = fname.includes(".") ? fname.split(".").pop().toLowerCase() : "bin";
    return {
      url,
      platform: "direct",
      platform_label: "ลิงก์ไฟล์ตรง",
      engine: "direct",
      title: fname,
      filename: fname,
      can_direct_stream: true,
      client_direct_only: true,
      direct_url: url,
      formats: [
        {
          id: "direct-client",
          label: `ดาวน์โหลดไฟล์ตรง (${ext.toUpperCase()})`,
          ext,
          kind: "file",
          resolution: "ต้นฉบับ",
          direct_url: url,
          recommended: true,
        },
      ],
      subtitles: [],
      entries: [],
      notes: ["โหมดลิงก์ตรง — พร้อมส่งให้เบราว์เซอร์ดาวน์โหลดทันที"],
    };
  }

  // Anything else (YouTube, X, Telegram, MediaFire, Gofile, TikTok, etc.) needs Cloud Backend
  const err = new Error(
    `ลิงก์ ${info.label} ต้องใช้ Cloud Backend (yt-dlp + ffmpeg + ตัวดึงลิงก์ฝั่งเซิร์ฟเวอร์) กรุณาเชื่อมต่อเซิร์ฟเวอร์ฟรีในแท็บ "เชื่อมต่อ Cloud" ก่อนใช้งาน`
  );
  err.code = "NEEDS_BACKEND";
  throw err;
}
