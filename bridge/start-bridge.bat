@echo off
setlocal

cd /d "%~dp0"

if not exist node_modules\ (
  npm install
)

if "%BRIDGE_PORT%"=="" set "BRIDGE_PORT=25566"

node index.js
