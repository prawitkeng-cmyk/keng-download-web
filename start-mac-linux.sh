#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "=================================================="
echo "  KengDown - YouTube MP4 / MP3 Local Server"
echo "=================================================="

if ! command -v python3 >/dev/null 2>&1; then
  echo "[ERROR] python3 not found. Please install Python 3.11+."
  exit 1
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "[WARNING] ffmpeg not found. Install it for 1080p/4K MP4 and MP3:"
  echo "  macOS:  brew install ffmpeg"
  echo "  Ubuntu: sudo apt install ffmpeg"
fi

if [ ! -x ".venv/bin/python" ]; then
  echo "[1/2] Creating Python virtual environment..."
  python3 -m venv .venv
fi

echo "[2/2] Checking/updating dependencies (FastAPI + latest yt-dlp)..."
.venv/bin/pip install --upgrade --quiet -r backend/requirements.txt

echo ""
echo "Starting KengDown server on http://localhost:7860"
echo "Press Ctrl+C to stop."
echo ""
exec .venv/bin/uvicorn backend.app.main:app --host 0.0.0.0 --port 7860
