#!/usr/bin/env node
/**
 * Cross-platform dev launcher for the Electron shell.
 *
 * The old npm script used `env -u ELECTRON_RUN_AS_NODE ... concurrently ...`,
 * which only works in POSIX shells. This launcher:
 *   1. starts the Next.js dev server (frontend/),
 *   2. waits for http://localhost:3000,
 *   3. starts Electron with a clean environment (no ELECTRON_RUN_AS_NODE),
 *   4. tears both down together.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(HERE, "..");
const FRONTEND_DIR = path.resolve(DESKTOP_DIR, "..", "frontend");
const IS_WINDOWS = process.platform === "win32";
const DEV_URL = process.env.KINO_DEV_FRONTEND_URL || "http://localhost:3000";

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child || child.killed) continue;
    try {
      if (IS_WINDOWS && child.pid) {
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      } else {
        child.kill("SIGTERM");
      }
    } catch {
      // already gone
    }
  }
  setTimeout(() => process.exit(code), 400);
}

function childEnv() {
  const env = { ...process.env };
  // Electron refuses to start a UI when this is inherited from a VS Code shell.
  delete env.ELECTRON_RUN_AS_NODE;
  env.NO_PROXY = "localhost,127.0.0.1";
  env.no_proxy = "localhost,127.0.0.1";
  env.KINO_DEV_FRONTEND_URL = DEV_URL;
  return env;
}

function start(cmd, args, options) {
  const child = spawn(cmd, args, { stdio: "inherit", ...options });
  children.push(child);
  child.on("exit", (code) => {
    if (!shuttingDown) shutdown(code ?? 0);
  });
  return child;
}

async function waitForServer(url, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { method: "GET" });
      if (res.ok || res.status === 404) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  const npmCmd = IS_WINDOWS ? "npm.cmd" : "npm";
  console.log(`[dev] Starting Next.js dev server in ${FRONTEND_DIR}`);
  start(npmCmd, ["run", "dev"], {
    cwd: FRONTEND_DIR,
    env: childEnv(),
    shell: IS_WINDOWS,
  });

  const ready = await waitForServer(DEV_URL);
  if (!ready) {
    console.error(`[dev] Next.js dev server did not answer at ${DEV_URL}`);
    shutdown(1);
    return;
  }

  let electronBinary;
  try {
    electronBinary = require("electron");
  } catch (err) {
    console.error("[dev] Electron is not installed. Run: npm --prefix desktop install");
    shutdown(1);
    return;
  }

  console.log("[dev] Starting Electron shell");
  start(electronBinary, [DESKTOP_DIR], { cwd: DESKTOP_DIR, env: childEnv() });
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("exit", () => {
  for (const child of children) {
    if (child && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
  }
});

main();
