#!/usr/bin/env node
/**
 * Populates `bin/` with the platform ffmpeg/ffprobe sidecars that
 * desktop/package.json ships via electron-builder `extraResources`.
 *
 *   node scripts/fetch-ffmpeg.mjs [--force]
 *
 * Resolution order for each binary:
 *   1. already present in bin/            (kept as-is)
 *   2. an existing install on PATH         (copied, symlinks resolved)
 *   3. Homebrew / winget well-known paths
 *
 * If nothing is found the script fails with install instructions instead of
 * shipping a package with a broken media pipeline.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const BIN_DIR = process.env.KINO_BIN_DIR || path.join(REPO_ROOT, "bin");
const FORCE = process.argv.includes("--force");
const IS_WINDOWS = process.platform === "win32";
const EXT = IS_WINDOWS ? ".exe" : "";

const TOOLS = [
  {
    name: "ffmpeg",
    hints: IS_WINDOWS
      ? ["C:\\ffmpeg\\bin\\ffmpeg.exe", "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe"]
      : ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"],
  },
  {
    name: "ffprobe",
    hints: IS_WINDOWS
      ? ["C:\\ffmpeg\\bin\\ffprobe.exe", "C:\\ProgramData\\chocolatey\\bin\\ffprobe.exe"]
      : ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe", "/usr/bin/ffprobe"],
  },
];

function log(msg) {
  console.log(`[fetch-ffmpeg] ${msg}`);
}

function findOnPath(binary) {
  const exts = IS_WINDOWS ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, binary + ext);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // unreadable dir, keep looking
      }
    }
  }
  return null;
}

function copyBinary(source, target) {
  const resolved = fs.realpathSync(source);
  try {
    // Replace the link itself rather than writing through it.
    if (fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target);
  } catch {
    // target absent: nothing to remove
  }
  fs.copyFileSync(resolved, target);
  if (!IS_WINDOWS) fs.chmodSync(target, 0o755);
}

function verify(target) {
  const res = spawnSync(target, ["-version"], { encoding: "utf8" });
  if (res.status !== 0) return null;
  return (res.stdout || "").split("\n")[0].trim();
}

function main() {
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const missing = [];

  for (const tool of TOOLS) {
    const target = path.join(BIN_DIR, tool.name + EXT);
    const exists = fs.existsSync(target);
    const isSymlink = exists && fs.lstatSync(target).isSymbolicLink();

    // Symlinks are materialised: a link into backend/venv or Homebrew dangles
    // once the app is packaged, breaking the media pipeline on other machines.
    if (exists && !isSymlink && !FORCE) {
      log(`${tool.name}: present (${verify(target) || "unverified"})`);
      continue;
    }

    if (isSymlink) {
      try {
        if (fs.statSync(target).isFile()) {
          copyBinary(fs.realpathSync(target), target);
          log(`${tool.name}: materialised symlink -> ${verify(target) || "unverified"}`);
          continue;
        }
      } catch {
        log(`${tool.name}: broken symlink, searching for a real binary`);
      }
    }

    let source = findOnPath(tool.name);
    if (!source) {
      source = tool.hints.find((hint) => fs.existsSync(hint)) || null;
    }
    if (!source) {
      missing.push(tool.name);
      continue;
    }

    try {
      copyBinary(source, target);
      log(`${tool.name}: copied ${source} -> ${target} (${verify(target) || "unverified"})`);
    } catch (err) {
      missing.push(`${tool.name} (${err.message})`);
    }
  }

  if (missing.length) {
    console.error(
      `[fetch-ffmpeg] Missing: ${missing.join(", ")}\n` +
        `  macOS:  brew install ffmpeg\n` +
        `  Windows: winget install Gyan.FFmpeg   (or set KINO_BIN_DIR to a folder containing ffmpeg.exe/ffprobe.exe)\n` +
        `  Then re-run: npm run fetch:ffmpeg`
    );
    process.exit(1);
  }

  log(`Sidecars ready in ${BIN_DIR}`);
}

main();
