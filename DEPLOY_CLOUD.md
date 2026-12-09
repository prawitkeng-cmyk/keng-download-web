# คู่มือ Deploy KengDown (YouTube MP4 / MP3) ขึ้น Cloud

KengDown ประกอบด้วย 2 ส่วนที่ทำงานร่วมกัน:
1. **หน้าเว็บแอป PWA (Frontend)** บน GitHub Pages: `https://prawitkeng-cmyk.github.io/keng-download-web/`
2. **เซิร์ฟเวอร์เอนจิน (Backend Docker)** ที่มี `FastAPI + yt-dlp + ffmpeg + Node.js` สำหรับดาวน์โหลด YouTube เป็นไฟล์ **MP4** และ **MP3**

> คอนเทนเนอร์ Cloud Backend เสิร์ฟทั้ง API (`/api/*`) และหน้าเว็บ PWA (`/`) ในตัวเดียวกัน สามารถเปิดใช้งานจาก GitHub Pages หรือจาก URL ของ Cloud Backend ตรงๆ ก็ได้

---

## ช่องทางที่ 1: Render.com Blueprint (แนะนำ — คลิกเดียว ฟรี)

โปรเจกต์เตรียมไฟล์ `render.yaml` (โซน Singapore ใกล้ไทย) ไว้พร้อมแล้ว:

1. เปิดลิงก์ Blueprint 1 คลิก:
   `https://render.com/deploy?repo=https://github.com/prawitkeng-cmyk/keng-download-web`
2. ล็อกอินด้วยบัญชี GitHub แล้วกดสร้าง Blueprint
3. กรอกค่า `API_ACCESS_KEY` (ถ้าต้องการล็อกไว้ใช้ส่วนตัว หรือเว้นว่างก็ได้) แล้วกด **Apply**
4. รอ Build Docker ประมาณ 2–3 นาที จะได้ URL เช่น `https://keng-download-engine.onrender.com`
5. เปิดหน้า PWA `https://prawitkeng-cmyk.github.io/keng-download-web/` -> แท็บ **Cloud** -> วาง URL แล้วกด **บันทึกและทดสอบการเชื่อมต่อ**

> **หมายเหตุ Render Free Tier:** เซิร์ฟเวอร์ฟรีจะเข้าโหมดพักเมื่อไม่ได้ใช้งาน 15 นาที และจะตื่นอัตโนมัติใน ~30–50 วินาทีเมื่อกดใช้งานครั้งแรก

---

## ช่องทางที่ 2: Railway / Koyeb / VPS / Docker Compose

### Railway
1. ไปที่ https://railway.app -> **New Project** -> **Deploy from GitHub repo**
2. เลือก `prawitkeng-cmyk/keng-download-web` (ระบบอ่าน `Dockerfile` และ `railway.json` อัตโนมัติ)
3. ไปที่ **Settings -> Networking -> Generate Domain** เพื่อรับลิงก์ HTTPS

### VPS หรือเครื่องคอมพ์ด้วย Docker Compose
```bash
git clone https://github.com/prawitkeng-cmyk/keng-download-web.git
cd keng-download-web
API_ACCESS_KEY="รหัสลับของคุณ" docker compose up -d --build
```

---

## ลิงก์ลัดตั้งค่าอัตโนมัติสำหรับมือถือ

เมื่อ Deploy Cloud Backend เสร็จแล้ว เปิดลิงก์นี้บนมือถือครั้งเดียวเพื่อให้แอปจำ Cloud URL อัตโนมัติ:
```text
https://prawitkeng-cmyk.github.io/keng-download-web/?api=https://YOUR-CLOUD-BACKEND-URL
```
แล้วกด **ติดตั้งแอป** เพื่อเพิ่มไอคอนลงหน้าจอหลัก และกดแชร์วิดีโอจากแอป YouTube เข้ามาดาวน์โหลด MP4 / MP3 ได้ทันที
