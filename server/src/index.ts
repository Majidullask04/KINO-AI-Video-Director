import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { Server as HttpServer } from "node:http";
import path from "node:path";
import { serve } from "@hono/node-server";
import { getHyperframeRuntimeScript } from "@hyperframes/core";
import { createStudioApi } from "@hyperframes/studio-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { transcribe } from "hyperframes/api";
import { createAgentRouter, createIngestRouter } from "./agent.js";
import {
  detectLocalAgents,
  getAugmentedEnv,
  getBinaryVersion,
  getHyperframesBin,
  getHyperframesVersion,
  getProjectsDir,
  isStorageWritable,
  resolveExecutable,
} from "./env.js";
import { createKinoStudioAdapter } from "./studioAdapter.js";
import { buildProjectTimeline, probeMediaFile } from "./timeline.js";
import { attachWebSocketServer, broadcastWorkspaceChanged } from "./watcher.js";

const PORT = Number(process.env.KINO_SERVER_PORT || process.env.PORT || 8001);
const HOST = process.env.KINO_SERVER_HOST || "127.0.0.1";

const ALLOWED_ORIGINS = new Set([
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:3847",
  "http://127.0.0.1:3847",
  `http://127.0.0.1:${PORT}`,
  `http://localhost:${PORT}`,
]);

const ALLOWED_HOSTS = [
  "localhost:3000",
  "127.0.0.1:3000",
  "localhost:3847",
  "127.0.0.1:3847",
  `127.0.0.1:${PORT}`,
  `localhost:${PORT}`,
];

function safeProjectId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || `kino-${crypto.randomBytes(3).toString("hex")}`;
}

function getSafeProjectPath(projectId: string): string | null {
  if (!projectId || projectId.includes("..") || projectId.includes("/") || projectId.includes("\\")) {
    return null;
  }
  const root = path.resolve(getProjectsDir());
  const dir = path.resolve(root, projectId);
  if (!dir.startsWith(root + path.sep)) return null;
  return dir;
}

const app = new Hono();

app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return "*";
      if (ALLOWED_ORIGINS.has(origin) || origin.startsWith("http://127.0.0.1:") || origin.startsWith("http://localhost:")) {
        return origin;
      }
      return ALLOWED_ORIGINS.values().next().value || "*";
    },
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Requested-With"],
    credentials: true,
  })
);

app.get("/api/health", async (c) => {
  const ffmpegPath = resolveExecutable("ffmpeg");
  const ffmpegVersion = getBinaryVersion(ffmpegPath, ["-version"]);
  const agents = await detectLocalAgents();
  return c.json({
    status: "ok",
    engine: "hyperframes-node",
    storage_writable: isStorageWritable(),
    projects_dir: getProjectsDir(),
    node_version: process.version,
    ffmpeg_available: Boolean(ffmpegPath),
    ffmpeg_path: ffmpegPath,
    ffmpeg_version: ffmpegVersion,
    hyperframes_version: getHyperframesVersion(),
    detected_agents: agents,
  });
});

app.get("/api/runtime.js", (c) => {
  const script = getHyperframeRuntimeScript();
  return c.body(script, 200, {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": "no-store",
  });
});

// KINO-specific project & timeline endpoints
const kinoProjects = new Hono();

kinoProjects.get("/", (c) => {
  const root = getProjectsDir();
  if (!fs.existsSync(root)) return c.json({ projects: [] });
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const list = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("."))
    .map((e) => {
      const timeline = buildProjectTimeline(e.name);
      const dir = path.join(root, e.name);
      const stat = fs.statSync(dir);
      return {
        id: e.name,
        name: timeline?.name || e.name,
        aspectRatio: timeline?.aspectRatio || "16:9",
        width: timeline?.width || 1920,
        height: timeline?.height || 1080,
        fps: timeline?.fps || 30,
        duration: timeline?.duration || 10,
        clipCount: timeline?.clips.length || 0,
        assetCount: timeline?.assets.length || 0,
        updatedAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));

  return c.json({ projects: list });
});

kinoProjects.post("/", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const requestedName = String(body.name || body.title || "Untitled Film").trim();
  const projectId = safeProjectId(String(body.id || requestedName));
  const aspectRatio = String(body.aspectRatio || "16:9");
  const fps = Number(body.fps || 30);
  const dims =
    aspectRatio === "9:16"
      ? { width: 1080, height: 1920 }
      : aspectRatio === "1:1"
        ? { width: 1080, height: 1080 }
        : { width: 1920, height: 1080 };

  const root = getProjectsDir();
  const projectDir = getSafeProjectPath(projectId);
  if (!projectDir) return c.json({ error: "Invalid project id" }, 400);

  if (!fs.existsSync(projectDir)) {
    const bin = getHyperframesBin();
    try {
      execFileSync(bin, ["init", projectId], {
        cwd: root,
        env: getAugmentedEnv(),
        timeout: 15000,
      });
    } catch {
      fs.mkdirSync(projectDir, { recursive: true });
    }
  }

  fs.mkdirSync(path.join(projectDir, "assets"), { recursive: true });

  const metaPath = path.join(projectDir, "meta.json");
  const meta = {
    id: projectId,
    name: requestedName,
    aspectRatio,
    width: dims.width,
    height: dims.height,
    fps,
    duration: Number(body.duration || 12),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf-8");

  const indexPath = path.join(projectDir, "index.html");
  if (!fs.existsSync(indexPath)) {
    const starterHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>${requestedName.replace(/</g, "&lt;")}</title>
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.12.7/dist/gsap.min.js"></script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: ${dims.width}px; height: ${dims.height}px; overflow: hidden; background: #0B0D10; color: #F3F4F6; font-family: system-ui, -apple-system, sans-serif; }
    #root { position: relative; width: 100%; height: 100%; overflow: hidden; }
    .clip { position: absolute; inset: 0; }
  </style>
</head>
<body>
  <div id="root" data-width="${dims.width}" data-height="${dims.height}" data-fps="${fps}">
    <div id="intro-title" class="clip" data-start="0" data-duration="5" style="display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;">
      <h1 style="font-size:64px;font-weight:700;letter-spacing:-0.02em;">${requestedName.replace(/</g, "&lt;")}</h1>
      <p style="font-size:24px;color:#9CA3AF;">Directed with HyperFrames + KINO</p>
    </div>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    tl.fromTo("#intro-title", { opacity: 0, y: 20 }, { opacity: 1, y: 0, duration: 0.8 }, 0);
    window.__timelines = window.__timelines || {};
    window.__timelines["main"] = tl;
  </script>
</body>
</html>
`;
    fs.writeFileSync(indexPath, starterHtml, "utf-8");
  }

  const timeline = buildProjectTimeline(projectId);
  return c.json({ ok: true, project: meta, timeline }, 201);
});

kinoProjects.get("/:id", (c) => {
  const id = c.req.param("id");
  const timeline = buildProjectTimeline(id);
  if (!timeline) return c.json({ error: "Project not found" }, 404);
  return c.json(timeline);
});

kinoProjects.get("/:id/timeline", (c) => {
  const id = c.req.param("id");
  const timeline = buildProjectTimeline(id);
  if (!timeline) return c.json({ error: "Project not found" }, 404);
  return c.json(timeline);
});

kinoProjects.delete("/:id", (c) => {
  const id = c.req.param("id");
  const dir = getSafeProjectPath(id);
  if (!dir || !fs.existsSync(dir)) return c.json({ error: "Project not found" }, 404);
  fs.rmSync(dir, { recursive: true, force: true });
  return c.json({ ok: true, id });
});

kinoProjects.post("/:id/assets", async (c) => {
  const id = c.req.param("id");
  const dir = getSafeProjectPath(id);
  if (!dir || !fs.existsSync(dir)) return c.json({ error: "Project not found" }, 404);

  const formData = await c.req.formData().catch(() => null);
  const file = formData?.get("file");
  if (!file || !(file instanceof File)) {
    return c.json({ error: "Missing multipart 'file' field" }, 400);
  }

  const safeName = path
    .basename(file.name)
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+/, "");
  const finalName = `${crypto.randomBytes(2).toString("hex")}_${safeName || "upload.bin"}`;
  const assetsDir = path.join(dir, "assets");
  fs.mkdirSync(assetsDir, { recursive: true });
  const destPath = path.join(assetsDir, finalName);

  const buf = Buffer.from(await file.arrayBuffer());
  fs.writeFileSync(destPath, buf);

  const ext = path.extname(finalName).toLowerCase();
  const mediaType = [".mp3", ".wav", ".aac", ".m4a", ".ogg", ".flac"].includes(ext)
    ? "audio"
    : [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"].includes(ext)
      ? "image"
      : "video";

  const probed = mediaType === "video" || mediaType === "audio" ? probeMediaFile(destPath) : {};
  broadcastWorkspaceChanged(id, `assets/${finalName}`);

  return c.json({
    ok: true,
    filename: finalName,
    relativePath: `assets/${finalName}`,
    mediaType,
    sizeBytes: buf.byteLength,
    ...probed,
    url: `/api/projects/${encodeURIComponent(id)}/files/assets/${encodeURIComponent(finalName)}`,
  });
});

kinoProjects.post("/:id/transcribe", async (c) => {
  const id = c.req.param("id");
  const dir = getSafeProjectPath(id);
  if (!dir || !fs.existsSync(dir)) return c.json({ error: "Project not found" }, 404);

  const body = await c.req.json().catch(() => ({}));
  const filename = path.basename(String(body.filename || body.asset_filename || ""));
  if (!filename) return c.json({ error: "filename is required" }, 400);

  const inputPath = path.join(dir, "assets", filename);
  if (!fs.existsSync(inputPath)) return c.json({ error: "Asset not found" }, 404);

  try {
    const result = await transcribe({
      input: inputPath,
      dir,
      language: body.language ? String(body.language) : undefined,
    });
    broadcastWorkspaceChanged(id, "transcript.json");
    return c.json({ ok: true, result });
  } catch (err) {
    return c.json(
      { error: err instanceof Error ? err.message : "Transcription failed" },
      500
    );
  }
});

app.route("/api/kino/projects", kinoProjects);
app.route("/api/agent", createAgentRouter());
app.route("/api/ingest", createIngestRouter());

// Mount official @hyperframes/studio-server API at /api
const studioAdapter = createKinoStudioAdapter();
const studioApi = createStudioApi(studioAdapter, {
  allowedHosts: ALLOWED_HOSTS,
  sandboxThumbnailCaptures: false,
  sandboxDirectOpens: false,
  refuseOtherSitesPlainFileLoads: false,
});
app.route("/api", studioApi);

const server = serve(
  {
    fetch: app.fetch,
    port: PORT,
    hostname: HOST,
  },
  (info) => {
    console.log(`[kino-server] HyperFrames Studio Server listening on http://${HOST}:${info.port}`);
    console.log(`[kino-server] Projects root: ${getProjectsDir()}`);
  }
);

attachWebSocketServer(server as unknown as HttpServer);

const shutdown = () => {
  console.log("[kino-server] Shutting down...");
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
