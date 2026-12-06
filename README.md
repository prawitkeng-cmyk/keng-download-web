# KengDown — Universal Link Downloader Web App (PWA + Cloud Engine)

เว็บแอปดาวน์โหลดวิดีโอ เสียง และไฟล์จากลิงก์หลากหลายแพลตฟอร์มในหน้าเดียว รองรับการติดตั้งเป็น **PWA (Progressive Web App)** บนมือถือ Android, iPhone และคอมพิวเตอร์ พร้อม **Web Share Target API** (กดแชร์ลิงก์จากแอป YouTube / X / Telegram เข้ามาดาวน์โหลดได้โดยตรง)

- **หน้าเว็บแอป (GitHub Pages PWA):** `https://prawitkeng-cmyk.github.io/keng-download-web/`
- **สถาปัตยกรรม:** 100% Cloud-Ready (Frontend PWA บน GitHub Pages + Backend Docker/FastAPI บน Hugging Face Spaces / Render / Railway — หรือเปิดใช้งาน PWA จาก Cloud Backend ตรงๆ ก็ได้)

## รองรับแหล่งดาวน์โหลด

| หมวดหมู่ | แพลตฟอร์ม / ประเภทที่รองรับ | ความสามารถ |
| :--- | :--- | :--- |
| **วิดีโอและเสียง (1,000+ เว็บ)** | YouTube, X (Twitter), TikTok, Instagram, Facebook, Reddit, Twitch, Vimeo, Bilibili, SoundCloud ฯลฯ | เลือกความละเอียด 4K / 2K / 1080p / 720p / 480p, รวมภาพ+เสียงด้วย `ffmpeg`, แยกเสียง MP3 (320kbps) / M4A / Opus / WAV, ฝังซับไตเติล, แตกเพลย์ลิสต์ |
| **Telegram สาธารณะ** | `t.me/channel/post`, `t.me/s/channel/post` | ดึงวิดีโอและอัลบั้มรูปภาพจากโพสต์ช่องสาธารณะพร้อมสตรีมดาวน์โหลด |
| **เว็บฝากไฟล์** | MediaFire, Gofile, Pixeldrain, Google Drive, Google Docs/Sheets/Slides, Dropbox, GitHub Releases / Raw / Repo ZIP | แปลงลิงก์เป็นสตรีมดาวน์โหลดตรงแบบ Zero-Disk Proxy ไม่กินพื้นที่ดิสก์บน Cloud |
| **ลิงก์ไฟล์ตรงและหน้าเว็บทั่วไป** | `.pdf`, `.zip`, `.rar`, `.mp4`, `.mp3`, `.apk`, `.png` และหน้าเว็บที่มีวิดีโอ/ไฟล์แนบ | ตรวจสอบชื่อไฟล์จริง (`Content-Disposition`), ขนาดไฟล์ และสแกนสื่อที่ฝังในหน้าเว็บ |

## ฟีเจอร์หลักของเว็บแอป

- **Batch Queue (คิวหลายลิงก์):** วางหลายบรรทัดพร้อมกัน ส่งเข้าคิวประมวลผลขนาน พร้อมแถบความคืบหน้า ความเร็ว (`MB/s`) และเวลาที่เหลือแบบเรียลไทม์ (Server-Sent Events + Polling Fallback)
- **ทำงานได้ 2 โหมด:**
  - **Cloud Engine Mode:** เชื่อมต่อ FastAPI + `yt-dlp` + `ffmpeg` บน Cloud โหลดได้ครบทุกแพลตฟอร์ม
  - **Direct Client Mode:** ใช้งานได้ทันทีบน GitHub Pages แม้ยังไม่ต่อ Backend สำหรับไฟล์ตรง, Google Drive, Google Docs/Sheets/Slides, Dropbox, Pixeldrain และ GitHub
- **ความปลอดภัยสำหรับ Cloud:**
  - ป้องกัน SSRF (บล็อก IP ภายใน, Loopback, Cloud Metadata)
  - ตั้งค่า `API_ACCESS_KEY` เพื่อล็อกเซิร์ฟเวอร์ไว้ใช้ส่วนตัวได้ (ใช้ตั๋วดาวน์โหลดชั่วคราว ไม่เปิดเผยคีย์ใน URL)
  - รองรับอัปโหลด/วาง `cookies.txt` เฉพาะเซสชัน (ลบไฟล์ชั่วคราวทันทีหลังจบคำขอ)
  - ลบไฟล์ชั่วคราวอัตโนมัติตาม TTL (`JOB_TTL_SECONDS`) เพื่อไม่ให้พื้นที่ฟรีบน Cloud เต็ม
- **UI โหมดสว่างและมืด (Light / Dark Mode):** ปรับแต่งโทน Cobalt คมชัด รองรับหน้าจอมือถือและเดสก์ท็อป พร้อมประวัติการดาวน์โหลดในเครื่องและปุ่มเลิกทำ (Undo)

## วิธี Deploy Cloud Backend ฟรี (เลือกได้ 3 ช่องทาง)

ดูคู่มือละเอียดทีละขั้นตอนได้ที่ [DEPLOY_CLOUD.md](./DEPLOY_CLOUD.md)

### 1. Hugging Face Spaces (แนะนำ — ฟรี 2 vCPU / 16 GB RAM)
1. สร้าง Space ใหม่ที่ https://huggingface.co/new-space เลือก SDK เป็น **Docker (Blank)**
2. นำเข้าโค้ดจาก Repo นี้ (`Dockerfile`, `backend/`, `index.html`, `manifest.json`, `sw.js`, `assets/`)
3. (ไม่บังคับ) เพิ่ม Secret `API_ACCESS_KEY` ใน Settings ของ Space เพื่อล็อกใช้ส่วนตัว
4. เมื่อสถานะเป็น Running นำ URL `https://<user>-<space>.hf.space` ไปกรอกในแท็บ **เชื่อมต่อ Cloud** ของหน้า PWA (หรือเปิด URL นั้นใช้งานหน้าแอปตรงๆ ได้เลย)

### 2. Render.com (คลิกเดียวด้วย `render.yaml`)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/prawitkeng-cmyk/keng-download-web)

### 3. Docker / Railway / VPS
```bash
docker compose up -d --build
```

## การรันทดสอบในเครื่อง (Local Dev)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.app.main:app --host 0.0.0.0 --port 7860 --reload
```
เปิดเบราว์เซอร์ไปที่ `http://localhost:7860`

## ข้อจำกัดที่ควรทราบ

- ระบบรองรับลิงก์สาธารณะและคุกกี้บัญชีของคุณเองสำหรับเนื้อหาที่คุณมีสิทธิ์เข้าถึง
- ไม่ทำการปลดล็อก DRM (เช่น Netflix, Spotify) หรือหลีกเลี่ยง CAPTCHA / Paywall
- โพสต์ Telegram ที่เป็นช่องส่วนตัว (`t.me/c/...`) หรือไฟล์ขนาดใหญ่เกินกว่าที่หน้าเว็บสาธารณะของ Telegram พรีวิวได้ (~20 MB) ไม่สามารถดึงแบบไม่ต้องล็อกอินได้
