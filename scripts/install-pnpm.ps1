#Requires -Version 5.1
<#
  Install pnpm into a custom directory (default D:\pnpm) on Windows.

  Usage (PowerShell):
    powershell -ExecutionPolicy Bypass -File scripts\install-pnpm.ps1
    powershell -ExecutionPolicy Bypass -File scripts\install-pnpm.ps1 -Dir "D:\pnpm" -Version 11
    powershell -ExecutionPolicy Bypass -File scripts\install-pnpm.ps1 -Method standalone
    powershell -ExecutionPolicy Bypass -File scripts\install-pnpm.ps1 -DryRun      # only print commands

  Two methods:
    npm        (default) uses the npm that ships with Node, installs from npmmirror.
                          Fast and reliable in mainland China; requires Node/npm.
    standalone downloads the official pnpm standalone build (no npm needed).
                          Uses https://get.pnpm.io/install.ps1 and honors PNPM_HOME=$Dir.
                          Needs access to get.pnpm.io + GitHub releases (may be slow in China).

  What it changes:
    - files under $Dir (default D:\pnpm)
    - user environment variable PNPM_HOME=$Dir (global packages of pnpm also stay there)
    - user PATH: prepends $Dir (skip with -NoPath)
  It does NOT touch npm's global prefix (so your other `npm i -g` tools are unaffected).

  After install: close and reopen PowerShell, then `pnpm -v`.
  ASCII-only on purpose: PS 5.1 consoles are GBK and mangle UTF-8 script text.
#>
param(
  [string]$Dir = "D:\pnpm",
  [string]$Version = "11",
  [ValidateSet("npm", "standalone")]
  [string]$Method = "npm",
  [string]$Registry = "https://registry.npmmirror.com",
  [switch]$NoPath,
  [switch]$Force,
  [switch]$FixExecutionPolicy,
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

function Info([string]$Message) { Write-Host ("[INFO] " + $Message) -ForegroundColor DarkGray }
function Step([string]$Message) { Write-Host ("[STEP] " + $Message) -ForegroundColor Cyan }
function Fail([string]$Message) {
  Write-Host ("[FAIL] " + $Message) -ForegroundColor Red
  exit 1
}
function Ok([string]$Message) { Write-Host ("[ OK ] " + $Message) -ForegroundColor Green }

# --- resolve target directory -------------------------------------------------
$Dir = [System.IO.Path]::GetFullPath($Dir)
$parent = Split-Path -Parent $Dir
if (-not (Test-Path $parent)) {
  Fail ("parent directory does not exist: " + $parent + "  (create the drive/folder first, e.g. md D:\)")
}
Info ("install dir : " + $Dir)
Info ("method      : " + $Method)

if ((Test-Path $Dir) -and (Get-ChildItem $Dir -Force -ErrorAction SilentlyContinue | Select-Object -First 1)) {
  if (-not $Force) {
    Fail ("directory is not empty: " + $Dir + "  (use a new directory, or add -Force to overwrite pnpm files)")
  }
  Info "directory not empty -> -Force given, removing it first"
  if (-not $DryRun) { Remove-Item $Dir -Recurse -Force }
}

if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $Dir | Out-Null }

# --- helpers ------------------------------------------------------------------
function Test-Command([string]$Name) {
  return [bool](Get-Command $Name -ErrorAction SilentlyContinue)
}

function Set-UserEnv([string]$Name, [string]$Value) {
  if ($DryRun) {
    Info ("[DryRun] set user env " + $Name + " = " + $Value)
    return
  }
  [Environment]::SetEnvironmentVariable($Name, $Value, "User")
  Set-Item -Path ("Env:" + $Name) -Value $Value
  Ok ($Name + " = " + $Value)
}

function Add-UserPath([string]$Entry) {
  if ($DryRun) {
    Info ("[DryRun] prepend user PATH with " + $Entry)
    return
  }
  $current = [Environment]::GetEnvironmentVariable("Path", "User")
  if ($null -eq $current) { $current = "" }
  $parts = $current.Split(";") | Where-Object { $_ -ne "" }
  $kept = $parts | Where-Object {
    $_.TrimEnd('\', '/').ToLowerInvariant() -ne $Entry.TrimEnd('\', '/').ToLowerInvariant()
  }
  $newPath = (@($Entry) + @($kept)) -join ";"
  [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
  $env:PATH = $Entry + ";" + $env:PATH
  Ok ("user PATH prepended: " + $Entry)
}

# --- method: npm --------------------------------------------------------------
function Install-WithNpm {
  if (-not (Test-Command "npm")) {
    Fail "npm not found. Install Node.js LTS first (https://nodejs.org/), then rerun. Or try: -Method standalone"
  }
  Ok ("npm " + (& npm -v))
  Step ("npm install -g pnpm@" + $Version + " --prefix " + $Dir)

  $arguments = @("install", "--global", ("pnpm@" + $Version), "--prefix", $Dir, "--registry", $Registry)
  if ($DryRun) {
    Info ("[DryRun] npm " + ($arguments -join " "))
    return (Join-Path $Dir "pnpm.cmd")
  }
  # 把 npm 输出直接打到控制台；不要让它混进函数返回值（PowerShell 会把 stdout 当作返回值）
  & npm @arguments | Out-Host
  if ($LASTEXITCODE -ne 0) {
    Fail ("npm install failed (exit " + $LASTEXITCODE + "). Try a different registry: -Registry https://registry.npmjs.org, or -Method standalone")
  }
  $exe = Join-Path $Dir "pnpm.cmd"
  if (-not (Test-Path $exe)) { $exe = Join-Path $Dir "pnpm.exe" }
  if (-not (Test-Path $exe)) { Fail ("pnpm executable not found in " + $Dir + " after npm install") }
  return $exe
}

# --- method: standalone -------------------------------------------------------
function Install-Standalone {
  $installer = Join-Path $env:TEMP "pnpm-install.ps1"
  Step "download https://get.pnpm.io/install.ps1"
  if ($DryRun) {
    Info ("[DryRun] iwr https://get.pnpm.io/install.ps1 -OutFile " + $installer)
    Info ("[DryRun] `$env:PNPM_HOME=" + $Dir + "; & " + $installer)
    return (Join-Path $Dir "pnpm.exe")
  }
  try {
    Invoke-WebRequest -Uri "https://get.pnpm.io/install.ps1" -OutFile $installer -UseBasicParsing
  } catch {
    Fail ("download failed: " + $_.Exception.Message + "  (try -Method npm)")
  }
  $env:PNPM_HOME = $Dir
  Step ("run installer with PNPM_HOME=" + $Dir)
  & powershell -NoProfile -ExecutionPolicy Bypass -File $installer | Out-Host
  if ($LASTEXITCODE -ne 0) {
    Fail ("pnpm installer failed (exit " + $LASTEXITCODE + "). If GitHub is unreachable, use -Method npm")
  }
  $exe = Join-Path $Dir "pnpm.exe"
  if (-not (Test-Path $exe)) {
    $exe = Join-Path $Dir "pnpm.cmd"
  }
  if (-not (Test-Path $exe)) { Fail ("pnpm executable not found in " + $Dir + " after standalone install") }
  return $exe
}

# --- run ----------------------------------------------------------------------
if ($Method -eq "npm") {
  $pnpmExe = Install-WithNpm
} else {
  $pnpmExe = Install-Standalone
}

# pnpm keeps its own global packages under PNPM_HOME; pin it to $Dir so nothing
# lands in the default %LOCALAPPDATA%\pnpm.
Set-UserEnv -Name "PNPM_HOME" -Value $Dir

if (-not $NoPath) {
  Add-UserPath -Entry $Dir
}

# --- verify -------------------------------------------------------------------
Step "verify"
if ($DryRun) {
  Info "[DryRun] done (nothing was changed)"
  exit 0
}

$verify = & $pnpmExe -v
if ($LASTEXITCODE -ne 0) { Fail ("pnpm verification failed: " + $pnpmExe + " -v") }

Write-Host ""
Ok ("pnpm " + $verify + " installed at " + $pnpmExe)
Write-Host ""

# npm 生成的是 pnpm / pnpm.cmd / pnpm.ps1 三个 shim；PowerShell 里裸敲 `pnpm`
# 会优先加载 pnpm.ps1，而 Windows 默认执行策略 Restricted 会拦住它。
$policy = Get-ExecutionPolicy -Scope CurrentUser
$effective = Get-ExecutionPolicy
$policyBlocked = ($effective -eq "Restricted" -or $effective -eq "AllSigned") -or
                 ($policy -eq "Restricted" -or $policy -eq "AllSigned")

if ($FixExecutionPolicy -and $policyBlocked) {
  try {
    Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force
    $effective = Get-ExecutionPolicy
    Ok ("execution policy for CurrentUser set to " + $effective)
  } catch {
    Write-Host ("[WARN] could not set execution policy: " + $_.Exception.Message) -ForegroundColor Yellow
  }
}

if ($effective -eq "Restricted" -or $effective -eq "AllSigned") {
  Write-Host "!! IMPORTANT: PowerShell execution policy blocks pnpm.ps1" -ForegroundColor Yellow
  Write-Host "   Typing 'pnpm' may fail with 'cannot be loaded because running scripts is disabled'." -ForegroundColor Yellow
  Write-Host "   Fix (no admin needed, recommended):" -ForegroundColor Yellow
  Write-Host "     Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned" -ForegroundColor White
  Write-Host "   Or use pnpm.cmd explicitly (works even when policy is locked):" -ForegroundColor Yellow
  Write-Host "     pnpm.cmd -v" -ForegroundColor White
  Write-Host "   Or rerun this installer with -FixExecutionPolicy." -ForegroundColor Yellow
  Write-Host ""
}

Write-Host "Next steps:" -ForegroundColor White
Write-Host "  1) close and reopen PowerShell (PATH/PNPM_HOME take effect for new windows)"
Write-Host "  2) pnpm -v                 # should print " -NoNewline
Write-Host $verify -ForegroundColor Green
Write-Host "  3) where.exe pnpm          # should point to " -NoNewline
Write-Host (Join-Path $Dir "pnpm.cmd") -ForegroundColor Green
Write-Host "  4) cd to the HSBus repo and run: pnpm install"
Write-Host ""
if ($Method -eq "npm") {
  Write-Host "Note: npm's own global prefix is unchanged. If you later run 'npm i -g xxx'," -ForegroundColor DarkYellow
  Write-Host "      it still installs to npm's default prefix (not D:\pnpm). That is intentional." -ForegroundColor DarkYellow
}
Write-Host ""
