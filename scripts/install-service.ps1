<#
.SYNOPSIS
  Install (or reinstall) the Beacon daemon as a Windows Service via NSSM.

.DESCRIPTION
  Cold-start enabler: with the daemon running as an auto-start service, the phone can
  reach Beacon even when no one is logged in and no terminal is open. Idempotent — if the
  service already exists it is stopped and its config refreshed.

  Requires NSSM (https://nssm.cc). Install with `choco install nssm -y` or drop nssm.exe
  on PATH. Run this script from an elevated PowerShell.

.PARAMETER ServiceName
  Service name (default: Beacon).

.PARAMETER Root
  Beacon project root (default: the parent of this script's directory).

.PARAMETER User
  Optional "DOMAIN\User" (or ".\User") to run as, so CLIs like claude/npm find a user
  profile and PATH. Prompts for the password securely when supplied.

.PARAMETER Remove
  Stop and remove the service instead of installing.

.EXAMPLE
  .\install-service.ps1
.EXAMPLE
  .\install-service.ps1 -User ".\Administrator"
.EXAMPLE
  .\install-service.ps1 -Remove
#>
[CmdletBinding()]
param(
  [string]$ServiceName = 'Beacon',
  [string]$Root,
  [string]$User,
  [switch]$Remove
)

$ErrorActionPreference = 'Stop'

function Assert-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  $p = New-Object Security.Principal.WindowsPrincipal($id)
  if (-not $p.IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)) {
    throw 'This script must be run from an elevated (Administrator) PowerShell.'
  }
}

function Resolve-Nssm {
  $cmd = Get-Command nssm -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  throw 'nssm not found on PATH. Install with "choco install nssm -y" or place nssm.exe on PATH.'
}

Assert-Admin
$nssm = Resolve-Nssm

if (-not $Root) {
  $Root = Split-Path -Parent $PSScriptRoot
}
$Root = (Resolve-Path $Root).Path
$entry = Join-Path $Root 'daemon\server.js'
if (-not (Test-Path $entry)) { throw "Daemon entrypoint not found: $entry" }

if ($Remove) {
  Write-Host "Stopping and removing service '$ServiceName'..."
  & $nssm stop $ServiceName 2>$null
  & $nssm remove $ServiceName confirm
  Write-Host 'Removed.'
  return
}

$node = (Get-Command node -ErrorAction Stop).Source
$log  = Join-Path $Root 'beacon.log'

# If it already exists, refresh in place.
$existing = & $nssm status $ServiceName 2>$null
if ($LASTEXITCODE -eq 0) {
  Write-Host "Service '$ServiceName' exists — stopping to reconfigure..."
  & $nssm stop $ServiceName 2>$null
} else {
  Write-Host "Installing service '$ServiceName'..."
  & $nssm install $ServiceName $node $entry
}

& $nssm set $ServiceName AppDirectory $Root
& $nssm set $ServiceName AppParameters $entry
& $nssm set $ServiceName AppStdout $log
& $nssm set $ServiceName AppStderr $log
& $nssm set $ServiceName AppRotateFiles 1
& $nssm set $ServiceName AppRotateBytes 10485760
& $nssm set $ServiceName Start SERVICE_AUTO_START
& $nssm set $ServiceName DisplayName 'Beacon daemon'
& $nssm set $ServiceName Description 'Phone-driven control plane for AI coding agents and long-running jobs.'

# Tailscale must be up before Beacon binds its 100.x address. Declaring a dependency on
# the Tailscale service makes Windows order the start correctly.
$ts = Get-Service -Name 'Tailscale' -ErrorAction SilentlyContinue
if ($ts) {
  & $nssm set $ServiceName DependOnService Tailscale
  Write-Host 'Added DependOnService: Tailscale'
} else {
  Write-Warning 'Tailscale service not found. If the daemon starts before the tailnet is up, set host to 0.0.0.0 in config.json (the token still protects it).'
}

if ($User) {
  $sec = Read-Host -AsSecureString "Password for $User"
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  & $nssm set $ServiceName ObjectName $User $plain
  Write-Host "Service will run as $User"
}

& $nssm start $ServiceName
Start-Sleep -Seconds 1
$status = & $nssm status $ServiceName
Write-Host "Service '$ServiceName' status: $status"
Write-Host "Logs: $log"
