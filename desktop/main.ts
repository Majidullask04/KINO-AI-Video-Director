import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { spawn, type ChildProcess } from "child_process";
import fs from "fs";
import http from "http";
import path from "path";

const BACKEND_HOST = "127.0.0.1";
const BACKEND_PORT = 8001;
const BACKEND_BASE_URL = `http://${BACKEND_HOST}:${BACKEND_PORT}`;
const HEALTH_URL = `${BACKEND_BASE_URL}/api/health`;

/**
 * Deterministic port for the static frontend server.
 *
 * Using an ephemeral port (listen(0)) changed the app origin on every launch,
 * which wiped localStorage / Zustand persisted stores and broke Firebase Auth
 * authorized domains. We hold this port, incrementing only when it is busy.
 */
const FRONTEND_PORT_START = 3847;
const FRONTEND_PORT_ATTEMPTS = 40;

const IS_MAC = process.platform === "darwin";
const IS_WINDOWS = process.platform === "win32";

const STDERR_TAIL_LIMIT = 30;
const BACKEND_READY_TIMEOUT_MS = 45000;

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;
let backendStderrTail: string[] = [];
let backendExit: { code: number | null; signal: NodeJS.Signals | null } | null = null;
let staticServer: http.Server | null = null;
let frontendOrigin = `http://${BACKEND_HOST}:${FRONTEND_PORT_START}`;
let isQuitting = false;

/* ------------------------------------------------------------------ */
/* Paths                                                               */
/* ------------------------------------------------------------------ */

/** Repo root in dev, `process.resourcesPath` inside a packaged bundle. */
function getResourceRoot(): string {
  return app.isPackaged ? process.resourcesPath : path.resolve(__dirname, "..", "..");
}

/** Resolves `backend/` (sources) in dev and the copied sources in packaged builds. */
function getBackendSourceDir(): string {
  return path.join(getResourceRoot(), "backend");
}

/**
 * Writable projects root.
 *
 * Inside a `.app` / installed `.exe` the bundle is read-only (and signed), so the
 * packaged app stores projects under the OS user-data directory. `KINO_PROJECTS_DIR`
 * always wins when set, which is what the backend reads too.
 */
function getProjectsRoot(): string {
  const override = (process.env.KINO_PROJECTS_DIR || "").trim();
  if (override) return path.resolve(override);
  if (app.isPackaged) return path.join(app.getPath("userData"), "projects");
  return path.join(getResourceRoot(), "projects");
}

/** Directory holding ffmpeg/ffprobe sidecars. */
function getSidecarBinDir(): string {
  const override = (process.env.KINO_BIN_DIR || "").trim();
  if (override) return path.resolve(override);
  const packagedBin = path.join(process.resourcesPath, "bin");
  if (app.isPackaged && fs.existsSync(packagedBin)) return packagedBin;
  return path.join(getResourceRoot(), "bin");
}

function ensureDir(dir: string): string {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    console.error(`[desktop] Unable to create directory ${dir}:`, err);
  }
  return dir;
}

/* ------------------------------------------------------------------ */
/* Child-process environment                                           */
/* ------------------------------------------------------------------ */

/**
 * Runtime config shipped with the backend bundle (`backend-bin/backend.env`).
 * Only these keys are honored — secrets are never read from the app bundle.
 */
const RUNTIME_CONFIG_KEYS = ["FIREBASE_PROJECT_ID", "NEXT_PUBLIC_FIREBASE_PROJECT_ID", "KINO_LOG_LEVEL"];

function readRuntimeConfigEnv(): Record<string, string> {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, "backend-bin", "backend.env")]
    : [path.join(getResourceRoot(), "backend", ".env")];
  const out: Record<string, string> = {};
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    for (const rawLine of fs.readFileSync(candidate, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const [rawKey, ...rest] = line.split("=");
      const key = rawKey.trim();
      if (!RUNTIME_CONFIG_KEYS.includes(key)) continue;
      out[key] = rest.join("=").trim().replace(/^["']|["']$/g, "");
    }
  }
  return out;
}

function getAugmentedEnv(): NodeJS.ProcessEnv {
  const binDir = getSidecarBinDir();
  const runtimeConfig = readRuntimeConfigEnv();
  const projectsRoot = ensureDir(getProjectsRoot());
  const tempDir = ensureDir(path.join(app.getPath("userData"), "tmp"));

  const extraPaths: string[] = [];

  if (IS_MAC) {
    // Homebrew FFmpeg (arm64 + Intel), then system tooling.
    extraPaths.push(
      "/opt/homebrew/opt/ffmpeg-full/bin",
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      "/usr/sbin",
      "/sbin"
    );
  } else if (IS_WINDOWS) {
    const programFiles = process.env["ProgramFiles"] || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    extraPaths.push(
      binDir,
      path.join(process.env.LOCALAPPDATA || "", "Programs", "nodejs"),
      path.join(programFiles, "nodejs"),
      process.env.SystemRoot ? path.join(process.env.SystemRoot, "System32") : "C:\\Windows\\System32"
    );
  }

  // Bundled sidecars are used on every platform when present.
  extraPaths.push(binDir);

  if (!IS_WINDOWS) {
    extraPaths.push("/usr/local/bin", "/usr/bin", "/bin");
  }

  const currentPath = process.env.PATH || "";
  const mergedPath = [...new Set([...extraPaths, ...currentPath.split(path.delimiter)].filter(Boolean))].join(
    path.delimiter
  );

  return {
    ...process.env,
    PATH: mergedPath,
    PYTHONPATH: getResourceRoot(),
    PYTHONUNBUFFERED: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    NO_PROXY: "localhost,127.0.0.1",
    no_proxy: "localhost,127.0.0.1",
    // Authoritative writable locations for the FastAPI process.
    KINO_LOCAL_MODE: process.env.KINO_LOCAL_MODE || "1",
    KINO_PROJECTS_DIR: projectsRoot,
    KINO_DATA_DIR: path.join(app.getPath("userData"), "state"),
    KINO_BIN_DIR: binDir,
    KINO_TEMP_DIR: tempDir,
    KINO_BACKEND_HOST: BACKEND_HOST,
    KINO_BACKEND_PORT: String(BACKEND_PORT),
    KINO_BACKEND_URL: BACKEND_BASE_URL,
    ...runtimeConfig,
  };
}

/* ------------------------------------------------------------------ */
/* Backend launch resolution                                           */
/* ------------------------------------------------------------------ */

interface BackendLaunchSpec {
  command: string;
  args: string[];
  cwd: string;
  source: string;
  kind: "frozen" | "python";
}

function asarSafe(candidate: string): string {
  return candidate.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}

/** Paths of the PyInstaller `--onedir` backend shipped via extraResources. */
function bundledBackendCandidates(): string[] {
  const roots = [process.resourcesPath, path.join(__dirname, "..", "..", "desktop", "resources")];
  const exeName = IS_WINDOWS ? "kino-backend.exe" : "kino-backend";
  const out: string[] = [];
  for (const root of roots) {
    const base = path.join(root, "backend-bin");
    out.push(
      asarSafe(path.join(base, "kino-backend", exeName)),
      asarSafe(path.join(base, exeName))
    );
  }
  return out;
}

/** Relocatable venv shipped inside the app (fallback when PyInstaller output is absent). */
function bundledVenvCandidates(): string[] {
  const roots = [process.resourcesPath, path.join(__dirname, "..", "..", "desktop", "resources")];
  const venvPy = IS_WINDOWS
    ? path.join("venv", "Scripts", "python.exe")
    : path.join("venv", "bin", "python");
  const out: string[] = [];
  for (const root of roots) {
    out.push(asarSafe(path.join(root, "backend-bin", venvPy)));
    out.push(asarSafe(path.join(root, "backend", venvPy)));
  }
  return out;
}

/** Developer machine venv: never used when packaged, but preferred in dev. */
function devVenvCandidates(): string[] {
  const repoRoot = getResourceRoot();
  const candidates = IS_WINDOWS
    ? [
        path.join(repoRoot, "backend", "venv", "Scripts", "python.exe"),
        path.join(repoRoot, "backend", ".venv", "Scripts", "python.exe"),
      ]
    : [
        path.join(repoRoot, "backend", "venv", "bin", "python"),
        path.join(repoRoot, "backend", "venv", "bin", "python3"),
        path.join(repoRoot, "backend", ".venv", "bin", "python"),
      ];
  return candidates;
}

function resolveBackendLaunch(): BackendLaunchSpec {
  const repoRoot = getResourceRoot();

  if (app.isPackaged) {
    for (const candidate of bundledBackendCandidates()) {
      if (fs.existsSync(candidate)) {
        return {
          command: candidate,
          args: [],
          cwd: app.getPath("userData"),
          source: `bundled backend binary (${candidate})`,
          kind: "frozen",
        };
      }
    }
    for (const candidate of bundledVenvCandidates()) {
      if (fs.existsSync(candidate)) {
        return {
          command: candidate,
          args: ["-m", "uvicorn", "backend.main:app", "--host", BACKEND_HOST, "--port", String(BACKEND_PORT)],
          cwd: app.getPath("userData"),
          source: `bundled python runtime (${candidate})`,
          kind: "python",
        };
      }
    }
    throw new Error(
      "No bundled backend runtime found. Expected desktop/resources/backend-bin/kino-backend " +
        "(run `npm run bundle:backend` before packaging)."
    );
  }

  // Dev: prefer the project venv over any system interpreter.
  for (const candidate of devVenvCandidates()) {
    if (fs.existsSync(candidate)) {
      return {
        command: candidate,
        args: ["-m", "uvicorn", "backend.main:app", "--host", BACKEND_HOST, "--port", String(BACKEND_PORT)],
        cwd: repoRoot,
        source: `dev venv (${candidate})`,
        kind: "python",
      };
    }
  }

  const fallback = IS_WINDOWS ? "python" : "python3";
  return {
    command: fallback,
    args: ["-m", "uvicorn", "backend.main:app", "--host", BACKEND_HOST, "--port", String(BACKEND_PORT)],
    cwd: repoRoot,
    source: `system interpreter (${fallback})`,
    kind: "python",
  };
}

/* ------------------------------------------------------------------ */
/* Backend lifecycle                                                   */
/* ------------------------------------------------------------------ */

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

function rememberStderr(chunk: string): void {
  const lines = chunk.split(/\r?\n/).filter((line) => line.trim());
  backendStderrTail.push(...lines);
  if (backendStderrTail.length > STDERR_TAIL_LIMIT) {
    backendStderrTail = backendStderrTail.slice(-STDERR_TAIL_LIMIT);
  }
}

function startupErrorDetails(err: unknown): string {
  const base = err instanceof Error ? err.message : String(err);
  const tail = backendStderrTail.slice(-STDERR_TAIL_LIMIT);
  if (tail.length === 0) {
    return `${base}\n\nNo backend stderr was captured. Check that ffmpeg sidecars exist and that the projects directory is writable.`;
  }
  return `${base}\n\n--- last ${tail.length} lines of FastAPI stderr ---\n${tail.join("\n")}`;
}

async function waitForBackend(timeoutMs = BACKEND_READY_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await checkHealthOnce()) return;
    if (backendExit) {
      throw new Error(
        `FastAPI backend exited during startup (code=${backendExit.code}, signal=${backendExit.signal}) before answering ${HEALTH_URL}.`
      );
    }
    if (!backendProcess) {
      throw new Error("FastAPI backend process is not running.");
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`FastAPI backend did not become ready at ${HEALTH_URL} within ${timeoutMs}ms`);
}

async function startBackend(): Promise<void> {
  if (await checkHealthOnce()) {
    console.log("[desktop] FastAPI backend already running on", HEALTH_URL);
    return;
  }

  const spec = resolveBackendLaunch();
  const env = getAugmentedEnv();
  backendStderrTail = [];
  backendExit = null;

  console.log(`[desktop] Spawning FastAPI backend via ${spec.source}`);
  console.log(`[desktop] cwd=${spec.cwd}`);

  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  backendProcess = child;

  child.stdout?.on("data", (chunk) => {
    process.stdout.write(`[fastapi] ${chunk.toString()}`);
  });
  child.stderr?.on("data", (chunk) => {
    const text = chunk.toString();
    rememberStderr(text);
    process.stderr.write(`[fastapi] ${text}`);
  });
  child.on("error", (err) => {
    rememberStderr(`[spawn error] ${err.message}`);
    console.error("[desktop] Failed to spawn backend:", err);
    backendExit = { code: null, signal: null };
  });
  child.on("exit", (code, signal) => {
    console.log(`[desktop] FastAPI exited (code=${code}, signal=${signal})`);
    backendExit = { code, signal };
    if (backendProcess === child) backendProcess = null;
  });

  await waitForBackend();
}

function stopBackend(): Promise<void> {
  return new Promise((resolve) => {
    const proc = backendProcess;
    if (!proc || proc.killed || proc.exitCode !== null) {
      backendProcess = null;
      resolve();
      return;
    }
    backendProcess = null;
    backendExit = null;
    const pid = proc.pid;

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      clearTimeout(hardTimer);
      resolve();
    };

    const hardTimer = setTimeout(finish, 5000);
    proc.once("exit", finish);

    // Windows has no POSIX signals: kill the whole tree (uvicorn + children).
    const forceKill = () => {
      if (IS_WINDOWS && pid) {
        try {
          spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }).on("exit", finish);
        } catch {
          finish();
        }
        return;
      }
      try {
        proc.kill("SIGKILL");
      } catch {
        // already gone
      }
    };

    const graceTimer = setTimeout(forceKill, IS_WINDOWS ? 1500 : 2500);

    try {
      if (IS_WINDOWS) {
        // SIGTERM is emulated on Windows and often leaves uvicorn children alive;
        // try an orderly close first, then fall back to taskkill above.
        proc.kill();
      } else {
        proc.kill("SIGTERM");
      }
    } catch {
      forceKill();
    }
  });
}

/* ------------------------------------------------------------------ */
/* Static frontend server (deterministic origin)                       */
/* ------------------------------------------------------------------ */

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

function serveFile(outDir: string, req: http.IncomingMessage, res: http.ServerResponse): void {
  const reqPath = decodeURIComponent((req.url || "/").split("?")[0] || "/");
  const safeRel = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, "");
  let filePath = path.join(outDir, safeRel === "/" ? "index.html" : safeRel);

  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath)) {
    // SPA-style fallback for exported Next.js routes.
    filePath = path.join(outDir, "index.html");
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
    // Stable origin means assets can be cached safely; HTML stays fresh.
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
  });
  fs.createReadStream(filePath).pipe(res);
}

function listenOnPort(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.removeListener("error", onError);
      reject(err);
    };
    server.once("error", onError);
    server.listen(port, BACKEND_HOST, () => {
      server.removeListener("error", onError);
      const addr = server.address();
      resolve(addr && typeof addr === "object" ? addr.port : port);
    });
  });
}

async function startStaticFrontendServer(outDir: string): Promise<string> {
  if (!fs.existsSync(path.join(outDir, "index.html"))) {
    throw new Error(`Static frontend bundle not found at ${outDir} (expected index.html).`);
  }

  let lastError: unknown = null;
  for (let i = 0; i < FRONTEND_PORT_ATTEMPTS; i += 1) {
    const port = FRONTEND_PORT_START + i;
    const server = http.createServer((req, res) => serveFile(outDir, req, res));
    try {
      const bound = await listenOnPort(server, port);
      staticServer = server;
      console.log(`[desktop] Static frontend served on http://${BACKEND_HOST}:${bound}`);
      return `http://${BACKEND_HOST}:${bound}`;
    } catch (err) {
      lastError = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code && code !== "EADDRINUSE") break;
      console.log(`[desktop] Port ${port} busy, trying ${port + 1}`);
    }
  }
  throw new Error(
    `Could not bind a stable frontend port in ${FRONTEND_PORT_START}-${
      FRONTEND_PORT_START + FRONTEND_PORT_ATTEMPTS - 1
    }: ${lastError instanceof Error ? lastError.message : String(lastError)}`
  );
}

/* ------------------------------------------------------------------ */
/* Window                                                              */
/* ------------------------------------------------------------------ */

async function createMainWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    // hiddenInset is macOS-only; other platforms use the native frame.
    ...(IS_MAC ? { titleBarStyle: "hiddenInset" as const } : {}),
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

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  if (!app.isPackaged) {
    await mainWindow.loadURL(process.env.KINO_DEV_FRONTEND_URL || "http://localhost:3000");
  } else {
    const outDir = path.join(process.resourcesPath, "frontend-out");
    frontendOrigin = await startStaticFrontendServer(outDir);
    await mainWindow.loadURL(frontendOrigin);
  }
}

/* ------------------------------------------------------------------ */
/* IPC                                                                 */
/* ------------------------------------------------------------------ */

function registerIpcHandlers(): void {
  // Synchronous so preload can expose a plain string before the app boots.
  ipcMain.on("kino:get-backend-url", (event) => {
    event.returnValue = BACKEND_BASE_URL;
  });

  ipcMain.handle("kino:open-file-dialog", async (_event, options?: Electron.OpenDialogOptions) => {
    if (!mainWindow) return { canceled: true, filePaths: [] };
    return dialog.showOpenDialog(mainWindow, {
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "Media Files",
          extensions: ["mp4", "mov", "mkv", "webm", "mp3", "wav", "m4a", "png", "jpg"],
        },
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
    backendUrl: BACKEND_BASE_URL,
    frontendOrigin,
    projectsRoot: getProjectsRoot(),
  }));
}

/* ------------------------------------------------------------------ */
/* App lifecycle                                                       */
/* ------------------------------------------------------------------ */

app.whenReady().then(async () => {
  registerIpcHandlers();
  try {
    await startBackend();
    await createMainWindow();
  } catch (err) {
    console.error("[desktop] Startup error:", err);
    dialog.showErrorBox("KINO Startup Error", startupErrorDetails(err));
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
  if (!IS_MAC) {
    app.quit();
  }
});
