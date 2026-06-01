const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const PORT = Number(process.env.BRIDGE_PORT || 25566);
const WEB_ROOT = path.resolve(__dirname, '..', 'web');
const SSL_KEY_PATH = process.env.SSL_KEY_PATH;
const SSL_CERT_PATH = process.env.SSL_CERT_PATH;
const SSL_CA_PATH = process.env.SSL_CA_PATH;
const BRIDGE_PASSWORD = process.env.BRIDGE_PASSWORD;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

function serveNotFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('not found');
}

function serveStatic(req, res) {
  let pathname = '/';
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    pathname = decodeURIComponent(url.pathname);
  } catch (error) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('bad request');
    return;
  }

  if (pathname === '/') {
    pathname = '/index.html';
  }

  const normalized = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(WEB_ROOT, normalized);
  const resolved = path.resolve(filePath);

  if (!resolved.startsWith(WEB_ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('forbidden');
    return;
  }

  fs.stat(resolved, (error, stats) => {
    if (error) {
      serveNotFound(res);
      return;
    }

    const finalPath = stats.isDirectory()
      ? path.join(resolved, 'index.html')
      : resolved;

    fs.stat(finalPath, (statError, finalStat) => {
      if (statError || !finalStat.isFile()) {
        serveNotFound(res);
        return;
      }

      const ext = path.extname(finalPath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(finalPath).pipe(res);
    });
  });
}

function requestHandler(req, res) {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain' });
    res.end('method not allowed');
    return;
  }

  serveStatic(req, res);
}

function createServer() {
  if (SSL_KEY_PATH && SSL_CERT_PATH) {
    const options = {
      key: fs.readFileSync(SSL_KEY_PATH),
      cert: fs.readFileSync(SSL_CERT_PATH),
    };
    if (SSL_CA_PATH) {
      options.ca = fs.readFileSync(SSL_CA_PATH);
    }
    return https.createServer(options, requestHandler);
  }
  return http.createServer(requestHandler);
}

const server = createServer();

const wss = new WebSocketServer({ noServer: true });

let hostSocket = null;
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

function broadcast(session, payload) {
  for (const client of session.clients) {
    sendJson(client, payload);
  }
}

function isClientAuthorized(url) {
  if (!BRIDGE_PASSWORD) {
    return true;
  }
  const provided = url.searchParams.get('password');
  return Boolean(provided) && provided === BRIDGE_PASSWORD;
}

function notifyHostDisconnected() {
  for (const [id, session] of sessions.entries()) {
    broadcast(session, { type: 'error', id, message: 'Host disconnected' });
  }
  sessions.clear();
}

function cleanupClient(ws) {
  for (const [id, session] of sessions.entries()) {
    if (session.clients.delete(ws)) {
      if (session.clients.size === 0) {
        sessions.delete(id);
        if (hostSocket) {
          sendJson(hostSocket, { type: 'kill', id });
        }
      }
    }
  }
}

function handleHostMessage(ws, raw) {
  const message = parseMessage(raw);
  if (!message) {
    sendJson(ws, { type: 'error', message: 'Invalid JSON' });
    return;
  }

  const { type, id } = message;
  if (!id) {
    sendJson(ws, { type: 'error', message: 'Missing id' });
    return;
  }

  const session = sessions.get(id);
  if (!session) {
    return;
  }

  if (type === 'data' || type === 'exit' || type === 'error' ||
      type === 'download-data' || type === 'download-error') {
    broadcast(session, message);
    if (type !== 'data') {
      sessions.delete(id);
    }
    return;
  }

  sendJson(ws, { type: 'error', id, message: 'Unknown message type' });
}

function handleClientMessage(ws, raw) {
  const message = parseMessage(raw);
  if (!message) {
    sendJson(ws, { type: 'error', message: 'Invalid JSON' });
    return;
  }

  const { type, id } = message;
  if (!id) {
    sendJson(ws, { type: 'error', message: 'Missing id' });
    return;
  }

  if (type === 'exec') {
    if (!hostSocket) {
      sendJson(ws, { type: 'error', id, message: 'Host not connected' });
      return;
    }
    const options = message.options || {};
    const isShell = options.shell === true || options.mode === 'shell';
    const hasCommand =
      typeof message.command === 'string' && message.command.trim().length > 0;
    const hasProgram =
      typeof options.program === 'string' && options.program.trim().length > 0;
    if (!hasCommand && !isShell && !hasProgram) {
      sendJson(ws, { type: 'error', id, message: 'Missing command' });
      return;
    }
    if (sessions.has(id)) {
      sendJson(ws, { type: 'error', id, message: 'Session already exists' });
      return;
    }
    sessions.set(id, { clients: new Set([ws]) });
    sendJson(hostSocket, {
      type: 'exec',
      id,
      command: message.command,
      options: message.options || undefined,
    });
    return;
  }

  if (type === 'attach') {
    if (!hostSocket) {
      sendJson(ws, { type: 'error', id, message: 'Host not connected' });
      return;
    }
    const session = sessions.get(id);
    if (!session) {
      sendJson(ws, { type: 'error', id, message: 'Unknown session' });
      return;
    }
    session.clients.add(ws);
    sendJson(ws, { type: 'attached', id });
    return;
  }

  if (type === 'download') {
    if (!hostSocket) {
      sendJson(ws, { type: 'download-error', id, message: 'Host not connected' });
      return;
    }
    const filePath = typeof message.path === 'string' ? message.path.trim() : '';
    if (!filePath) {
      sendJson(ws, { type: 'download-error', id, message: 'Missing path' });
      return;
    }
    if (sessions.has(id)) {
      sendJson(ws, { type: 'download-error', id, message: 'Session already exists' });
      return;
    }
    sessions.set(id, { clients: new Set([ws]) });
    sendJson(hostSocket, { type: 'download', id, path: filePath });
    return;
  }

  if (type === 'input' || type === 'resize' || type === 'kill') {
    if (!hostSocket) {
      sendJson(ws, { type: 'error', id, message: 'Host not connected' });
      return;
    }
    const session = sessions.get(id);
    if (!session) {
      sendJson(ws, { type: 'error', id, message: 'Unknown session' });
      return;
    }
    if (!session.clients.has(ws)) {
      sendJson(ws, { type: 'error', id, message: 'Not attached' });
      return;
    }
    sendJson(hostSocket, message);
    return;
  }

  sendJson(ws, { type: 'error', id, message: 'Unknown message type' });
}

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const { pathname } = url;

  if (pathname !== '/host' && pathname !== '/client') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  if (pathname === '/client' && !isClientAuthorized(url)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, (ws) => {
    ws.role = pathname === '/host' ? 'host' : 'client';
    wss.emit('connection', ws);
  });
});

wss.on('connection', (ws) => {
  if (ws.role === 'host') {
    if (hostSocket) {
      hostSocket.close(1012, 'Replaced by new host');
    }
    hostSocket = ws;
    ws.on('message', (raw) => handleHostMessage(ws, raw));
    ws.on('close', () => {
      if (hostSocket === ws) {
        hostSocket = null;
        notifyHostDisconnected();
      }
    });
    return;
  }

  ws.on('message', (raw) => handleClientMessage(ws, raw));
  ws.on('close', () => cleanupClient(ws));
});

server.listen(PORT, () => {
  const protocol = SSL_KEY_PATH && SSL_CERT_PATH ? 'https' : 'http';
  console.log(`bridge listening on ${protocol}://0.0.0.0:${PORT}`);
});
