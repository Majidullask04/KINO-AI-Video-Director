import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Root of KINO-AI-Video-Director repo (or packaged app resources parent). */
export const SERVER_ROOT = path.resolve(__dirname, "..");
export const REPO_ROOT = path.resolve(SERVER_ROOT, "..");

export function getProjectsDir(): string {
  const dir = process.env.KINO_PROJECTS_DIR || path.resolve(REPO_ROOT, "projects");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getAugmentedEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const home = os.homedir();
  const bundledBin = process.env.KINO_BIN_DIR || path.resolve(REPO_ROOT, "bin");
  const extraPaths = [
    path.resolve(SERVER_ROOT, "node_modules/.bin"),
    "/opt/homebrew/opt/ffmpeg-full/bin",
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local/bin"),
    path.join(home, ".npm-global/bin"),
    bundledBin,
  ].filter((p) => fs.existsSync(p));

  const currentPath = process.env.PATH || "";
  const mergedPath = [...extraPaths, ...currentPath.split(path.delimiter).filter(Boolean)]
    .filter((v, idx, arr) => arr.indexOf(v) === idx)
    .join(path.delimiter);

  return {
    ...process.env,
    PATH: mergedPath,
    ...extra,
  };
}

export function resolveExecutable(name: string, env = getAugmentedEnv()): string | null {
  const dirs = (env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const stat = fs.statSync(candidate);
      if (stat.isFile()) return candidate;
    } catch {
      // continue
    }
  }
  return null;
}

export function getBinaryVersion(binPath: string | null, args: string[] = ["--version"]): string | null {
  if (!binPath) return null;
  try {
    const out = execFileSync(binPath, args, {
      encoding: "utf-8",
      timeout: 3000,
      env: getAugmentedEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.split(/\r?\n/)[0]?.trim() || null;
  } catch {
    return null;
  }
}

export function isStorageWritable(): boolean {
  try {
    const dir = getProjectsDir();
    const probe = path.join(dir, `.kino_write_probe_${process.pid}`);
    fs.writeFileSync(probe, "ok", "utf-8");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

export interface DetectedAgent {
  id: string;
  name: string;
  available: boolean;
  path?: string;
  version?: string;
}

export async function detectLocalAgents(): Promise<DetectedAgent[]> {
  const env = getAugmentedEnv();
  const cliIds = [
    { id: "claude", name: "Claude Code" },
    { id: "opencode", name: "OpenCode" },
    { id: "gemini", name: "Gemini CLI" },
    { id: "codex", name: "OpenAI Codex" },
  ];

  const results: DetectedAgent[] = cliIds.map(({ id, name }) => {
    const binPath = resolveExecutable(id, env);
    return {
      id,
      name,
      available: Boolean(binPath),
      ...(binPath ? { path: binPath } : {}),
    };
  });

  // Check Ollama locally (non-blocking 800ms timeout)
  let ollamaAvailable = false;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const res = await fetch("http://127.0.0.1:11434/api/tags", { signal: controller.signal });
    clearTimeout(timer);
    ollamaAvailable = res.ok;
  } catch {
    ollamaAvailable = false;
  }
  results.push({ id: "ollama", name: "Ollama Local", available: ollamaAvailable });

  return results;
}

export function getHyperframesVersion(): string {
  try {
    const pkgPath = path.resolve(SERVER_ROOT, "node_modules/hyperframes/package.json");
    const raw = fs.readFileSync(pkgPath, "utf-8");
    return JSON.parse(raw).version || "0.10.45";
  } catch {
    return "0.10.45";
  }
}

export function getHyperframesBin(): string {
  const localBin = path.resolve(SERVER_ROOT, "node_modules/.bin/hyperframes");
  if (fs.existsSync(localBin)) return localBin;
  return resolveExecutable("hyperframes") || "hyperframes";
}
