#Requires -Version 5.1
<#
.SYNOPSIS
  Create AstraStudio Desktop and Start Menu shortcuts.
#>
param(
  [string]$AstraRoot = ""
)

$ErrorActionPreference = "Stop"

if (-not $AstraRoot) {
  $AstraRoot = Split-Path -Parent $PSScriptRoot
}
$AstraRoot = [System.IO.Path]::GetFullPath($AstraRoot)

$startPs1 = Join-Path $AstraRoot "scripts\start.ps1"
if (-not (Test-Path $startPs1)) {
  throw "Launcher not found: $startPs1"
}

$icon = Join-Path $AstraRoot "frontend\public\astra.ico"
if (-not (Test-Path $icon)) {
  $icon = Join-Path $AstraRoot "assets\astra.ico"
}
if (-not (Test-Path $icon)) {
  $icon = Join-Path $AstraRoot "assets\Astra_logo.png"
}

$powershell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$startPs1`""

function New-AstraShortcut([string]$LnkPath) {
  $dir = Split-Path -Parent $LnkPath
  if (-not (Test-Path $dir)) {
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
  }
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($LnkPath)
  $shortcut.TargetPath = $powershell
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $AstraRoot
  $shortcut.WindowStyle = 1
  $shortcut.Description = "Start AstraStudio"
  if (Test-Path $icon) {
    $shortcut.IconLocation = "$icon,0"
  }
  $shortcut.Save()
}

$desktop = [Environment]::GetFolderPath("Desktop")
$startMenu = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs"
$desktopLnk = Join-Path $desktop "AstraStudio.lnk"
$startLnk = Join-Path $startMenu "AstraStudio.lnk"

New-AstraShortcut $desktopLnk
New-AstraShortcut $startLnk

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class AstraShellNotify {
  [DllImport("shell32.dll")]
  public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
}
"@
[AstraShellNotify]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host "[ok] Shortcuts created:"
Write-Host "  $desktopLnk"
Write-Host "  $startLnk"
