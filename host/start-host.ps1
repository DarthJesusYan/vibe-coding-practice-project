$ErrorActionPreference = "Stop"

Set-Location -Path $PSScriptRoot

if (-not (Test-Path -Path "node_modules")) {
  npm install
}

if (-not $env:BRIDGE_URL) {
  $env:BRIDGE_URL = "ws://121.4.51.224:25566/host"
}

if (-not $env:POWERSHELL_PATH) {
  $env:POWERSHELL_PATH = "powershell.exe"
}

node index.js
