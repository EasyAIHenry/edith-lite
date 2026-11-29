# Edith Lite installer for Windows 10/11 (BETA: not yet tested on a real Windows PC).
#   irm https://raw.githubusercontent.com/EasyAIHenry/edith-lite/main/install.ps1 | iex
# What it does: installs ffmpeg and Node with winget if missing, downloads whisper.cpp (official release, checked),
# Edith Lite and the speech model (checked) into %USERPROFILE%\.edith-lite, adds an "edith-lite" command, opens the app.
$ErrorActionPreference = "Stop"
$Repo = "EasyAIHenry/edith-lite"
$Home_ = Join-Path $env:USERPROFILE ".edith-lite"
$Model = "ggml-small.en-q5_1.bin"; $ModelSha = "bfdff4894dcb76bbf647d56263ea2a96645423f1669176f4844a1bf8e478ad30"
$WhisperUrl = "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip"; $WhisperSha = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b"

function Say($m) { Write-Host "> $m" -ForegroundColor Green }
function Sha($f) { (Get-FileHash -Algorithm SHA256 $f).Hash.ToLower() }
function Have($c) { [bool](Get-Command $c -ErrorAction SilentlyContinue) }

Write-Host "`n  Edith Lite: cuts the dead air, pauses and retakes out of your talking videos. Runs on your PC.`n"
if (-not (Have winget)) { throw "winget is missing. Install 'App Installer' from the Microsoft Store, then run this again." }
if (-not (Have ffmpeg)) { Say "Installing ffmpeg…"; winget install --id Gyan.FFmpeg -e --accept-source-agreements --accept-package-agreements }
if (-not (Have node))   { Say "Installing Node…";   winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements }
$env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")

New-Item -ItemType Directory -Force -Path "$Home_\models", "$Home_\whisper", "$Home_\bin" | Out-Null
$tmp = Join-Path $env:TEMP ("edith-lite-" + [guid]::NewGuid()); New-Item -ItemType Directory $tmp | Out-Null

Say "Downloading whisper.cpp (speech to text)…"
Invoke-WebRequest $WhisperUrl -OutFile "$tmp\whisper.zip" -UseBasicParsing
if ((Sha "$tmp\whisper.zip") -ne $WhisperSha) { throw "whisper.cpp download did not match its fingerprint." }
Expand-Archive "$tmp\whisper.zip" -DestinationPath "$Home_\whisper" -Force
$cli = Get-ChildItem "$Home_\whisper" -Recurse -Filter "whisper-cli.exe" | Select-Object -First 1
if (-not $cli) { throw "whisper-cli.exe was not in the download." }

Say "Downloading Edith Lite…"
Invoke-WebRequest "https://github.com/$Repo/archive/refs/heads/main.zip" -OutFile "$tmp\app.zip" -UseBasicParsing
Expand-Archive "$tmp\app.zip" -DestinationPath $tmp -Force
if (Test-Path "$Home_\app") { Remove-Item -Recurse -Force "$Home_\app" }
Move-Item (Get-ChildItem $tmp -Directory | Where-Object Name -like "edith-lite-*" | Select-Object -First 1).FullName "$Home_\app"

$m = "$Home_\models\$Model"
if (-not ((Test-Path $m) -and ((Sha $m) -eq $ModelSha))) {
  Say "Downloading the speech model (190 MB, one time)…"
  Invoke-WebRequest "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$Model" -OutFile "$m.part" -UseBasicParsing
  if ((Sha "$m.part") -ne $ModelSha) { Remove-Item "$m.part"; throw "The model download did not match its fingerprint." }
  Move-Item -Force "$m.part" $m
}

@"
@echo off
set EDITH_WHISPER_BIN=$($cli.FullName)
set EDITH_WHISPER_MODEL=$m
node "$Home_\app\cli.mjs" %*
"@ | Set-Content -Encoding ASCII "$Home_\bin\edith-lite.cmd"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
if ($userPath -notlike "*$Home_\bin*") { [Environment]::SetEnvironmentVariable("Path", "$userPath;$Home_\bin", "User") }
Remove-Item -Recurse -Force $tmp

Say "Done. Open a new terminal and type:  edith-lite"
Say "Your edits are saved in your Videos folder, under Edith Lite."
& "$Home_\bin\edith-lite.cmd"
