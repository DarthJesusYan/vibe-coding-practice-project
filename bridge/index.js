const http = require('http');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.BRIDGE_PORT || 8080);

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('bridge server');
});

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

  if (type === 'data' || type === 'exit' || type === 'error') {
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
    if (!message.command && !isShell) {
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
  console.log(`bridge listening on :${PORT}`);
});
