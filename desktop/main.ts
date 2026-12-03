import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import http from "http";
import path from "path";

const BACKEND_HOST = "127.0.0.1";
const BACKEND_PORT = 8001;
const HEALTH_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}/api/health`;

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;
let staticServer: http.Server | null = null;
let isQuitting = false;

function getAugmentedEnv(): NodeJS.ProcessEnv {
  const extraPaths = [
    "/opt/homebrew/opt/ffmpeg-full/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
  const currentPath = process.env.PATH || "";
  const mergedPath = [...extraPaths, currentPath].filter(Boolean).join(path.delimiter);
  const resourceRoot = app.isPackaged
    ? process.resourcesPath
    : path.resolve(__dirname, "../..");

  return {
    ...process.env,
    PATH: mergedPath,
    PYTHONPATH: resourceRoot,
    PYTHONUNBUFFERED: "1",
    NO_PROXY: "localhost,127.0.0.1",
    no_proxy: "localhost,127.0.0.1",
  };
}

function resolvePythonExecutable(repoRoot: string): string {
  const candidates = [
    path.join(repoRoot, "backend", "venv", "bin", "python"),
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "python3",
  ];
  for (const candidate of candidates) {
    if (candidate === "python3" || fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "python3";
}

function checkHealthOnce(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get(HEALTH_URL, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(timeoutMs = 30000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkHealthOnce()) return;
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`FastAPI backend did not become ready at ${HEALTH_URL} within ${timeoutMs}ms`);
}

async function startBackend(): Promise<void> {
  if (await checkHealthOnce()) {
    console.log("[desktop] FastAPI backend already running on", HEALTH_URL);
    return;
  }

  const repoRoot = app.isPackaged
    ? process.resourcesPath
    : path.resolve(__dirname, "../..");

  const pythonBin = resolvePythonExecutable(repoRoot);
  const env = getAugmentedEnv();

  console.log(`[desktop] Spawning FastAPI backend (${pythonBin}) in ${repoRoot}`);
  backendProcess = spawn(
    pythonBin,
    ["-m", "uvicorn", "backend.main:app", "--host", BACKEND_HOST, "--port", String(BACKEND_PORT)],
    {
      cwd: repoRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  backendProcess.stdout?.on("data", (chunk) => {
    process.stdout.write(`[fastapi] ${chunk.toString()}`);
  });
  backendProcess.stderr?.on("data", (chunk) => {
    process.stderr.write(`[fastapi] ${chunk.toString()}`);
  });
  backendProcess.on("exit", (code, signal) => {
    console.log(`[desktop] FastAPI exited (code=${code}, signal=${signal})`);
    backendProcess = null;
  });

  await waitForBackend(30000);
}

function stopBackend(): Promise<void> {
  return new Promise((resolve) => {
    if (!backendProcess || backendProcess.killed) {
      resolve();
      return;
    }
    const proc = backendProcess;
    backendProcess = null;

    const killTimer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, 2000);

    proc.once("exit", () => {
      clearTimeout(killTimer);
      resolve();
    });

    try {
      proc.kill("SIGTERM");
    } catch {
      clearTimeout(killTimer);
      resolve();
    }
  });
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

function startStaticFrontendServer(outDir: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || "/").split("?")[0];
      const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
      let filePath = path.join(outDir, safeRel === "/" ? "index.html" : safeRel);

      if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
      if (!fs.existsSync(filePath)) {
        filePath = path.join(outDir, "index.html");
      }

      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        staticServer = server;
        resolve(`http://127.0.0.1:${addr.port}`);
      } else {
        reject(new Error("Failed to bind static frontend server"));
      }
    });
  });
}

async function createMainWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    titleBarStyle: "hiddenInset",
    backgroundColor: "#0B0D10",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  if (!app.isPackaged) {
    await mainWindow.loadURL("http://localhost:3000");
  } else {
    const outDir = path.join(process.resourcesPath, "frontend-out");
    const frontendUrl = await startStaticFrontendServer(outDir);
    await mainWindow.loadURL(frontendUrl);
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle("kino:open-file-dialog", async (_event, options?: Electron.OpenDialogOptions) => {
    if (!mainWindow) return { canceled: true, filePaths: [] };
    return dialog.showOpenDialog(mainWindow, {
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "Media Files", extensions: ["mp4", "mov", "mkv", "webm", "mp3", "wav", "m4a", "png", "jpg"] },
        { name: "All Files", extensions: ["*"] },
      ],
      ...(options || {}),
    });
  });

  ipcMain.handle("kino:reveal-in-finder", async (_event, filePath: string) => {
    if (!filePath || typeof filePath !== "string") return false;
    shell.showItemInFolder(filePath);
    return true;
  });

  ipcMain.handle("kino:get-app-info", async () => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
  }));
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  try {
    await startBackend();
    await createMainWindow();
  } catch (err) {
    console.error("[desktop] Startup error:", err);
    dialog.showErrorBox(
      "KINO Startup Error",
      err instanceof Error ? err.message : String(err)
    );
    await stopBackend();
    app.quit();
  }

  app.on("activate", async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      await createMainWindow();
    }
  });
});

app.on("before-quit", async (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  if (staticServer) {
    staticServer.close();
    staticServer = null;
  }
  await stopBackend();
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
