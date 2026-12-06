# KengDown Cloud Container (Compatible with Hugging Face Spaces, Render, Railway, Koyeb, Fly.io)
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=7860 \
    HOME=/home/user \
    DOWNLOAD_DIR=/tmp/kengdown_jobs

# Install ffmpeg + Node.js runtime (needed by yt-dlp for modern YouTube JS extraction)
RUN apt-get update && apt-get install -y --no-install-recommends \
        ffmpeg \
        nodejs \
        ca-certificates \
        curl \
    && rm -rf /var/lib/apt/lists/*

# Non-root user UID 1000 (required by Hugging Face Spaces and cloud security best practices)
RUN useradd -m -u 1000 user
WORKDIR /app

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --upgrade pip && pip install -r backend/requirements.txt

# Copy backend + PWA frontend assets (same container serves both API and PWA!)
COPY backend ./backend
COPY index.html manifest.json sw.js ./
COPY assets ./assets

RUN mkdir -p /tmp/kengdown_jobs && chown -R user:user /app /tmp/kengdown_jobs
USER user

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["sh", "-c", "uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT:-7860} --proxy-headers --forwarded-allow-ips='*'"]
