#requires -Version 5
$ErrorActionPreference = 'Stop'

# Resolve repo root from this script's location.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) {
  Write-Error 'node not found on PATH. Install Node.js >=18 or add it to PATH.'
}

if (-not (Test-Path (Join-Path $root 'config.json'))) {
  Write-Host 'No config.json found — generating one...' -ForegroundColor Yellow
  & $node (Join-Path $root 'scripts\gen-token.js')
}

& $node (Join-Path $root 'daemon\server.js')
