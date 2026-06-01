const WebSocket = require('ws');
const pty = require('node-pty');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const BRIDGE_URL = process.env.BRIDGE_URL || 'ws://localhost:25566/host';
const POWERSHELL_PATH = process.env.POWERSHELL_PATH || 'powershell.exe';
const DEFAULT_COLS = Number(process.env.PTY_COLS || 120);
const DEFAULT_ROWS = Number(process.env.PTY_ROWS || 30);

const sessions = new Map();

function sendJson(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function parseMessage(raw) {
  try {
    return JSON.parse(raw.toString());
  } catch (error) {
    return null;
  }
}

function cleanupAll() {
  for (const session of sessions.values()) {
    session.kill();
  }
  sessions.clear();
}

function startSession(ws, message) {
  const { id, command, options } = message;
  const isShell = options && (options.shell === true || options.mode === 'shell');
  const program = options && options.program;
  const args = options && Array.isArray(options.args) ? options.args : [];
  const hasProgram = typeof program === 'string' && program.trim().length > 0;
  const hasCommand = typeof command === 'string' && command.trim().length > 0;
  if (!hasCommand && !isShell && !hasProgram) {
    sendJson(ws, { type: 'error', id, message: 'Missing command' });
    return;
  }
  if (sessions.has(id)) {
    sendJson(ws, { type: 'error', id, message: 'Session already exists' });
    return;
  }

  const cols = Number(options && options.cols) || DEFAULT_COLS;
  const rows = Number(options && options.rows) || DEFAULT_ROWS;
  const cwd = options && options.cwd;
  const env =
    options && options.env && typeof options.env === 'object'
      ? { ...process.env, ...options.env }
      : process.env;
  let spawnFile = POWERSHELL_PATH;
  let spawnArgs;

  if (isShell) {
    spawnArgs = ['-NoLogo', '-NoProfile'];
  } else if (hasProgram) {
    spawnFile = program;
    spawnArgs = args;
  } else {
    spawnArgs = ['-NoLogo', '-NoProfile', '-Command', command];
  }

  let ptyProcess;
  try {
    ptyProcess = pty.spawn(
      spawnFile,
      spawnArgs,
      {
        name: 'xterm-color',
        cols,
        rows,
        cwd,
        env,
      }
    );
  } catch (error) {
    sendJson(ws, { type: 'error', id, message: error.message });
    return;
  }

  sessions.set(id, ptyProcess);

  ptyProcess.onData((data) => {
    sendJson(ws, { type: 'data', id, data });
  });

  ptyProcess.onExit((event) => {
    sessions.delete(id);
    sendJson(ws, { type: 'exit', id, code: event.exitCode, signal: event.signal });
  });
}

function handleInput(ws, message) {
  const session = sessions.get(message.id);
  if (!session) {
    sendJson(ws, { type: 'error', id: message.id, message: 'Unknown session' });
    return;
  }
  session.write(message.data || '');
}

function handleResize(ws, message) {
  const session = sessions.get(message.id);
  if (!session) {
    sendJson(ws, { type: 'error', id: message.id, message: 'Unknown session' });
    return;
  }
  const cols = Number(message.cols) || DEFAULT_COLS;
  const rows = Number(message.rows) || DEFAULT_ROWS;
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) {
    sendJson(ws, { type: 'error', id: message.id, message: 'Invalid size' });
    return;
  }
  session.resize(cols, rows);
}

function handleKill(ws, message) {
  const session = sessions.get(message.id);
  if (!session) {
    sendJson(ws, { type: 'error', id: message.id, message: 'Unknown session' });
    return;
  }
  session.kill();
  sessions.delete(message.id);
}

function handleDownload(ws, message) {
  const { id, path: filePath } = message;
  if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
    sendJson(ws, { type: 'download-error', id, message: 'Missing path' });
    return;
  }

  let resolvedPath;
  try {
    resolvedPath = path.resolve(filePath.trim());
  } catch (err) {
    sendJson(ws, { type: 'download-error', id, message: `Invalid path: ${err.message}` });
    return;
  }

  let stat;
  try {
    stat = fs.statSync(resolvedPath);
  } catch (err) {
    sendJson(ws, { type: 'download-error', id, message: `Cannot access path: ${err.message}` });
    return;
  }

  let sourcePath = resolvedPath;
  let filename = path.basename(resolvedPath);
  let mime = 'application/octet-stream';
  let cleanupZip = false;

  try {
    if (stat.isDirectory()) {
      const zipName = `${filename || 'archive'}-${Date.now()}.zip`;
      const zipPath = path.join(os.tmpdir(), zipName);
      const psCmd = `Compress-Archive -Path "${resolvedPath}" -DestinationPath "${zipPath}" -Force`;
      const result = spawnSync(POWERSHELL_PATH, [
        '-NoLogo', '-NoProfile', '-Command', psCmd,
      ], { timeout: 120000 });
      if (result.error) {
        sendJson(ws, { type: 'download-error', id, message: `Archive failed: ${result.error.message}` });
        return;
      }
      if (result.status !== 0) {
        const stderr = (result.stderr && result.stderr.toString().trim()) || 'unknown error';
        sendJson(ws, { type: 'download-error', id, message: `Archive failed (exit ${result.status}): ${stderr}` });
        return;
      }
      sourcePath = zipPath;
      filename = zipName;
      mime = 'application/zip';
      cleanupZip = true;
    } else {
      const ext = path.extname(filename).toLowerCase();
      const mimeMap = {
        '.txt': 'text/plain',
        '.html': 'text/html',
        '.css': 'text/css',
        '.js': 'text/javascript',
        '.json': 'application/json',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.svg': 'image/svg+xml',
        '.pdf': 'application/pdf',
        '.zip': 'application/zip',
        '.tar': 'application/x-tar',
        '.gz': 'application/gzip',
        '.7z': 'application/x-7z-compressed',
        '.xml': 'application/xml',
        '.csv': 'text/csv',
        '.log': 'text/plain',
        '.ps1': 'text/plain',
        '.bat': 'text/plain',
        '.md': 'text/markdown',
      };
      mime = mimeMap[ext] || 'application/octet-stream';
    }

    const data = fs.readFileSync(sourcePath);
    const base64 = data.toString('base64');
    sendJson(ws, { type: 'download-data', id, filename, data: base64, mime });
  } catch (err) {
    sendJson(ws, { type: 'download-error', id, message: `Read failed: ${err.message}` });
  } finally {
    if (cleanupZip) {
      try { fs.unlinkSync(sourcePath); } catch (_) { /* best-effort cleanup */ }
    }
  }
}

function handleMessage(ws, raw) {
  const message = parseMessage(raw);
  if (!message) {
    sendJson(ws, { type: 'error', message: 'Invalid JSON' });
    return;
  }

  if (!message.id) {
    sendJson(ws, { type: 'error', message: 'Missing id' });
    return;
  }

  switch (message.type) {
    case 'exec':
      startSession(ws, message);
      break;
    case 'input':
      handleInput(ws, message);
      break;
    case 'resize':
      handleResize(ws, message);
      break;
    case 'kill':
      handleKill(ws, message);
      break;
    case 'download':
      handleDownload(ws, message);
      break;
    default:
      sendJson(ws, { type: 'error', id: message.id, message: 'Unknown message type' });
  }
}

let reconnectDelayMs = 1000;
const maxReconnectDelayMs = 10000;
let reconnectTimer = null;

function scheduleReconnect() {
  if (reconnectTimer) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, maxReconnectDelayMs);
}

function connect() {
  const ws = new WebSocket(BRIDGE_URL);

  ws.on('open', () => {
    reconnectDelayMs = 1000;
    console.log(`connected to bridge: ${BRIDGE_URL}`);
  });

  ws.on('message', (raw) => handleMessage(ws, raw));

  ws.on('close', () => {
    cleanupAll();
    console.log('bridge disconnected, retrying...');
    scheduleReconnect();
  });

  ws.on('error', (error) => {
    console.error(`bridge error: ${error.message}`);
  });
}

function shutdown() {
  cleanupAll();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => cleanupAll());

connect();
