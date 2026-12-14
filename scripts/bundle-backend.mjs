#!/usr/bin/env node
/**
 * Packages the FastAPI backend into a self-contained runtime for the desktop app.
 *
 *   node scripts/bundle-backend.mjs [--force] [--no-whisper] [--venv-only]
 *
 * Output (consumed by desktop/main.ts and electron-builder `extraResources`):
 *   desktop/resources/backend-bin/kino-backend/            <- PyInstaller --onedir
 *     kino-backend (+ _internal/...)                        macOS / Linux
 *     kino-backend.exe                                      Windows
 *
 * Environment:
 *   KINO_BUNDLE_SKIP_WHISPER=1  Skip openai-whisper (pulls torch, ~1-2 GB)
 *   KINO_BUNDLE_PYTHON=<path>   Interpreter used to create the build venv
 *   KINO_BUNDLE_FORCE=1         Rebuild even when the output looks current
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend");
const BUILD_DIR = path.join(BACKEND_DIR, ".pyinstaller");
const VENV_DIR = path.join(BUILD_DIR, "venv");
const WORK_DIR = path.join(BUILD_DIR, "build");
const SPEC_DIR = path.join(BUILD_DIR, "spec");
const DIST_DIR = path.join(REPO_ROOT, "desktop", "resources", "backend-bin");
const APP_NAME = "kino-backend";
const IS_WINDOWS = process.platform === "win32";
const IS_MAC = process.platform === "darwin";

const argv = process.argv.slice(2);
const FORCE = argv.includes("--force") || process.env.KINO_BUNDLE_FORCE === "1";
const SKIP_WHISPER =
  argv.includes("--no-whisper") || process.env.KINO_BUNDLE_SKIP_WHISPER === "1";
const VENV_ONLY = argv.includes("--venv-only");

function log(msg) {
  console.log(`[bundle-backend] ${msg}`);
}

function fail(msg, code = 1) {
  console.error(`[bundle-backend] ERROR: ${msg}`);
  process.exit(code);
}

function run(command, args, options = {}) {
  log(`$ ${command} ${args.join(" ")}`);
  const res = spawnSync(command, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: { ...process.env, ...(options.env || {}) },
    shell: IS_WINDOWS && !command.endsWith(".exe") ? false : false,
  });
  if (res.error) fail(`${command} failed: ${res.error.message}`);
  if (typeof res.status === "number" && res.status !== 0) {
    if (options.optional) {
      log(`${command} exited ${res.status} (optional step, continuing)`);
      return false;
    }
    fail(`${command} exited with code ${res.status}`);
  }
  return true;
}

function venvPythonPath() {
  return IS_WINDOWS
    ? path.join(VENV_DIR, "Scripts", "python.exe")
    : path.join(VENV_DIR, "bin", "python");
}

function findSystemPython() {
  if (process.env.KINO_BUNDLE_PYTHON) return process.env.KINO_BUNDLE_PYTHON;
  const candidates = IS_WINDOWS
    ? [
        path.join(BACKEND_DIR, "venv", "Scripts", "python.exe"),
        "py",
        "python",
      ]
    : [
        path.join(BACKEND_DIR, "venv", "bin", "python"),
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "python3",
      ];
  for (const candidate of candidates) {
    if (candidate.includes(path.sep) || candidate === "py") {
      if (candidate === "py" || fs.existsSync(candidate)) {
        const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
        if (probe.status === 0) return candidate;
      }
      continue;
    }
    const probe = spawnSync(candidate, ["--version"], { encoding: "utf8" });
    if (probe.status === 0) return candidate;
  }
  return null;
}

function hasCommand(cmd) {
  const probe = spawnSync(cmd, ["--version"], { encoding: "utf8" });
  return probe.status === 0;
}

function outputBinaryPath() {
  return path.join(DIST_DIR, APP_NAME, IS_WINDOWS ? `${APP_NAME}.exe` : APP_NAME);
}

function newestSourceMtime() {
  let newest = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "venv" || entry.name === ".pyinstaller" || entry.name === "__pycache__") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".py") || entry.name.endsWith(".txt")) {
        const { mtimeMs } = fs.statSync(full);
        if (mtimeMs > newest) newest = mtimeMs;
      }
    }
  };
  walk(BACKEND_DIR);
  return newest;
}

function isUpToDate() {
  const bin = outputBinaryPath();
  if (!fs.existsSync(bin)) return false;
  try {
    return fs.statSync(bin).mtimeMs > newestSourceMtime();
  } catch {
    return false;
  }
}

/** requirements.txt minus the packages we consciously exclude. */
function writeFilteredRequirements() {
  const source = fs.readFileSync(path.join(BACKEND_DIR, "requirements.txt"), "utf8");
  const lines = source.split(/\r?\n/);
  const kept = lines.filter((line) => {
    const t = line.trim().toLowerCase();
    if (!t || t.startsWith("#")) return true;
    if (SKIP_WHISPER && t.startsWith("openai-whisper")) return false;
    // Test tooling does not belong in the shipped runtime.
    if (t.startsWith("pytest")) return false;
    return true;
  });
  const target = path.join(BUILD_DIR, "requirements.bundle.txt");
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.writeFileSync(target, kept.join("\n"));
  return target;
}

/* ---------------------------------------------------------------- */
/* 1. Build environment                                              */
/* ---------------------------------------------------------------- */

function ensureBuildVenv() {
  if (fs.existsSync(venvPythonPath())) {
    log(`Reusing build venv at ${VENV_DIR}`);
    return;
  }
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const systemPython = findSystemPython();
  if (!systemPython) fail("No Python interpreter found. Install Python 3.11+ or set KINO_BUNDLE_PYTHON.");

  if (hasCommand("uv")) {
    run("uv", ["venv", "--python", systemPython, VENV_DIR]);
  } else {
    run(systemPython, ["-m", "venv", VENV_DIR]);
  }
  if (!fs.existsSync(venvPythonPath())) fail(`Failed to create build venv at ${VENV_DIR}`);
}

function installDependencies() {
  const reqFile = writeFilteredRequirements();
  const python = venvPythonPath();
  if (hasCommand("uv")) {
    run("uv", ["pip", "install", "--python", python, "--upgrade", "pip", "setuptools", "wheel"], {
      optional: true,
    });
    run("uv", ["pip", "install", "--python", python, "-r", reqFile]);
    run("uv", ["pip", "install", "--python", python, "pyinstaller>=6.10.0"]);
  } else {
    run(python, ["-m", "pip", "install", "--upgrade", "pip", "setuptools", "wheel"]);
    run(python, ["-m", "pip", "install", "-r", reqFile]);
    run(python, ["-m", "pip", "install", "pyinstaller>=6.10.0"]);
  }
}

/* ---------------------------------------------------------------- */
/* 2. PyInstaller                                                    */
/* ---------------------------------------------------------------- */

function buildArgs() {
  const sep = path.delimiter;
  const addData = (from, to) => ["--add-data", `${from}${sep}${to}`];

  const hiddenImports = [
    // uvicorn loads its loops/protocols by string at runtime.
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "websockets",
    "websockets.legacy",
    "websockets.legacy.server",
    "h11",
    "anyio._backends._asyncio",
    "sqlalchemy",
    // Backend routers are imported dynamically through the include_router calls.
    "backend.main",
    "backend.paths",
    "backend.agent.routes",
    "backend.cli.routes",
    "backend.cli.runner",
    "backend.cli.plans",
    "backend.hyperframes.routes",
    "backend.hyperframes.parser",
    "backend.hyperframes.composition",
    "backend.ingest.routes",
    "backend.ingest.ytdlp_service",
    "backend.projects.routes",
    "backend.projects.manager",
    "backend.skills.routes",
    "backend.skills.worker",
    "backend.db.firebase",
    "backend.db",
    "scenedetect",
    "cv2",
    "yt_dlp",
    "firebase_admin",
  ];

  if (!SKIP_WHISPER) hiddenImports.push("whisper");

  const args = [
    "-m",
    "PyInstaller",
    "--noconfirm",
    "--clean",
    "--onedir",
    "--name",
    APP_NAME,
    "--distpath",
    DIST_DIR,
    "--workpath",
    WORK_DIR,
    "--specpath",
    SPEC_DIR,
    "--paths",
    REPO_ROOT,
    "--collect-submodules",
    "backend",
    "--collect-submodules",
    "uvicorn",
    "--collect-submodules",
    "firebase_admin",
    "--collect-submodules",
    "scenedetect",
    "--collect-submodules",
    "yt_dlp",
    "--collect-data",
    "scenedetect",
    "--collect-data",
    "yt_dlp",
  ];

  if (!SKIP_WHISPER) {
    args.push("--collect-all", "whisper");
  }

  for (const mod of hiddenImports) {
    args.push("--hidden-import", mod);
  }

  // Bundled assets the runtime reads from disk (ffmpeg-skill CLI + registry presets).
  const skillDir = path.join(BACKEND_DIR, "skills", "ffmpeg-skill");
  if (fs.existsSync(skillDir)) {
    args.push(...addData(skillDir, path.join("backend", "skills", "ffmpeg-skill")));
  }
  const staticDir = path.join(BACKEND_DIR, "static");
  if (fs.existsSync(staticDir)) {
    args.push(...addData(staticDir, path.join("backend", "static")));
  }

  // Keep the shipped runtime lean: drop test/dev payloads.
  for (const excl of ["pytest", "tkinter", "matplotlib", "IPython", "notebook"]) {
    args.push("--exclude-module", excl);
  }

  args.push(path.join(BACKEND_DIR, "desktop_entry.py"));
  return args;
}

function runPyInstaller() {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  run(venvPythonPath(), buildArgs());
  const bin = outputBinaryPath();
  if (!fs.existsSync(bin)) fail(`PyInstaller finished but ${bin} is missing.`);
  if (!IS_WINDOWS) {
    try {
      fs.chmodSync(bin, 0o755);
    } catch {
      // best effort
    }
  }
  log(`Backend bundle ready: ${bin}`);
}

/**
 * Writes the non-secret runtime config the packaged backend needs (Firebase
 * project id for ID-token verification, preferred port). Only whitelisted keys
 * are copied, so API keys / service-account paths never leave the dev machine.
 */
function writePackagedRuntimeConfig() {
  const WHITELIST = ["FIREBASE_PROJECT_ID", "NEXT_PUBLIC_FIREBASE_PROJECT_ID", "KINO_PORT"];
  const envPath = path.join(BACKEND_DIR, ".env");
  const collected = {};

  if (fs.existsSync(envPath)) {
    for (const raw of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const [rawKey, ...rest] = line.split("=");
      const key = rawKey.trim();
      if (!WHITELIST.includes(key)) continue;
      collected[key] = rest.join("=").trim().replace(/^["']|["']$/g, "");
    }
  }
  for (const key of WHITELIST) {
    if (process.env[key]) collected[key] = process.env[key];
  }

  const target = path.join(DIST_DIR, "backend.env");
  const body = Object.entries(collected)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
  fs.writeFileSync(target, body ? `${body}\n` : "");
  log(
    Object.keys(collected).length
      ? `Packaged runtime config: ${Object.keys(collected).join(", ")}`
      : "Packaged runtime config: empty (protected routes need FIREBASE_PROJECT_ID)"
  );
}

function describeSize() {
  const target = path.join(DIST_DIR, APP_NAME);
  if (!fs.existsSync(target)) return;
  const walked = spawnSync("du", ["-sh", target], { encoding: "utf8" });
  if (walked.status === 0) log(`Bundle size: ${walked.stdout.trim().split("\t")[0]}`);
}

/* ---------------------------------------------------------------- */
/* main                                                              */
/* ---------------------------------------------------------------- */

function main() {
  if (IS_MAC && process.arch !== "arm64" && process.arch !== "x64") {
    log(`Unsupported macOS arch ${process.arch}`);
  }
  log(`Platform: ${process.platform}/${process.arch}`);
  log(`Whisper transcription: ${SKIP_WHISPER ? "excluded" : "included"}`);

  if (!FORCE && isUpToDate() && !VENV_ONLY) {
    log("Bundle is newer than backend sources — skipping rebuild (use --force to override).");
    writePackagedRuntimeConfig();
    describeSize();
    return;
  }

  ensureBuildVenv();
  installDependencies();
  if (VENV_ONLY) {
    log(`Venv-only build complete: ${venvPythonPath()}`);
    return;
  }

  runPyInstaller();
  writePackagedRuntimeConfig();
  describeSize();
  log("Done. `npm --prefix desktop run build:mac|build:win` will embed this runtime.");
}

main();
