# คู่มือ Deploy KengDown ขึ้น Cloud ฟรี 100%

KengDown ออกแบบให้ทำงานร่วมกันระหว่าง:
1. **หน้าเว็บ PWA (Frontend)** บน GitHub Pages: `https://prawitkeng-cmyk.github.io/keng-download-web/`
2. **เซิร์ฟเวอร์เอนจิน (Backend Docker)** ที่มี `FastAPI + yt-dlp + ffmpeg + Node.js` บน Cloud

> **เคล็ดลับ:** คอนเทนเนอร์ Cloud Backend เสิร์ฟทั้ง API (`/api/*`) และหน้าเว็บ PWA (`/`) ในตัวเดียวกัน คุณสามารถใช้งานได้ทั้งจาก **GitHub Pages (เชื่อมต่อไปยัง Cloud URL)** หรือเปิดใช้งานตรงๆ จาก **URL ของ Cloud Backend** เลยก็ได้

---

## ช่องทางที่ 1: Hugging Face Spaces (แนะนำมากที่สุด — ฟรี 2 vCPU / RAM 16 GB)

Hugging Face Spaces ให้สเปกฟรีแรงที่สุดและมี RAM เหลือเฟือสำหรับการรวมวิดีโอ 1080p/4K ด้วย `ffmpeg`

### ขั้นตอนการติดตั้ง
1. ไปที่ https://huggingface.co/new-space แล้วล็อกอิน
2. ตั้งชื่อ Space เช่น `keng-download-engine`
3. เลือก:
   - **Space SDK:** `Docker` -> เลือก Template เป็น `Blank`
   - **Hardware:** `CPU basic · 2 vCPU · 16 GB · FREE`
   - **Visibility:** เลือก `Public` (เพื่อให้ PWA บน GitHub Pages เรียก API ได้โดยไม่ต้องใช้ HF Token) — แล้วค่อยตั้ง `API_ACCESS_KEY` ไว้ล็อกใช้ส่วนตัวแทน
4. กด **Create Space**
5. อัปโหลดหรือเชื่อมต่อโค้ดจาก GitHub Repo `prawitkeng-cmyk/keng-download-web`:
   ```bash
   git clone https://github.com/prawitkeng-cmyk/keng-download-web.git
   cd keng-download-web
   git remote add hf https://huggingface.co/spaces/<YOUR_HF_USERNAME>/<YOUR_SPACE_NAME>
   git push hf main
   ```
   *(อย่าลืมเพิ่มหัว YAML สำหรับ Hugging Face ใน `README.md` บน Space หรือตั้ง `app_port: 7860` — `Dockerfile` ของโปรเจกต์ตั้ง `PORT=7860` เป็นค่าเริ่มต้นไว้ตรงกับ Hugging Face Spaces แล้ว)*
6. **(แนะนำเพื่อความเป็นส่วนตัว)** ไปที่ **Settings -> Variables and secrets -> New secret**:
   - Name: `API_ACCESS_KEY`
   - Value: ตั้งรหัสลับของคุณเอง เช่น `keng-secret-2026`
7. รอ Build ประมาณ 2–3 นาที เมื่อขึ้นสถานะ **Running**:
   - นำ URL ของ Space เช่น `https://<user>-keng-download-engine.hf.space`
   - เปิดหน้า PWA `https://prawitkeng-cmyk.github.io/keng-download-web/` -> แท็บ **เชื่อมต่อ Cloud**
   - วาง URL และ `API_ACCESS_KEY` แล้วกด **บันทึกและทดสอบการเชื่อมต่อ**

---

## ช่องทางที่ 2: Render.com Blueprint (คลิกเดียวเชื่อมจาก GitHub อัตโนมัติ)

โปรเจกต์นี้เตรียมไฟล์ `render.yaml` (โซน Singapore ใกล้ไทย) ไว้เรียบร้อยแล้ว

1. เปิดลิงก์ Blueprint 1 คลิก:
   `https://render.com/deploy?repo=https://github.com/prawitkeng-cmyk/keng-download-web`
2. ล็อกอินด้วยบัญชี GitHub แล้วตั้งชื่อ Blueprint
3. กรอกค่า `API_ACCESS_KEY` (หรือเว้นว่างหากไม่ต้องการล็อก) แล้วกด **Apply**
4. รอ Build Docker เสร็จ จะได้ URL เช่น `https://keng-download-engine.onrender.com`
5. นำ URL ไปใส่ในแท็บ **เชื่อมต่อ Cloud** ของหน้า PWA

> **หมายเหตุ Render Free Tier:** เซิร์ฟเวอร์ฟรีของ Render จะเข้าโหมดหลับ (Sleep) เมื่อไม่มีการใช้งาน 15 นาที และจะตื่นขึ้นอัตโนมัติภายใน ~30–50 วินาทีเมื่อกดทดสอบการเชื่อมต่อหรือเปิดใช้งานครั้งแรก

---

## ช่องทางที่ 3: Railway / Koyeb / VPS ส่วนตัว

### Railway
1. ไปที่ https://railway.app -> **New Project** -> **Deploy from GitHub repo**
2. เลือก `prawitkeng-cmyk/keng-download-web` (ระบบอ่าน `Dockerfile` และ `railway.json` อัตโนมัติ)
3. ไปที่ **Settings -> Networking -> Generate Domain** เพื่อรับ URL HTTPS

### VPS / Docker Compose
```bash
git clone https://github.com/prawitkeng-cmyk/keng-download-web.git
cd keng-download-web
API_ACCESS_KEY="รหัสลับของคุณ" docker compose up -d --build
```

---

## ตัวแปรสภาพแวดล้อม (Environment Variables) ที่รองรับ

| ตัวแปร | ค่าเริ่มต้น | คำอธิบาย |
| :--- | :--- | :--- |
| `PORT` | `7860` | พอร์ตของเซิร์ฟเวอร์ (Cloud Inject ให้อัตโนมัติ) |
| `API_ACCESS_KEY` | *(ว่าง)* | ถ้าระบุ จะบังคับส่ง `X-API-Key` ทุกคำขอ API เพื่อใช้ส่วนตัว |
| `CORS_ORIGINS` | `*` | โดเมนที่อนุญาตให้เรียก API (เช่น `https://prawitkeng-cmyk.github.io`) |
| `JOB_TTL_SECONDS` | `1800` | เวลาเก็บไฟล์ชั่วคราวก่อนลบทิ้งอัตโนมัติ (วินาที) |
| `MAX_CONCURRENT_JOBS` | `3` | จำนวนงาน `yt-dlp` ที่รันพร้อมกันสูงสุด |
| `MAX_PLAYLIST_ITEMS` | `50` | จำนวนรายการสูงสุดเมื่อแตกเพลย์ลิสต์ |

---

## ลิงก์ลัดตั้งค่าอัตโนมัติสำหรับมือถือ

เมื่อคุณ Deploy Cloud Backend เสร็จแล้ว สามารถส่งลิงก์นี้ให้มือถือหรือเครื่องอื่นเปิดครั้งเดียวเพื่อจำค่า Cloud URL อัตโนมัติ:
```text
https://prawitkeng-cmyk.github.io/keng-download-web/?api=https://YOUR-CLOUD-BACKEND-URL
```
แล้วกดปุ่ม **ติดตั้งแอป** บนหน้าเว็บเพื่อติดตั้งเป็นไอคอน PWA บนหน้าจอมือถือได้เลย
