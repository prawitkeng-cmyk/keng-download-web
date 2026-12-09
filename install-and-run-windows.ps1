# KengDown - One-Command Windows Setup & Launcher (YouTube MP4 / MP3)
# Installs Python 3.12, ffmpeg, Node.js (if missing), downloads KengDown,
# creates a Desktop shortcut, and launches http://localhost:7860 automatically.

$ErrorActionPreference = "Stop"

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  KengDown - YouTube MP4 / MP3 Auto-Installer (Windows)" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host ""

function Refresh-EnvPath {
    $machine = [System.Environment]::GetEnvironmentVariable("Path", "Machine")
    $user = [System.Environment]::GetEnvironmentVariable("Path", "User")
    $combined = @($machine, $user) | Where-Object { $_ }
    $env:Path = ($combined -join ";")

    # Add common winget / Python / ffmpeg paths for the current session
    $extraDirs = @(
        "$env:LOCALAPPDATA\Programs\Python\Python312",
        "$env:LOCALAPPDATA\Programs\Python\Python312\Scripts",
        "$env:LOCALAPPDATA\Programs\Python\Python313",
        "$env:LOCALAPPDATA\Programs\Python\Python313\Scripts",
        "$env:ProgramFiles\nodejs",
        "$env:LOCALAPPDATA\Microsoft\WinGet\Links"
    )
    $wingetFfmpeg = Get-ChildItem -Path "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Filter "ffmpeg.exe" -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($wingetFfmpeg) {
        $extraDirs += $wingetFfmpeg.DirectoryName
    }
    foreach ($d in $extraDirs) {
        if ((Test-Path $d) -and ($env:Path -notlike "*$d*")) {
            $env:Path = "$d;$env:Path"
        }
    }
}

function Find-Python {
    Refresh-EnvPath
    $pyCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pyCmd -and ($pyCmd.Source -notlike "*WindowsApps*")) {
        return $pyCmd.Source
    }
    $pyLauncher = Get-Command py -ErrorAction SilentlyContinue
    if ($pyLauncher) {
        try {
            $resolved = & py -3 -c "import sys; print(sys.executable)" 2>$null
            if ($resolved -and (Test-Path $resolved.Trim())) {
                return $resolved.Trim()
            }
        } catch {}
    }
    return $null
}

function Ensure-WingetPackage {
    param(
        [string]$Label,
        [string]$PackageId
    )
    $winget = Get-Command winget -ErrorAction SilentlyContinue
    if (-not $winget) {
        throw "winget not found. Please install $Label manually and re-run."
    }
    Write-Host "[Install] Installing $Label via winget ($PackageId)..." -ForegroundColor Yellow
    & winget install -e --id $PackageId --accept-package-agreements --accept-source-agreements --silent
    Refresh-EnvPath
}

# 1. Ensure Python 3.12+
$pythonExe = Find-Python
if (-not $pythonExe) {
    Ensure-WingetPackage -Label "Python 3.12" -PackageId "Python.Python.3.12"
    $pythonExe = Find-Python
    if (-not $pythonExe) {
        throw "Python was installed, but not yet visible in PATH. Please close and reopen PowerShell and run this command again."
    }
}
Write-Host "[OK] Python: $pythonExe" -ForegroundColor Green

# 2. Ensure ffmpeg (required for 1080p/4K MP4 merge & MP3 conversion)
Refresh-EnvPath
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Ensure-WingetPackage -Label "FFmpeg" -PackageId "Gyan.FFmpeg"
}
if (Get-Command ffmpeg -ErrorAction SilentlyContinue) {
    Write-Host "[OK] FFmpeg: $((Get-Command ffmpeg).Source)" -ForegroundColor Green
} else {
    Write-Host "[WARN] FFmpeg installed but may need a terminal restart to appear in PATH." -ForegroundColor Yellow
}

# 3. Ensure Node.js LTS (used by yt-dlp for modern YouTube JS extraction)
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Ensure-WingetPackage -Label "Node.js LTS" -PackageId "OpenJS.NodeJS.LTS"
}
if (Get-Command node -ErrorAction SilentlyContinue) {
    Write-Host "[OK] Node.js: $((Get-Command node).Source)" -ForegroundColor Green
}

# 4. Download / update KengDown into %USERPROFILE%\KengDown
$installDir = Join-Path $env:USERPROFILE "KengDown"
$zipPath = Join-Path $env:TEMP "keng-download-web-main.zip"
$extractDir = Join-Path $env:TEMP "keng-download-web-extract"

Write-Host ""
Write-Host "[Download] Fetching latest KengDown from GitHub..." -ForegroundColor Cyan
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri "https://github.com/prawitkeng-cmyk/keng-download-web/archive/refs/heads/main.zip" -OutFile $zipPath -UseBasicParsing

if (Test-Path $extractDir) {
    Remove-Item -Path $extractDir -Recurse -Force
}
Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force

$extractedRoot = Join-Path $extractDir "keng-download-web-main"
if (-not (Test-Path $installDir)) {
    New-Item -ItemType Directory -Path $installDir | Out-Null
}

# Copy updated source files without wiping existing .venv
Get-ChildItem -Path $extractedRoot -Force | ForEach-Object {
    $dest = Join-Path $installDir $_.Name
    if (Test-Path $dest) {
        Remove-Item -Path $dest -Recurse -Force
    }
    Copy-Item -Path $_.FullName -Destination $dest -Recurse -Force
}

Remove-Item -Path $zipPath -Force -ErrorAction SilentlyContinue
Remove-Item -Path $extractDir -Recurse -Force -ErrorAction SilentlyContinue
Write-Host "[OK] Installed to: $installDir" -ForegroundColor Green

# 5. Setup Python venv & install FastAPI + latest yt-dlp
$venvPython = Join-Path $installDir ".venv\Scripts\python.exe"
$venvUvicorn = Join-Path $installDir ".venv\Scripts\uvicorn.exe"

if (-not (Test-Path $venvPython)) {
    Write-Host "[Setup] Creating Python virtual environment..." -ForegroundColor Cyan
    & $pythonExe -m venv (Join-Path $installDir ".venv")
}

Write-Host "[Setup] Installing / updating FastAPI and latest yt-dlp..." -ForegroundColor Cyan
& $venvPython -m pip install --upgrade --quiet pip
& $venvPython -m pip install --upgrade --quiet -r (Join-Path $installDir "backend\requirements.txt")

# 6. Create Desktop shortcut for 1-click future launch
try {
    $desktopDir = [Environment]::GetFolderPath("Desktop")
    $shortcutPath = Join-Path $desktopDir "KengDown.lnk"
    $wsh = New-Object -ComObject WScript.Shell
    $sc = $wsh.CreateShortcut($shortcutPath)
    $sc.TargetPath = Join-Path $installDir "start-windows.bat"
    $sc.WorkingDirectory = $installDir
    $sc.Description = "KengDown YouTube MP4 / MP3 Downloader"
    $sc.Save()
    Write-Host "[OK] Created Desktop shortcut: KengDown" -ForegroundColor Green
} catch {
    Write-Host "[WARN] Could not create Desktop shortcut (you can run $installDir\start-windows.bat directly)." -ForegroundColor Yellow
}

# 7. Detect Wi-Fi LAN IP for mobile access on same network
$lanIp = $null
try {
    $lanIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object {
            $_.IPAddress -notlike "127.*" -and
            $_.IPAddress -notlike "169.254.*" -and
            $_.InterfaceAlias -notlike "*Loopback*" -and
            $_.InterfaceAlias -notlike "*vEthernet*"
        } |
        Select-Object -First 1 -ExpandProperty IPAddress)
} catch {}

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Green
Write-Host "  KengDown is READY and starting on port 7860!" -ForegroundColor Green
Write-Host "  - On this PC:     http://localhost:7860" -ForegroundColor White
if ($lanIp) {
    Write-Host "  - On your Phone:  http://${lanIp}:7860  (same Wi-Fi)" -ForegroundColor White
}
Write-Host "  - Keep this window open while downloading (Ctrl+C to stop)" -ForegroundColor Gray
Write-Host "==========================================================" -ForegroundColor Green
Write-Host ""

Set-Location $installDir
Start-Process "http://localhost:7860"
& $venvUvicorn backend.app.main:app --host 0.0.0.0 --port 7860
