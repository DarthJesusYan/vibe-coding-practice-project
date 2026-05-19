# vibe-coding-practice-project
2026人工智能实践课程期末项目

## Bridge/Host command relay (Node.js)

This repo now includes a WebSocket bridge (Ubuntu) and a Windows host agent that executes PowerShell commands and streams output back to the client via the bridge.

### Bridge (Ubuntu)

```bash
cd bridge
npm install
npm start
```

Environment:
- `BRIDGE_PORT` (default: `8080`)

### Host (Windows)

```powershell
cd host
$env:BRIDGE_URL = "ws://<bridge-host>:8080/host"
npm install
npm start
```

Environment:
- `BRIDGE_URL` (default: `ws://localhost:8080/host`)
- `POWERSHELL_PATH` (default: `powershell.exe`)
- `PTY_COLS` / `PTY_ROWS` (default: `120` / `30`)

### Web client (served by bridge)

The bridge server serves the `web/` UI directly. Start the bridge and open the site on Ubuntu:

```bash
cd bridge
npm install
npm start
```

Open `http://<bridge-host>:8080` and the UI will default to `ws://<bridge-host>:8080/client`.

To enable HTTPS (recommended), provide TLS paths:

```bash
export SSL_KEY_PATH=/etc/ssl/private/bridge.key
export SSL_CERT_PATH=/etc/ssl/certs/bridge.crt
export SSL_CA_PATH=/etc/ssl/certs/bridge-ca.crt   # optional
npm start
```

Then open `https://<bridge-host>:8080` and the UI will default to `wss://<bridge-host>:8080/client`.

### Client message format

Connect a WebSocket client to `ws://<bridge-host>:8080/client` and send JSON:

```json
{ "type": "exec", "id": "demo-1", "command": "Get-Date" }
```

Start an interactive shell session:

```json
{ "type": "exec", "id": "shell-1", "options": { "shell": true, "cols": 120, "rows": 30 } }
```

Attach another client to an existing session (multi-end sync):

```json
{ "type": "attach", "id": "shell-1" }
```

All attached clients receive output. Any attached client can send input/resize/kill.

Output is streamed back as:

```json
{ "type": "data", "id": "demo-1", "data": "..." }
{ "type": "exit", "id": "demo-1", "code": 0 }
```

Optional interactive input:

```json
{ "type": "input", "id": "demo-1", "data": "y\r\n" }
{ "type": "resize", "id": "demo-1", "cols": 120, "rows": 30 }
{ "type": "kill", "id": "demo-1" }
```
