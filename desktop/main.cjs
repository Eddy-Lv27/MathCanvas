const { app, BrowserWindow, session } = require("electron");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { closeSync, openSync } = require("node:fs");
const { mkdir } = require("node:fs/promises");
const { delimiter, join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const origin = "http://127.0.0.1:47831";
const startupTimeoutMs = 165_000;
const token = randomBytes(32).toString("hex");
let window;
let backend;
let closing = false;
let closed = false;
let backendError;
let backendStopped = false;

app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-component-update");

function screen(message) {
  const text = message.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const document = "<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>MathCanvas</title>"
    + "<style>body{display:grid;place-items:center;min-height:90vh;margin:0;background:#fffefa;color:#244d3d;"
    + "font:16px system-ui}main{padding:24px;max-width:500px}h1{font-size:24px}</style>"
    + "<main><h1>MathCanvas</h1><p>" + text + "</p></main></html>";
  return window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(document));
}

function isLocal(url) {
  return URL.canParse(url) && new URL(url).origin === origin;
}

function configureNetwork() {
  const web = session.defaultSession.webRequest;
  web.onBeforeRequest((request, reply) => reply({
    cancel: !isLocal(request.url) && !request.url.startsWith("data:") && request.url !== "about:blank",
  }));
  web.onBeforeSendHeaders({ urls: [origin + "/*"] }, (request, reply) => {
    reply({ requestHeaders: { ...request.requestHeaders, "X-MathCanvas-Token": token } });
  });
  web.onHeadersReceived({ urls: [origin + "/*"] }, (response, reply) => {
    reply({ responseHeaders: { ...response.responseHeaders, "Content-Security-Policy": [
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'",
    ] } });
  });
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
}

async function startBackend() {
  const runtime = join(process.resourcesPath, "runtime");
  const home = join(runtime, "py");
  const python = join(home, "python.exe");
  const logDir = join(app.getPath("userData"), "logs");
  await mkdir(logDir, { recursive: true });
  const log = openSync(join(logDir, "backend.log"), "w");
  try {
    backend = spawn(python, ["-X", "utf8", "-u", "-m", "backend"], {
      cwd: runtime, stdio: ["pipe", log, log], windowsHide: true,
      env: {
        ...process.env,
        PYTHONHOME: home, PYTHONNOUSERSITE: "1",
        PYTHONPATH: [join(runtime, "api"), runtime].join(delimiter),
        MATHCANVAS_GPU_PYTHON: python, MATHCANVAS_PADDLE_PACKAGES: join(runtime, "paddle"),
        MATHCANVAS_DESKTOP_TOKEN: token, MATHCANVAS_RENDERER: join(process.resourcesPath, "renderer"),
      },
    });
  } finally {
    closeSync(log);
  }
  backend.on("error", error => { backendError = error; });
  backend.stdin.on("error", () => {});
  backend.on("close", code => {
    backendStopped = true;
    if (!closing && window && !window.isDestroyed()) {
      void screen("本地服务已退出（" + (code ?? "启动失败") + "）。请重新打开应用，或查看本地运行日志。");
    }
  });
}

async function showNotebook() {
  for (const deadline = performance.now() + startupTimeoutMs; !closing && performance.now() < deadline;) {
    if (backendError || backend.exitCode !== null) return;
    let health;
    try {
      const response = await fetch(origin + "/api/v1/health", {
        headers: { "X-MathCanvas-Token": token }, redirect: "error", signal: AbortSignal.timeout(1000),
      });
      if (response.ok) health = await response.json();
    } catch {
      // Uvicorn can still be starting.
    }
    if (health?.status === "degraded" || health?.commands?.state === "unavailable") {
      await screen("本地识别或计算服务未能就绪。请检查 NVIDIA 驱动和本地运行日志。");
      return;
    }
    if (health?.status === "ready" && health?.commands?.state === "ready") {
      if (!closing) await window.loadURL(origin + "/");
      return;
    }
    await delay(250);
  }
  if (!closing) await screen("等待本地服务超时。请重新打开应用，或查看本地运行日志。");
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    if (closed || !backend || backendStopped) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    const timeout = setTimeout(() => backend.kill(), 7000);
    backend.once("close", () => {
      clearTimeout(timeout);
      closed = true;
      app.quit();
    });
    backend.stdin.end();
  });
  app.whenReady().then(async () => {
    configureNetwork();
    window = new BrowserWindow({
      width: 1320, height: 900, minWidth: 700, minHeight: 520,
      title: "MathCanvas", backgroundColor: "#fffefa",
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, spellcheck: false },
    });
    window.setMenu(null);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => { if (!isLocal(url)) event.preventDefault(); });
    await screen("正在加载本地识别模型和 GPU 运行库，请稍候。");
    if (window.isDestroyed()) return;
    await startBackend();
    await showNotebook();
  }).catch(error => {
    console.error(error);
    if (window && !window.isDestroyed()) void screen("启动失败。请查看 MathCanvas 的本地运行日志。");
  });
}
