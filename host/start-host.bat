@echo off
setlocal

cd /d "%~dp0"

if not exist node_modules\ (
  npm install
)

if "%BRIDGE_URL%"=="" set "BRIDGE_URL=ws://localhost:25566/host"
if "%POWERSHELL_PATH%"=="" set "POWERSHELL_PATH=powershell.exe"

node index.js
