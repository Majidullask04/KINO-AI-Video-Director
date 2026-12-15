import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import type { Server as HttpServer } from "node:http";
import path from "node:path";
import chokidar, { type FSWatcher } from "chokidar";
import { WebSocket, WebSocketServer } from "ws";
import { getAugmentedEnv, getProjectsDir, resolveExecutable } from "./env.js";

interface ProjectChannel {
  watcher: FSWatcher;
  clients: Set<WebSocket>;
  debounceTimer: NodeJS.Timeout | null;
  pendingFiles: Set<string>;
}

const channels = new Map<string, ProjectChannel>();
const runningShells = new Map<WebSocket, ChildProcess>();

function getProjectDir(projectId: string): string | null {
  if (!projectId || projectId.includes("..") || projectId.includes("/") || projectId.includes("\\")) {
    return null;
  }
  const root = path.resolve(getProjectsDir());
  const dir = path.resolve(root, projectId);
  if (!dir.startsWith(root + path.sep) || !fs.existsSync(dir)) return null;
  return dir;
}

export function broadcastWorkspaceChanged(projectId: string, file: string) {
  const ch = channels.get(projectId);
  if (!ch) return;
  const payload = JSON.stringify({
    type: "workspace_changed",
    projectId,
    file,
    timestamp: Date.now(),
  });
  for (const ws of ch.clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

function ensureChannel(projectId: string): ProjectChannel | null {
  const existing = channels.get(projectId);
  if (existing) return existing;

  const dir = getProjectDir(projectId);
  if (!dir) return null;

  const watcher = chokidar.watch(
    [
      path.join(dir, "index.html"),
      path.join(dir, "STORYBOARD.md"),
      path.join(dir, "frame.md"),
      path.join(dir, "meta.json"),
      path.join(dir, "assets"),
    ],
    {
      ignoreInitial: true,
      ignored: [/\.git/, /node_modules/, /\.hyperframes\/cache/],
      awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 50 },
    }
  );

  const channel: ProjectChannel = {
    watcher,
    clients: new Set(),
    debounceTimer: null,
    pendingFiles: new Set(),
  };

  watcher.on("all", (_event, changedPath) => {
    const rel = path.relative(dir, changedPath);
    channel.pendingFiles.add(rel);
    if (channel.debounceTimer) clearTimeout(channel.debounceTimer);
    channel.debounceTimer = setTimeout(() => {
      const files = Array.from(channel.pendingFiles);
      channel.pendingFiles.clear();
      broadcastWorkspaceChanged(projectId, files[0] || "index.html");
    }, 250);
  });

  channels.set(projectId, channel);
  return channel;
}

export function attachWebSocketServer(httpServer: HttpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const match = url.pathname.match(/^\/api\/cli\/ws\/([^/]+)$/);
    if (!match) {
      socket.destroy();
      return;
    }
    const projectId = decodeURIComponent(match[1]);
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, projectId);
    });
  });

  wss.on("connection", (ws: WebSocket, projectId: string) => {
    const channel = ensureChannel(projectId);
    if (!channel) {
      ws.send(JSON.stringify({ type: "error", data: `Project "${projectId}" not found` }));
      ws.close();
      return;
    }

    channel.clients.add(ws);
    ws.send(JSON.stringify({ type: "connected", projectId }));

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString("utf-8"));
        if (msg.type === "stop") {
          const proc = runningShells.get(ws);
          if (proc) {
            proc.kill("SIGTERM");
            runningShells.delete(ws);
          }
          return;
        }

        if (msg.type === "run" && typeof msg.command === "string") {
          const projectDir = getProjectDir(projectId);
          if (!projectDir) return;
          const prev = runningShells.get(ws);
          if (prev) prev.kill("SIGTERM");

          const shellBin = resolveExecutable("zsh") || resolveExecutable("bash") || "/bin/sh";
          const proc = spawn(shellBin, ["-lc", msg.command], {
            cwd: projectDir,
            env: getAugmentedEnv(),
            stdio: ["ignore", "pipe", "pipe"],
          });
          runningShells.set(ws, proc);

          proc.stdout?.on("data", (d: Buffer) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "stdout", data: d.toString("utf-8") }));
            }
          });
          proc.stderr?.on("data", (d: Buffer) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "stderr", data: d.toString("utf-8") }));
            }
          });
          proc.on("close", (code) => {
            runningShells.delete(ws);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "exit", code: code ?? 0 }));
            }
          });
        }
      } catch {
        // ignore malformed ws message
      }
    });

    ws.on("close", () => {
      const proc = runningShells.get(ws);
      if (proc) {
        proc.kill("SIGTERM");
        runningShells.delete(ws);
      }
      channel.clients.delete(ws);
      if (channel.clients.size === 0) {
        if (channel.debounceTimer) clearTimeout(channel.debounceTimer);
        void channel.watcher.close();
        channels.delete(projectId);
      }
    });
  });

  return wss;
}
