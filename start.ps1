$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

$VenvPython = Join-Path $Root ".venv\Scripts\python.exe"
if (-not (Test-Path $VenvPython)) {
    Write-Host "[CellGemma Studio] Creating virtual environment..." -ForegroundColor Cyan
    uv venv
    if ($LASTEXITCODE -ne 0) { throw "Failed to create .venv with uv" }
    & $VenvPython -m ensurepip --upgrade | Out-Null
    uv pip install --python $VenvPython -e .
    if ($LASTEXITCODE -ne 0) { throw "Failed to install dependencies" }
}

Write-Host "[CellGemma Studio] Checking local Ollama server (http://127.0.0.1:11434)..." -ForegroundColor Cyan
try {
    $resp = Invoke-RestMethod -Uri "http://127.0.0.1:11434/api/tags" -Method Get -TimeoutSec 3
    $models = ($resp.models | ForEach-Object { $_.name }) -join ", "
    Write-Host "[CellGemma Studio] Ollama online. Models: $models" -ForegroundColor Green
} catch {
    Write-Warning "Ollama not reachable at http://127.0.0.1:11434. Start Ollama or configure llama-server in Settings."
}

$BindHost = if ($env:CELLGEMMA_HOST) { $env:CELLGEMMA_HOST } else { "0.0.0.0" }
$Port = if ($env:CELLGEMMA_PORT) { $env:CELLGEMMA_PORT } else { "8765" }
$LocalUrl = "http://127.0.0.1:$Port"
$LanIPs = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object {
        $_.IPAddress -notlike "127.*" -and
        $_.IPAddress -notlike "169.254.*" -and
        $_.InterfaceAlias -notlike "vEthernet*"
    } |
    Select-Object -ExpandProperty IPAddress -Unique

Write-Host ""
Write-Host "  CellGemma Studio (Local):   $LocalUrl" -ForegroundColor Green
if ($BindHost -eq "0.0.0.0" -and $LanIPs) {
    foreach ($ip in $LanIPs) {
        Write-Host "  CellGemma Studio (Network): http://${ip}:$Port" -ForegroundColor Cyan
    }
}
Write-Host "  Press Ctrl+C to stop." -ForegroundColor DarkGray
Write-Host ""

# Uvicorn writes INFO logs to stderr; prevent PowerShell 5.1 ErrorActionPreference=Stop from treating log lines as NativeCommandError.
$ErrorActionPreference = "Continue"
& $VenvPython -m uvicorn backend.main:app --host $BindHost --port $Port
