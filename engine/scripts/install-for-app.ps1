# Installs the engine where the desktop app looks for it, so a release build works with
# nothing to configure: %LOCALAPPDATA%\dev.musicencoder.app\engine.
#
#   powershell -ExecutionPolicy Bypass -File engine\scripts\install-for-app.ps1 [-Cpu]
#
# The installed app sets the engine up by itself on first launch (app/src-tauri/src/setup.rs);
# this script is for developers who build the app and want to skip that step.
# -Cpu installs the CPU-only build of PyTorch (no NVIDIA card) instead of the CUDA one.
#
# It needs uv (https://docs.astral.sh/uv/). It installs exactly the versions in uv.lock,
# without the test tools, as a copy rather than a link to this checkout, so the app keeps
# working if the checkout moves. Running it again updates the install in place.
# Remove the folder to uninstall.
param(
    [string]$Target = (Join-Path $env:LOCALAPPDATA "dev.musicencoder.app\engine"),
    [switch]$Cpu
)
$ErrorActionPreference = "Stop"

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Write-Error "uv is not installed. Get it from https://docs.astral.sh/uv/ and run this again."
}

$engineDir = Split-Path -Parent $PSScriptRoot
$previous = $env:UV_PROJECT_ENVIRONMENT
$env:UV_PROJECT_ENVIRONMENT = $Target
try {
    Push-Location $engineDir
    Write-Host "Installing the engine into $Target"
    $torch = if ($Cpu) { "cpu" } else { "cuda" }
    uv sync --frozen --no-default-groups --group $torch --no-editable
    if ($LASTEXITCODE -ne 0) { throw "uv sync failed (exit $LASTEXITCODE)." }
} finally {
    Pop-Location
    $env:UV_PROJECT_ENVIRONMENT = $previous
}

$exe = Join-Path $Target "Scripts\music-encoder-engine.exe"
& $exe version --json
if ($LASTEXITCODE -ne 0) { throw "The installed engine did not start: $exe" }
Write-Host ""
Write-Host "Done. The app finds the engine at $exe"
Write-Host "(Settings shows where the engine comes from.)"
