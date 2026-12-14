#!/usr/bin/env node
/**
 * OS-agnostic Next.js static export builder.
 *
 * The Electron shell serves `frontend/out/` on http://127.0.0.1:<port> and expects
 * the FastAPI backend on http://127.0.0.1:8001, so the API base URL is baked into
 * the bundle here instead of relying on a shell-level `FOO=bar cmd` prefix
 * (which does not work on Windows / cmd.exe).
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const BACKEND_URL = process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8001";

const env = {
  ...process.env,
  NEXT_EXPORT: "1",
  NEXT_PUBLIC_API_URL: BACKEND_URL,
  NEXT_TELEMETRY_DISABLED: "1",
};

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
console.log(`[build-frontend] NEXT_EXPORT=1 NEXT_PUBLIC_API_URL=${BACKEND_URL}`);

const res = spawnSync(npmCmd, ["--prefix", path.join(REPO_ROOT, "frontend"), "run", "build"], {
  cwd: REPO_ROOT,
  env,
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (res.error) {
  console.error(`[build-frontend] failed to launch npm: ${res.error.message}`);
  process.exit(1);
}
process.exit(res.status ?? 1);
