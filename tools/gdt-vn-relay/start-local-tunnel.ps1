param(
  [int]$Port = 8787,
  [string]$Secret = $env:GDT_PROXY_SECRET
)

$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($Secret)) {
  # Tạo secret ngẫu nhiên 32 ký tự hex nếu chưa truyền vào
  $bytes = New-Object byte[] 16
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $Secret = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverPath = Join-Path $scriptDir 'server.mjs'

$cloudflaredExe = (Get-Command cloudflared -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)
if (-not $cloudflaredExe) {
  $defaultPath = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
  if (Test-Path $defaultPath) { $cloudflaredExe = $defaultPath }
}
if (-not $cloudflaredExe) {
  throw "Không tìm thấy cloudflared. Cài nhanh bằng: winget install --id Cloudflare.cloudflared -e"
}

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  GDT VN Relay + Cloudflare Quick Tunnel (Test Local)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  PORT            : $Port"
Write-Host "  GDT_PROXY_SECRET: $Secret" -ForegroundColor Yellow
Write-Host "  (Dán 2 giá trị GDT_PROXY_URL & GDT_PROXY_SECRET vào Supabase Secrets)" -ForegroundColor Gray
Write-Host "============================================================" -ForegroundColor Cyan

$env:PORT = "$Port"
$env:GDT_PROXY_SECRET = $Secret

$relayProc = Start-Process -FilePath 'node' -ArgumentList @($serverPath) -NoNewWindow -PassThru
try {
  Start-Sleep -Seconds 1
  & $cloudflaredExe tunnel --url "http://127.0.0.1:$Port"
} finally {
  if ($relayProc -and -not $relayProc.HasExited) {
    Stop-Process -Id $relayProc.Id -Force -ErrorAction SilentlyContinue
  }
}
