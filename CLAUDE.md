# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project overview

This is a 2026 AI实践课程期末项目 — a distributed remote compute scheduling system called **bridgeNode**. Three components relay WebSocket messages to execute PowerShell commands on a Windows host from a browser terminal.

## Architecture

```
Web Client (web/) ──WebSocket──▶ Bridge Server (bridge/) ──WebSocket──▶ Host Agent (host/)
     ↑                              ↑                                   ↑
  xterm.js TUI               HTTP static server                    node-pty →
  vanilla JS                + WS relay/signaling                   PowerShell
                             + session routing                     ConPTY shells
```

- **Bridge** (`bridge/index.js`): HTTP server (serves `web/` as static files) + WebSocket server. Accepts `/host` and `/client` WebSocket paths. Routes messages between a single host connection and multiple client sessions. Supports TLS when `SSL_KEY_PATH`/`SSL_CERT_PATH` env vars are set. Uses `dotenv` for config.
- **Host** (`host/index.js`): Connects to bridge via WebSocket as a `/host`. Spawns PowerShell processes via `node-pty` (ConPTY on Windows). Auto-reconnects with exponential backoff (1s → 10s max). Manages session lifecycle (shell/command/program modes).
- **Web** (`web/index.html` + `web/app.js` + `web/styles.css`): xterm.js-based browser terminal. Connects to bridge at `/client`. Supports interactive shell, one-shot commands, session attach, password cookie (24h TTL).

## Common commands

### Bridge (Ubuntu or any Node.js host)

```bash
cd bridge
npm install
npm start          # or: node index.js
```

### Host (Windows — must be Windows for node-pty/ConPTY)

```powershell
cd host
$env:BRIDGE_URL = "ws://<bridge-ip>:25566/host"
npm install
npm start          # or: node index.js
```

### Web client

Start the bridge, then open `http://<bridge-host>:25566`. If `BRIDGE_PASSWORD` is set, enter it in the UI before connecting.

### Startup scripts

- `bridge/start-bridge.sh` / `bridge/start-bridge.bat` — auto-installs deps and starts bridge
- `host/start-host.ps1` / `host/start-host.bat` — auto-installs deps and starts host agent

## Environment variables

### Bridge (`bridge/.env` or process env)

| Variable | Default | Purpose |
|---|---|---|
| `BRIDGE_PORT` | `25566` | HTTP/WS listen port |
| `BRIDGE_PASSWORD` | (none) | Required password for `/client` connections |
| `SSL_KEY_PATH` | (none) | Path to TLS private key |
| `SSL_CERT_PATH` | (none) | Path to TLS certificate |
| `SSL_CA_PATH` | (none) | Path to TLS CA bundle (optional) |

### Host

| Variable | Default | Purpose |
|---|---|---|
| `BRIDGE_URL` | `ws://localhost:25566/host` | Bridge WebSocket endpoint |
| `POWERSHELL_PATH` | `powershell.exe` | PowerShell executable path |
| `PTY_COLS` | `120` | Default PTY columns |
| `PTY_ROWS` | `30` | Default PTY rows |

## WebSocket protocol

All messages are JSON. The `id` field ties messages to sessions.

### Client → Bridge → Host

```json
{ "type": "exec", "id": "s1", "command": "Get-Date" }
{ "type": "exec", "id": "s1", "options": { "shell": true, "cols": 120, "rows": 30 } }
{ "type": "exec", "id": "s1", "options": { "program": "claude", "args": ["--help"] } }
{ "type": "attach", "id": "existing-session-id" }
{ "type": "input", "id": "s1", "data": "y\r\n" }
{ "type": "resize", "id": "s1", "cols": 120, "rows": 30 }
{ "type": "kill", "id": "s1" }
```

### Host → Bridge → Client

```json
{ "type": "data", "id": "s1", "data": "output..." }
{ "type": "exit", "id": "s1", "code": 0 }
{ "type": "error", "id": "s1", "message": "..." }
```

Error messages without an `id` indicate protocol-level errors (invalid JSON, missing id).

## Key implementation details

- **Session lifecycle**: Sessions live in the bridge's `sessions` Map (per-client tracking) and the host's `sessions` Map (per-PTY tracking). Bridge cleans up sessions when all attached clients disconnect; host cleans up on `exit`/`kill`/disconnect.
- **Multi-client attach**: Multiple clients can attach to the same session. All attached clients receive identical output. Any attached client can send input/resize/kill.
- **Host reconnect**: Host auto-reconnects with exponential backoff. On disconnect, all sessions are cleaned up and clients are notified with `{ type: "error", message: "Host disconnected" }`.
- **Single host**: The bridge only accepts one host connection at a time. A new host connection replaces the old one (old gets close code 1012).
- **Web client auth**: Password checked via WebSocket URL query param (`?password=...`). Stored in a browser cookie for 24h.
- **Windows-first**: Host uses `node-pty` with ConPTY support. Terminal interaction assumes Windows PowerShell behavior. Cross-platform path handling should use `path.win32` on the host side.

## Filesystem conventions

- `/prompts/` — local workspace records of user prompts (gitignored)
- `/snapshots/` — timestamped directory snapshots (gitignored)
- `bridge/.env` — bridge configuration (gitignored); see `bridge/.env.example` for template

## Dependencies

- **bridge**: `ws` (WebSocket), `dotenv` (env loading)
- **host**: `ws`, `node-pty` (PTY/ConPTY spawning — native module, must install on Windows target)
- **web**: xterm.js + xterm-addon-fit (vendored in `web/vendor/`)

There are no tests, linters, or build steps currently configured.
