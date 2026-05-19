/* global Terminal, FitAddon */
(() => {
  const terminalContainer = document.getElementById("terminal");
  const bridgeInput = document.getElementById("bridgeUrl");
  const sessionInput = document.getElementById("sessionId");
  const connectBtn = document.getElementById("connectBtn");
  const disconnectBtn = document.getElementById("disconnectBtn");
  const newSessionBtn = document.getElementById("newSessionBtn");
  const attachBtn = document.getElementById("attachBtn");
  const killBtn = document.getElementById("killBtn");
  const clearBtn = document.getElementById("clearBtn");
  const statusEl = document.getElementById("status");

  const term = new Terminal({
    cursorBlink: true,
    convertEol: true,
    fontSize: 14,
    theme: {
      background: "#0b0b0b",
      foreground: "#e6e6e6",
      cursor: "#8bd4ff",
    },
  });

  const fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(terminalContainer);
  fitAddon.fit();
  term.focus();

  let socket = null;
  let sessionId = null;
  let pendingAttachId = null;
  let inputBuffer = "";
  let lastBridgeUrl =
    localStorage.getItem("bridgeUrl") || "ws://localhost:8080/client";
  let lastSessionId = localStorage.getItem("sessionId") || "";

  bridgeInput.value = lastBridgeUrl;
  sessionInput.value = lastSessionId;

  function setStatus(state, label) {
    statusEl.textContent = label;
    statusEl.className = `status status-${state}`;
  }

  function logLine(text) {
    term.writeln(text);
  }

  function prompt() {
    term.write("\r\nPS> ");
  }

  function sendJson(payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      logLine("[error] bridge not connected");
      return false;
    }
    socket.send(JSON.stringify(payload));
    return true;
  }

  function newSessionId() {
    return `sess-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  }

  function setSession(id) {
    sessionId = id;
    if (id) {
      sessionInput.value = id;
      localStorage.setItem("sessionId", id);
    }
  }

  function startExec(command) {
    if (!command) {
      prompt();
      return;
    }
    if (sessionId) {
      logLine("[error] session already running");
      return;
    }

    const id = newSessionId();
    const ok = sendJson({
      type: "exec",
      id,
      command,
      options: { cols: term.cols, rows: term.rows },
    });
    if (ok) {
      sessionId = id;
    } else {
      prompt();
    }
  }

  function startShellSession() {
    if (sessionId) {
      logLine("[error] session already running");
      return;
    }
    const id = newSessionId();
    const ok = sendJson({
      type: "exec",
      id,
      options: { cols: term.cols, rows: term.rows, shell: true },
    });
    if (ok) {
      setSession(id);
      logLine(`[session] ${id}`);
    }
  }

  function attachSession(id) {
    if (!id) {
      logLine("[error] session id required");
      return;
    }
    if (sessionId) {
      logLine("[error] session already running");
      return;
    }
    pendingAttachId = id;
    if (!sendJson({ type: "attach", id })) {
      pendingAttachId = null;
    }
  }

  function killSession() {
    if (!sessionId) {
      logLine("[error] no active session");
      return;
    }
    sendJson({ type: "kill", id: sessionId });
  }

  function handleMessage(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch (error) {
      logLine("[error] invalid JSON from bridge");
      return;
    }

    if (message.type === "data") {
      if (!sessionId || message.id !== sessionId) {
        return;
      }
      term.write(message.data || "");
      return;
    }

    if (message.type === "exit") {
      if (message.id !== sessionId) {
        return;
      }
      sessionId = null;
      const code = typeof message.code === "number" ? message.code : "unknown";
      logLine(`\r\n[exit] code=${code}`);
      prompt();
      return;
    }

    if (message.type === "attached") {
      if (message.id && message.id === pendingAttachId) {
        pendingAttachId = null;
        setSession(message.id);
        logLine(`[attached] ${message.id}`);
      }
      return;
    }

    if (message.type === "error") {
      const text = message.message || "unknown error";
      logLine(`\r\n[error] ${text}`);
      if (message.id && message.id === pendingAttachId) {
        pendingAttachId = null;
      }
      if (message.id && message.id === sessionId) {
        sessionId = null;
        prompt();
      }
      return;
    }
  }

  function connect() {
    const url = bridgeInput.value.trim();
    if (!url) {
      logLine("[error] bridge url required");
      return;
    }
    lastBridgeUrl = url;
    localStorage.setItem("bridgeUrl", url);

    setStatus("connecting", "CONNECTING");
    socket = new WebSocket(url);

    socket.addEventListener("open", () => {
      setStatus("connected", "CONNECTED");
      logLine(`[connected] ${url}`);
      const requestedSession = sessionInput.value.trim();
      if (requestedSession) {
        attachSession(requestedSession);
      } else {
        startShellSession();
      }
    });

    socket.addEventListener("message", (event) => {
      handleMessage(event.data);
    });

    socket.addEventListener("close", () => {
      setStatus("disconnected", "DISCONNECTED");
      logLine("\r\n[disconnected]");
      sessionId = null;
      pendingAttachId = null;
    });

    socket.addEventListener("error", () => {
      logLine("\r\n[error] socket error");
    });
  }

  function disconnect() {
    if (socket) {
      socket.close();
    }
  }

  connectBtn.addEventListener("click", () => connect());
  disconnectBtn.addEventListener("click", () => disconnect());
  newSessionBtn.addEventListener("click", () => startShellSession());
  attachBtn.addEventListener("click", () =>
    attachSession(sessionInput.value.trim())
  );
  killBtn.addEventListener("click", () => killSession());
  clearBtn.addEventListener("click", () => term.clear());

  term.onData((data) => {
    if (sessionId) {
      sendJson({ type: "input", id: sessionId, data });
      return;
    }

    if (data === "\u0003") {
      term.write("^C");
      inputBuffer = "";
      prompt();
      return;
    }

    if (data === "\r") {
      const command = inputBuffer.trim();
      inputBuffer = "";
      term.write("\r\n");
      startExec(command);
      return;
    }

    if (data === "\u007f") {
      if (inputBuffer.length > 0) {
        inputBuffer = inputBuffer.slice(0, -1);
        term.write("\b \b");
      }
      return;
    }

    if (data.startsWith("\u001b")) {
      return;
    }

    inputBuffer += data;
    term.write(data);
  });

  let resizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      fitAddon.fit();
      if (sessionId) {
        sendJson({
          type: "resize",
          id: sessionId,
          cols: term.cols,
          rows: term.rows,
        });
      }
    }, 100);
  });

  setStatus("disconnected", "DISCONNECTED");
  logLine("Bridge terminal ready. Connect to start a shell or attach.");
})();
