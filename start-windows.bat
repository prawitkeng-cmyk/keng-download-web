@echo off
setlocal
cd /d "%~dp0"

echo ==================================================
echo   KengDown - YouTube MP4 / MP3 Local Server
echo ==================================================
echo.

where py >nul 2>nul
if %errorlevel%==0 (
    set "PY_CMD=py -3"
) else (
    where python >nul 2>nul
    if %errorlevel%==0 (
        set "PY_CMD=python"
    ) else (
        echo [ERROR] Python 3 not found.
        echo Please install Python 3.11+ from https://www.python.org/downloads/
        echo Make sure to check "Add python.exe to PATH" during installation.
        pause
        exit /b 1
    )
)

where ffmpeg >nul 2>nul
if not %errorlevel%==0 (
    echo [WARNING] ffmpeg not found in PATH.
    echo For 1080p/4K MP4 merging and MP3 conversion, install ffmpeg by running:
    echo   winget install -e --id Gyan.FFmpeg
    echo Then reopen this script.
    echo.
)

if not exist ".venv\Scripts\python.exe" (
    echo [1/2] Creating Python virtual environment...
    %PY_CMD% -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create virtual environment.
        pause
        exit /b 1
    )
)

echo [2/2] Checking/updating dependencies (FastAPI + latest yt-dlp)...
".venv\Scripts\python.exe" -m pip install --upgrade --quiet -r backend\requirements.txt
if errorlevel 1 (
    echo [ERROR] Failed to install Python dependencies.
    pause
    exit /b 1
)

echo.
echo Starting KengDown server on port 7860...
echo   - Open on this PC:  http://localhost:7860
echo   - Open on Mobile (same Wi-Fi): http://YOUR_PC_IP:7860
echo   - Press Ctrl+C in this window to stop the server.
echo.

start "" "http://localhost:7860"
".venv\Scripts\uvicorn.exe" backend.app.main:app --host 0.0.0.0 --port 7860
pause
