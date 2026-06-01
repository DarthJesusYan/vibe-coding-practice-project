/* global Terminal, FitAddon */
(() => {
  const terminalContainer = document.getElementById("terminal");
  const passwordInput = document.getElementById("bridgePassword");
  const sessionInput = document.getElementById("sessionId");
  const connectBtn = document.getElementById("connectBtn");
  const disconnectBtn = document.getElementById("disconnectBtn");
  const newSessionBtn = document.getElementById("newSessionBtn");
  const attachBtn = document.getElementById("attachBtn");
  const killBtn = document.getElementById("killBtn");
  const cliCommandInput = document.getElementById("cliCommand");
  const runCliBtn = document.getElementById("runCliBtn");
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
  let pendingPassword = null;
  let inputBuffer = "";
  const PASSWORD_COOKIE = "bridge_password";
  const PASSWORD_TTL_SECONDS = 86400;
  function defaultBridgeUrl() {
    if (window.location && window.location.host) {
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      return `${scheme}://${window.location.host}/client`;
    }
    return "ws://localhost:25566/client";
  }

  const bridgeUrl = defaultBridgeUrl();
  let lastSessionId = localStorage.getItem("sessionId") || "";
  const rememberedPassword = getCookieValue(PASSWORD_COOKIE);

  sessionInput.value = lastSessionId;
  if (rememberedPassword) {
    passwordInput.value = rememberedPassword;
  }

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

  function parseCommandLine(line) {
    const args = [];
    let current = "";
    let inQuotes = false;
    let escape = false;

    for (const ch of line) {
      if (escape) {
        current += ch;
        escape = false;
        continue;
      }
      if (ch === "\\" && inQuotes) {
        escape = true;
        continue;
      }
      if (ch === "\"") {
        inQuotes = !inQuotes;
        continue;
      }
      if (!inQuotes && /\s/.test(ch)) {
        if (current.length > 0) {
          args.push(current);
          current = "";
        }
        continue;
      }
      current += ch;
    }

    if (current.length > 0) {
      args.push(current);
    }
    return args;
  }

  function getCookieValue(name) {
    const cookies = document.cookie ? document.cookie.split("; ") : [];
    for (const entry of cookies) {
      const index = entry.indexOf("=");
      if (index === -1) {
        continue;
      }
      const key = entry.slice(0, index);
      if (key === name) {
        return decodeURIComponent(entry.slice(index + 1));
      }
    }
    return "";
  }

  function setCookieValue(name, value, maxAgeSeconds) {
    if (!value) {
      return;
    }
    let cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${maxAgeSeconds}; Path=/; SameSite=Lax`;
    if (window.location && window.location.protocol === "https:") {
      cookie += "; Secure";
    }
    document.cookie = cookie;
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

  function startProcessSession(commandLine) {
    if (!commandLine) {
      return;
    }
    if (sessionId) {
      logLine("[error] session already running");
      return;
    }
    const parts = parseCommandLine(commandLine);
    if (parts.length === 0) {
      return;
    }
    const [program, ...args] = parts;
    const id = newSessionId();
    const ok = sendJson({
      type: "exec",
      id,
      options: { program, args, cols: term.cols, rows: term.rows },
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
    const password = passwordInput.value;
    if (!password) {
      logLine("[error] password required");
      return;
    }
    pendingPassword = password;
    const wsUrl = new URL(bridgeUrl);
    wsUrl.searchParams.set("password", password);
    setStatus("connecting", "CONNECTING");
    socket = new WebSocket(wsUrl.toString());

    socket.addEventListener("open", () => {
      setStatus("connected", "CONNECTED");
      logLine(`[connected] ${bridgeUrl}`);
      if (pendingPassword) {
        setCookieValue(PASSWORD_COOKIE, pendingPassword, PASSWORD_TTL_SECONDS);
        pendingPassword = null;
      }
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
      pendingPassword = null;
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
  runCliBtn.addEventListener("click", () => {
    const cmd = cliCommandInput.value.trim();
    if (!cmd) {
      logLine("[error] cli command required");
      return;
    }
    cliCommandInput.value = "";
    startProcessSession(cmd);
  });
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
  logLine("Bridge terminal ready. Connect to start a shell, attach, or run CLI.");
})();
