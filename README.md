# KengDown — เว็บแอปดาวน์โหลด YouTube เป็น MP4 / MP3 (PWA + Cloud Engine)

เว็บแอปเฉพาะทางสำหรับดาวน์โหลดวิดีโอ **YouTube** เป็นไฟล์ **MP4 ความละเอียดสูง** และแยกเสียง **MP3** รองรับการติดตั้งเป็น **PWA (Progressive Web App)** บนมือถือและคอมพิวเตอร์ พร้อม **Web Share Target API** (กดแชร์ลิงก์จากแอป YouTube บนมือถือเข้ามาดาวน์โหลดได้โดยตรง)

- **หน้าเว็บแอป (GitHub Pages PWA):** `https://prawitkeng-cmyk.github.io/keng-download-web/`
- **สถาปัตยกรรม:** Frontend PWA บน GitHub Pages + Cloud Backend (`FastAPI + yt-dlp + ffmpeg + Docker`) บน Render / Railway / VPS

## ความสามารถหลัก

- **รองรับเฉพาะลิงก์ YouTube:** วิดีโอปกติ (`youtube.com/watch?v=...`, `youtu.be/...`), YouTube Shorts, YouTube Music, Live และเพลย์ลิสต์
- **ดาวน์โหลดวิดีโอ MP4:** เลือกความละเอียด 4K UHD / 2K QHD / 1080p Full HD / 720p HD / 480p / 360p รวมภาพและเสียงอัตโนมัติด้วย `ffmpeg` พร้อมตัวเลือกฝังซับไตเติล
- **แยกเสียง MP3:** เลือกบิตเรตได้ 3 ระดับ — **320 kbps** (สูงสุด), **192 kbps** (มาตรฐาน), **128 kbps** (ไฟล์เบา)
- **คิวหลายลิงก์ (Batch Queue):** วางลิงก์ YouTube หลายบรรทัดพร้อมกัน แสดงความคืบหน้า ความเร็ว (`MB/s`) และเวลาที่เหลือแบบเรียลไทม์ผ่าน SSE
- **โหมดสว่าง / มืด (Light / Dark Mode)** + ประวัติการดาวน์โหลด (กรอง MP4 / MP3 พร้อมปุ่มเลิกทำ Undo)
- **ปลอดภัยบน Cloud:** ตรวจสอบเฉพาะโดเมน YouTube + ป้องกัน SSRF + ตั้ง `API_ACCESS_KEY` ล็อกใช้ส่วนตัวได้ + รองรับ `cookies.txt` แบบชั่วคราวต่อคำขอ + ลบไฟล์ชั่วคราวอัตโนมัติตาม TTL

## วิธี Deploy Cloud Backend ฟรี (คลิกเดียว)

### 1. Render.com Blueprint (แนะนำ — โซน Singapore)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/prawitkeng-cmyk/keng-download-web)

ดูรายละเอียดทั้งหมดใน [DEPLOY_CLOUD.md](./DEPLOY_CLOUD.md)

### 2. Docker Compose / Railway / VPS
```bash
docker compose up -d --build
```

## รันทดสอบในเครื่อง (Local Dev)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r backend/requirements.txt
uvicorn backend.app.main:app --host 0.0.0.0 --port 7860 --reload
```
เปิดเบราว์เซอร์ไปที่ `http://localhost:7860`
