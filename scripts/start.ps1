#Requires -Version 5.1
<#
.SYNOPSIS
  Start AstraStudio: Docker Desktop (if needed), compose stack, then the UI.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\start.ps1
#>
param(
  [switch]$InstallShortcut,
  [switch]$NoBrowser,
  [switch]$NoPause
)

# Native docker writes warnings to stderr; Stop would treat them as failures.
$ErrorActionPreference = "Continue"
$AstraRoot = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path (Join-Path $AstraRoot "docker-compose.yml"))) {
  $AstraRoot = (Get-Location).Path
}

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message) { Write-Host "[ok] $Message" -ForegroundColor Green }
function Write-Warn([string]$Message) { Write-Host "[warn] $Message" -ForegroundColor Yellow }
function Write-Die([string]$Message) {
  Write-Host "[error] $Message" -ForegroundColor Red
  if (-not $NoPause) {
    Write-Host ""
    Write-Host "Press Enter to close..."
    [void][System.Console]::ReadLine()
  }
  exit 1
}

function Get-DotEnvValue([string]$Key, [string]$Default = "") {
  $envFile = Join-Path $AstraRoot ".env"
  if (-not (Test-Path $envFile)) { return $Default }
  foreach ($line in Get-Content -Path $envFile -ErrorAction SilentlyContinue) {
    if ($line -match ("^\s*" + [regex]::Escape($Key) + "=(.*)$")) {
      return $Matches[1].Trim().Trim('"').Trim("'")
    }
  }
  return $Default
}

function Ensure-DockerCliPath {
  $dockerBin = Join-Path $env:ProgramFiles "Docker\Docker\resources\bin"
  if ((Test-Path $dockerBin) -and ($env:Path -notlike "*$dockerBin*")) {
    $env:Path = "$dockerBin;$env:Path"
  }
}

function Get-DockerDesktopExe {
  @(
    (Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Docker\Docker\Docker Desktop.exe")
  ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
}

function Test-DockerReady {
  cmd /c "docker info >nul 2>&1"
  return ($LASTEXITCODE -eq 0)
}

function Start-DockerDesktopIfNeeded {
  Ensure-DockerCliPath
  if (Test-DockerReady) {
    Write-Ok "Docker engine is ready"
    return
  }

  $dd = Get-DockerDesktopExe
  if (-not $dd) {
    Write-Die "Docker Desktop is not installed. Install it from https://www.docker.com/products/docker-desktop/"
  }

  Write-Step "Starting Docker Desktop"
  Start-Process -FilePath $dd | Out-Null

  $deadline = (Get-Date).AddSeconds(420)
  while ((Get-Date) -lt $deadline) {
    Ensure-DockerCliPath
    if (Test-DockerReady) {
      Write-Ok "Docker engine is ready"
      return
    }
    Start-Sleep -Seconds 3
  }
  Write-Die "Docker Desktop did not become ready. Open Docker Desktop and try again."
}

function Get-ContainerLabels([string]$Id) {
  $raw = docker inspect $Id --format "{{json .Config.Labels}}"
  if (-not $raw) { return $null }
  try {
    return ($raw | ConvertFrom-Json)
  } catch {
    return $null
  }
}

function Test-SamePath([string]$Left, [string]$Right) {
  if (-not $Left -or -not $Right) { return $false }
  try {
    $a = [System.IO.Path]::GetFullPath(($Left -replace "/", "\")).TrimEnd("\")
    $b = [System.IO.Path]::GetFullPath(($Right -replace "/", "\")).TrimEnd("\")
    return ($a -ieq $b)
  } catch {
    return $false
  }
}

function Get-BackendContainerId {
  $ids = @(docker ps --filter "label=com.docker.compose.service=astrachat-backend" --format "{{.ID}}")
  if ($ids.Count -eq 0) {
    $ids = @(docker ps -a --filter "label=com.docker.compose.service=astrachat-backend" --format "{{.ID}}")
  }
  $matched = @()
  foreach ($id in $ids) {
    if (-not $id) { continue }
    $labels = Get-ContainerLabels $id
    if (-not $labels) { continue }
    $workdir = [string]$labels.'com.docker.compose.project.working_dir'
    if (Test-SamePath $workdir $AstraRoot) { $matched += $id }
  }
  if ($matched.Count -ge 1) { return $matched[0] }
  if ($ids.Count -eq 1) { return $ids[0] }
  return $null
}

function Read-LaunchConfig {
  $path = Join-Path $AstraRoot "data\astra-launch.json"
  if (-not (Test-Path $path)) { return $null }
  try {
    return (Get-Content -Path $path -Raw -Encoding UTF8 | ConvertFrom-Json)
  } catch {
    return $null
  }
}

function Save-LaunchConfig($Plan) {
  $dir = Join-Path $AstraRoot "data"
  if (-not (Test-Path $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  $payload = [ordered]@{
    compose_files = @($Plan.Files | ForEach-Object { [System.IO.Path]::GetFileName($_) })
    profiles = @($Plan.Profiles)
    project = [string]$Plan.Project
  }
  $json = $payload | ConvertTo-Json -Depth 4
  Set-Content -Path (Join-Path $dir "astra-launch.json") -Value $json -Encoding UTF8
}

function Get-ComposeLaunchPlan {
  $files = New-Object System.Collections.Generic.List[string]
  $profiles = New-Object System.Collections.Generic.List[string]
  $project = ""

  $saved = Read-LaunchConfig
  if ($saved -and $saved.compose_files) {
    foreach ($name in @($saved.compose_files)) {
      $path = Join-Path $AstraRoot $name
      if (Test-Path $path) { [void]$files.Add($path) }
    }
    foreach ($profile in @($saved.profiles)) {
      if ($profile) { [void]$profiles.Add([string]$profile) }
    }
    $project = [string]$saved.project
  }

  if ($files.Count -eq 0) {
    $backendId = Get-BackendContainerId
    if ($backendId) {
      $labels = Get-ContainerLabels $backendId
      if ($labels) {
        $project = [string]$labels.'com.docker.compose.project'
        $configFiles = [string]$labels.'com.docker.compose.project.config_files'
        if ($configFiles) {
          foreach ($raw in ($configFiles -split ",")) {
            $path = $raw.Trim()
            if ($path -and (Test-Path $path)) { [void]$files.Add($path) }
          }
        }
      }

      $svcIds = @(docker ps -a --format "{{.ID}}")
      $services = @()
      foreach ($sid in $svcIds) {
        if (-not $sid) { continue }
        $svcLabels = Get-ContainerLabels $sid
        if (-not $svcLabels) { continue }
        if ($project -and ([string]$svcLabels.'com.docker.compose.project' -ne $project)) { continue }
        $svcName = [string]$svcLabels.'com.docker.compose.service'
        if ($svcName) { $services += $svcName }
      }
      if ($services -contains "stt-service" -or $services -contains "tts-service") {
        [void]$profiles.Add("speech")
      }
      if ($services -contains "comfyui") {
        [void]$profiles.Add("vision")
      }
    }
  }

  if ($files.Count -eq 0) {
    [void]$files.Add((Join-Path $AstraRoot "docker-compose.yml"))
    $variant = (Get-DotEnvValue "ASTRA_LLM_VARIANT" "").ToLowerInvariant()
    $useGpu = $false
    if ($variant -eq "cuda" -or $variant -eq "gpu") {
      $useGpu = $true
    } elseif ($variant -eq "cpu") {
      $useGpu = $false
    } elseif (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
      cmd /c "nvidia-smi >nul 2>&1"
      $useGpu = ($LASTEXITCODE -eq 0)
    }
    $deviceFile = if ($useGpu) { "docker-compose.gpu.yml" } else { "docker-compose.cpu.yml" }
    $devicePath = Join-Path $AstraRoot $deviceFile
    if (Test-Path $devicePath) { [void]$files.Add($devicePath) }

    $backendImage = ""
    $backendId = Get-BackendContainerId
    if ($backendId) {
      $backendImage = [string](docker inspect $backendId --format "{{.Config.Image}}")
    }
    $releasePath = Join-Path $AstraRoot "docker-compose.release.yml"
    if ((Test-Path $releasePath) -and ($backendImage -like "ghcr.io/*/astrastudio-backend*")) {
      [void]$files.Add($releasePath)
    }
  }

  if ($profiles.Count -eq 0) {
    $profile = (Get-DotEnvValue "ASTRA_PROFILE" "full").ToLowerInvariant()
    if ($profile -ne "minimal") {
      [void]$profiles.Add("speech")
      [void]$profiles.Add("vision")
    }
  }

  return @{
    Files = $files
    Profiles = $profiles
    Project = $project
  }
}

function Wait-UiReady([string]$UiUrl, [int]$TimeoutSec = 180) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    try {
      $r = Invoke-WebRequest -Uri $UiUrl -UseBasicParsing -TimeoutSec 3
      if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { return $true }
    } catch { }
    try {
      $r2 = Invoke-WebRequest -Uri "http://127.0.0.1:8000/health" -UseBasicParsing -TimeoutSec 3
      if ($r2.StatusCode -ge 200 -and $r2.StatusCode -lt 500) { return $true }
    } catch { }
    Start-Sleep -Seconds 2
  }
  return $false
}

if ($InstallShortcut) {
  & (Join-Path $PSScriptRoot "install-shortcut.ps1") -AstraRoot $AstraRoot
  exit $LASTEXITCODE
}

Set-Location $AstraRoot
$Host.UI.RawUI.WindowTitle = "AstraStudio"

Write-Host ""
Write-Host " AstraStudio" -ForegroundColor Cyan
Write-Host " $AstraRoot"
Write-Host ""

if (-not (Test-Path (Join-Path $AstraRoot "docker-compose.yml"))) {
  Write-Die "docker-compose.yml not found in $AstraRoot"
}

Start-DockerDesktopIfNeeded

$composeOk = $false
try {
  docker compose version | Out-Null
  $composeOk = ($LASTEXITCODE -eq 0)
} catch { $composeOk = $false }
if (-not $composeOk) { Write-Die "Docker Compose plugin is required (docker compose)" }

$plan = Get-ComposeLaunchPlan
$composeArgs = @("compose")
foreach ($file in $plan.Files) { $composeArgs += @("-f", $file) }
if ($plan.Project) { $composeArgs += @("-p", $plan.Project) }
foreach ($profile in $plan.Profiles) { $composeArgs += @("--profile", $profile) }
$composeArgs += @("up", "-d", "--pull", "never")

Write-Step ("Starting services: docker " + ($composeArgs -join " "))
& docker @composeArgs
if ($LASTEXITCODE -ne 0) {
  Write-Warn "Local images are missing, pulling and starting"
  $composeArgs = @($composeArgs | Where-Object { $_ -ne "--pull" -and $_ -ne "never" })
  & docker @composeArgs
}
if ($LASTEXITCODE -ne 0) { Write-Die "docker compose up failed" }
Save-LaunchConfig $plan
Write-Ok "Containers started"

$uiPort = Get-DotEnvValue "FRONTEND_PORT" "3000"
if (-not $uiPort) { $uiPort = "3000" }
$uiUrl = "http://localhost:$uiPort"

Write-Step "Waiting for UI at $uiUrl"
if (Wait-UiReady -UiUrl $uiUrl) {
  Write-Ok "AstraStudio is ready"
} else {
  Write-Warn "UI is not responding yet. Opening the browser anyway."
}

if (-not $NoBrowser) {
  Start-Process $uiUrl | Out-Null
}

Write-Host ""
Write-Host " Open: $uiUrl" -ForegroundColor Green
Write-Host ""
if (-not $NoPause) {
  Start-Sleep -Seconds 2
}
