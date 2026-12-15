<#
  install-local.ps1 - silent install / upgrade into the remembered installation directory.

  Why this exists (T087xx):
    electron-builder's NSIS installer resolves $INSTDIR in this order:
      remembered path (registry InstallLocation) -> built-in default -> "/D=" switch.
    The "/D=" switch cannot carry a path containing spaces: the generated script reads it with
    ${StdUtils.GetParameter} / ${GetOptions}, which split on whitespace, so
    "/D=F:\Program Files\MTask" silently degrades to "F:\Program" (measured twice on 2026-12-15).
    The remembered path, by contrast, is read with ReadRegStr and therefore handles spaces fine -
    but it only exists after one successful install, and an uninstall (or a failed overwrite that
    runs the old uninstaller) wipes it, after which every silent install falls back to the default
    per-user folder.

  What this script does:
    1. resolves the target dir: -InstallDir > remembered InstallLocation > -DefaultDir
    2. seeds the registry memory key (Software\<APP_GUID> InstallLocation) so the installer
       picks that dir without any "/D=" argument
    3. runs the installer silently (/S [+ /allusers]) and waits
    4. verifies binary version, uninstall entry and the remembered path

  Usage:
    pwsh -File scripts/install-local.ps1 -Installer "C:\path\MTask Setup x.y.z.exe" -AllUsers
    pwsh -File scripts/install-local.ps1 -Installer ... -InstallDir "D:\Apps\MTask"
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [string]$InstallDir,
  [string]$DefaultDir = 'F:\Program Files\MTask',
  [switch]$AllUsers,
  [switch]$NoLaunch
)

$ErrorActionPreference = 'Stop'

# electron-builder derives APP_GUID as UUIDv5(appId, ELECTRON_BUILDER_NS_UUID); the installer keeps
# its "remembered installation path" under Software\<APP_GUID> (see app-builder-lib multiUser.nsh).
function New-UuidV5([string]$name, [string]$ns) {
  $nsBytes = [Guid]::Parse($ns).ToByteArray()
  [Array]::Reverse($nsBytes, 0, 4); [Array]::Reverse($nsBytes, 4, 2); [Array]::Reverse($nsBytes, 6, 2)
  $nameBytes = [Text.Encoding]::UTF8.GetBytes($name)
  $sha = [Security.Cryptography.SHA1]::Create()
  $hash = $sha.ComputeHash([byte[]]($nsBytes + $nameBytes))
  $g = $hash[0..15]
  $g[6] = ($g[6] -band 0x0F) -bor 0x50
  $g[8] = ($g[8] -band 0x3F) -bor 0x80
  [Array]::Reverse($g, 0, 4); [Array]::Reverse($g, 4, 2); [Array]::Reverse($g, 6, 2)
  (New-Object Guid (,[byte[]]$g)).ToString()
}

$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$appId = $pkg.build.appId
if (-not $appId) { throw 'package.json build.appId missing' }
$guid = New-UuidV5 $appId '50e065bc-3134-11e6-9bab-38c9862bdaf3'
$memKey = "Software\$guid"
$version = $pkg.version

if (-not (Test-Path -LiteralPath $Installer)) { throw "installer not found: $Installer" }

# 1. target dir: explicit -> remembered -> default
$hives = if ($AllUsers) { @('HKLM', 'HKCU') } else { @('HKCU', 'HKLM') }
$target = $InstallDir
$from = 'explicit'
if (-not $target) {
  foreach ($h in $hives) {
    $p = "${h}:\$memKey"
    if (Test-Path $p) {
      $v = (Get-ItemProperty -LiteralPath $p -ErrorAction SilentlyContinue).InstallLocation
      if ($v) { $target = $v; $from = "remembered ($h)"; break }
    }
  }
}
if (-not $target) { $target = $DefaultDir; $from = 'default' }
$target = $target.TrimEnd('\')

$primaryHive = if ($AllUsers) { 'HKLM' } else { 'HKCU' }
Write-Host "[install] version      : $version"
Write-Host "[install] target dir   : $target  ($from)"
Write-Host "[install] memory key   : ${primaryHive}:\$memKey"

# 2. seed the remembered path so NSIS reads it instead of relying on "/D=" (space-safe)
$keyPath = "${primaryHive}:\$memKey"
if (-not (Test-Path $keyPath)) { New-Item -Path $keyPath -Force | Out-Null }
Set-ItemProperty -LiteralPath $keyPath -Name InstallLocation -Value $target

# 3. run the installer silently; /D= is deliberately NOT passed
$args = @('/S')
if ($AllUsers) { $args += '/allusers' }
Write-Host "[install] running      : $Installer $($args -join ' ')"
$proc = Start-Process -FilePath $Installer -ArgumentList $args -PassThru -Wait
if ($proc.ExitCode -ne 0) { throw "installer exited with code $($proc.ExitCode)" }

# 4. verify
$exe = Join-Path $target 'MTask.exe'
$deadline = (Get-Date).AddSeconds(90)
while (-not (Test-Path -LiteralPath $exe) -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
if (-not (Test-Path -LiteralPath $exe)) { throw "installer finished but $exe is missing" }

$actual = (Get-Item -LiteralPath $exe).VersionInfo.FileVersion
if ($actual -ne $version) { throw "installed version $actual != package version $version" }

$remembered = (Get-ItemProperty -LiteralPath $keyPath -ErrorAction SilentlyContinue).InstallLocation
if ($remembered -ne $target) { throw "InstallLocation '$remembered' != '$target'" }

$uninst = Join-Path $target 'Uninstall MTask.exe'
$unKey = "${primaryHive}:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$unLoc = (Get-ItemProperty -LiteralPath $unKey -ErrorAction SilentlyContinue).InstallLocation

Write-Host "[install] installed    : $exe (v$actual)"
Write-Host "[install] uninstall key: $(if (Test-Path $unKey) { 'ok' } else { 'MISSING' })"
if ($unLoc) { Write-Host "[install] uninstaller  : $unLoc" }
if (-not (Test-Path $uninst)) { Write-Host '[install] WARN: Uninstall MTask.exe missing in target dir' }

if (-not $NoLaunch) {
  Start-Process -FilePath $exe
  Write-Host '[install] launched'
}
Write-Host '[install] OK'