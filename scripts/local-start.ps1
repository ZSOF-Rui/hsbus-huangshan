#Requires -Version 5.1
<#
  HSBus local launcher (Windows PowerShell).
  Builds the web app if needed, then starts the production Node server
  (frontend + /api in one process, same-origin, no CORS).

  Usage (from anywhere):
    powershell -ExecutionPolicy Bypass -File scripts\local-start.ps1
    powershell -ExecutionPolicy Bypass -File scripts\local-start.ps1 -Port 8080
    powershell -ExecutionPolicy Bypass -File scripts\local-start.ps1 -Proxy http://127.0.0.1:7890
    powershell -ExecutionPolicy Bypass -File scripts\local-start.ps1 -Rebuild
    powershell -ExecutionPolicy Bypass -File scripts\local-start.ps1 -Install
    powershell -ExecutionPolicy Bypass -File scripts\local-start.ps1 -NoBrowser

  Notes:
    - No -Proxy needed on most networks; 07 Qimen may need the system proxy.
    - For development (hot reload) run two terminals instead:
        pnpm dev:api     (API  :8787)
        pnpm dev:web     (web  :5173)
    - ASCII-only on purpose: PS 5.1 consoles are GBK and mangle UTF-8 script text.
#>
param(
  [int]$Port = 8080,
  [string]$Proxy = $env:HSBUS_HTTP_PROXY,
  [switch]$Rebuild,
  [switch]$Install,
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
Write-Host ""
Write-Host "=== HSBus local launcher ===" -ForegroundColor Cyan
Write-Host ("repo: " + $Root)

function Fail([string]$Message) {
  Write-Host ("[FAIL] " + $Message) -ForegroundColor Red
  exit 1
}

# 1) prerequisites
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Fail "node not found in PATH. Install Node 22.6+ (recommended 24): https://nodejs.org/"
}
$nodeVersion = (& node -v) -replace "^v", ""
$major = [int]($nodeVersion.Split(".")[0])
if ($major -lt 22) {
  Fail ("Node " + $nodeVersion + " is too old. Need >= 22.6 (use Node 24).")
}
Write-Host ("node " + $nodeVersion) -ForegroundColor DarkGray

$pnpm = Get-Command pnpm -ErrorAction SilentlyContinue
if (-not $pnpm) {
  Fail "pnpm not found. Run: npm i -g pnpm@11 --registry=https://registry.npmmirror.com"
}
Write-Host ("pnpm " + (& pnpm -v)) -ForegroundColor DarkGray

# 2) dependency install (first run or -Install)
if ($Install -or -not (Test-Path "node_modules\@hsbus\core")) {
  Write-Host "[STEP] pnpm install ..." -ForegroundColor Cyan
  pnpm install
  if ($LASTEXITCODE -ne 0) { Fail "pnpm install failed (if it mentions ignored build scripts, run: pnpm approve-builds --all, then retry)" }
}

# 3) build frontend (first run, -Rebuild, or when web sources are newer than dist)
$indexHtml = "apps\web\dist\index.html"
$needBuild = $Rebuild -or (-not (Test-Path $indexHtml))
if (-not $needBuild) {
  # stale dist check: any build input newer than dist\index.html means the bundle is out of date.
  # configs and .env files count too -- editing VITE_AMAP_KEY must not leave you serving the old bundle.
  $builtAt = (Get-Item $indexHtml).LastWriteTime
  $sources = @(Get-ChildItem "apps\web\src", "packages\core\src" -Recurse -File -Include *.ts, *.tsx, *.css, *.html -ErrorAction SilentlyContinue)
  $configNames = @(".env", ".env.local", ".env.development", ".env.production", "vite.config.ts", "index.html", "package.json", "tsconfig.json")
  $configs = @(
    foreach ($dir in @("apps\web", "packages\core")) {
      foreach ($name in $configNames) {
        $candidate = Join-Path $dir $name
        if (Test-Path -LiteralPath $candidate) { Get-Item -LiteralPath $candidate -Force }
      }
    }
  )
  $newer = @($sources + $configs | Where-Object { $_.LastWriteTime -gt $builtAt } | Select-Object -First 1)
  if ($newer.Count -gt 0) {
    Write-Host ("[INFO] build input newer than dist (" + $newer[0].Name + "), rebuilding") -ForegroundColor DarkGray
    $needBuild = $true
  }
}
if ($needBuild) {
  Write-Host "[STEP] building web (vite + tsc) ..." -ForegroundColor Cyan
  pnpm build:web
  if ($LASTEXITCODE -ne 0) { Fail "build failed, see output above" }
}
Write-Host "[ OK ] " $indexHtml -ForegroundColor Green

# 4) port preflight: starting a second instance must not die with a raw EADDRINUSE stack
function Test-PortFree([int]$p) {
  try {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Any, $p)
    $listener.Start()
    $listener.Stop()
    return $true
  } catch {
    return $false
  }
}

function Test-PortIsHsBus([int]$p) {
  try {
    $resp = Invoke-WebRequest -Uri ("http://127.0.0.1:" + $p + "/api/health") -UseBasicParsing -TimeoutSec 2
    if ($resp.Content -match "hsbus-api") { return $true }
  } catch { }
  return $false
}

if (-not (Test-PortFree -p $Port)) {
  if (Test-PortIsHsBus -p $Port) {
    Write-Host ("[ OK ] HSBus is already running on port " + $Port + ", not starting a second instance.") -ForegroundColor Green
    Write-Host ("       Just open:  http://localhost:" + $Port) -ForegroundColor Green
    Write-Host "       dist on disk is current, so the running server already serves the new files." -ForegroundColor DarkGray
    Write-Host "       Another port:  -Port 8081    Stop the old one:  press Ctrl+C in its window" -ForegroundColor DarkGray
    if (-not $NoBrowser) { Start-Process ("http://localhost:" + $Port) }
    exit 0
  }
  $alt = 0
  foreach ($candidate in (1..10 | ForEach-Object { $Port + $_ })) {
    if (Test-PortFree -p $candidate) { $alt = $candidate; break }
  }
  if ($alt -eq 0) {
    Fail ("port " + $Port + " and the next 10 are all busy by something that is not HSBus")
  }
  Write-Host ("[WARN] port " + $Port + " is used by another program, using " + $alt + " instead") -ForegroundColor Yellow
  $Port = $alt
}

function Get-LanIPv4 {
  # the "LAN:" hint should be copy-pasteable: prefer the address on the interface holding the default route,
  # because a plain "all IPv4" list on a dev box is mostly VMware/Hyper-V NAT adapters
  $ips = @()
  try {
    $route = @(Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 -ErrorAction Stop |
      Sort-Object RouteMetric, InterfaceMetric |
      Select-Object -First 1)
    if ($route.Count -gt 0) {
      $ips = @(Get-NetIPAddress -AddressFamily IPv4 -InterfaceIndex $route[0].ifIndex -ErrorAction Stop |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' } |
        Select-Object -ExpandProperty IPAddress)
    }
  } catch { }
  if ($ips.Count -eq 0) {
    try {
      $ips = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254*' } |
        Select-Object -ExpandProperty IPAddress)
    } catch { }
  }
  if ($ips.Count -eq 0) {
    try {
      $ips = @([System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
        Where-Object { $_.AddressFamily -eq 'InterNetwork' -and $_.IPAddressToString -notlike '127.*' } |
        Select-Object -ExpandProperty IPAddressToString)
    } catch { }
  }
  return $ips
}

# 5) start server
$env:PORT = [string]$Port
if ([string]::IsNullOrWhiteSpace($Proxy)) {
  Remove-Item Env:HSBUS_HTTP_PROXY -ErrorAction SilentlyContinue
} else {
  $env:HSBUS_HTTP_PROXY = $Proxy
  Write-Host ("[INFO] http proxy for upstream: " + $Proxy + " (only http:// targets)") -ForegroundColor Yellow
}
Write-Host ""
Write-Host ("  Open:  http://localhost:" + $Port) -ForegroundColor Green
$lan = @(Get-LanIPv4)
if ($lan.Count -gt 0) {
  foreach ($ip in ($lan | Select-Object -First 2)) {
    Write-Host ("  LAN:   http://" + $ip + ":" + $Port + "   (allow Node in Windows Firewall)") -ForegroundColor DarkGray
  }
} else {
  Write-Host ("  LAN:   http://<this-pc-ip>:" + $Port) -ForegroundColor DarkGray
}
Write-Host "  API:   /api/health?deep=1 must show 7 live sources ok" -ForegroundColor DarkGray
Write-Host "  Stop:  Ctrl+C" -ForegroundColor DarkGray
Write-Host ""

if (-not $NoBrowser) {
  # the server blocks in the foreground, so poll the port from a background job and open the browser once it answers
  # Out-Null keeps the "Id Name PSJobTypeName ..." job table out of the console
  $url = "http://localhost:" + $Port
  Start-Job -ScriptBlock {
    param($u)
    for ($i = 0; $i -lt 40; $i++) {
      try {
        Invoke-WebRequest -Uri ($u + "/api/health") -UseBasicParsing -TimeoutSec 2 | Out-Null
        Start-Process $u
        return
      } catch { Start-Sleep -Milliseconds 500 }
    }
  } -ArgumentList $url | Out-Null
}

node apps\worker\scripts\server.ts
$code = $LASTEXITCODE
if ($code -ne 0) { Write-Host ("[FAIL] server exited with " + $code) -ForegroundColor Red }
exit $code
