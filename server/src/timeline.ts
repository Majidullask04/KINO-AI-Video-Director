import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CANVAS_DIMENSIONS, extractCompositionMetadata, parseHtml } from "@hyperframes/parsers";
import { getAugmentedEnv, getProjectsDir, resolveExecutable } from "./env.js";

export interface KinoTimelineClip {
  id: string;
  hfId?: string;
  trackId: "T0" | "T1" | "T2" | "T3";
  type: "video" | "image" | "audio" | "text" | "composition";
  name: string;
  start: number;
  duration: number;
  end: number;
  src?: string;
  text?: string;
  style?: Record<string, string>;
}

export interface KinoAssetInfo {
  id: string;
  filename: string;
  relativePath: string;
  mediaType: "video" | "audio" | "image";
  sizeBytes: number;
  duration?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  url: string;
}

export interface KinoTimelinePayload {
  projectId: string;
  name: string;
  width: number;
  height: number;
  fps: number;
  aspectRatio: string;
  duration: number;
  tracks: {
    T0: KinoTimelineClip[];
    T1: KinoTimelineClip[];
    T2: KinoTimelineClip[];
    T3: KinoTimelineClip[];
  };
  clips: KinoTimelineClip[];
  assets: KinoAssetInfo[];
  rawHtml: string;
}

const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".heic"]);
const AUDIO_EXTS = new Set([".mp3", ".wav", ".aac", ".m4a", ".ogg", ".flac"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".mkv", ".avi"]);

export function probeMediaFile(filePath: string): {
  duration?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
} {
  const ffprobe = resolveExecutable("ffprobe");
  if (!ffprobe || !fs.existsSync(filePath)) return {};
  try {
    const out = execFileSync(
      ffprobe,
      ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
      { encoding: "utf-8", timeout: 4000, env: getAugmentedEnv() }
    );
    const parsed = JSON.parse(out);
    const streams: Array<{ codec_type?: string; width?: number; height?: number }> = parsed.streams || [];
    const videoStream = streams.find((s) => s.codec_type === "video");
    const audioStream = streams.find((s) => s.codec_type === "audio");
    const dur = parsed.format?.duration ? parseFloat(parsed.format.duration) : undefined;
    return {
      duration: Number.isFinite(dur) ? dur : undefined,
      width: videoStream?.width,
      height: videoStream?.height,
      hasAudio: Boolean(audioStream),
    };
  } catch {
    return {};
  }
}

export function scanProjectAssets(projectId: string, projectDir: string): KinoAssetInfo[] {
  const assetsDir = path.join(projectDir, "assets");
  if (!fs.existsSync(assetsDir)) return [];
  const files = fs.readdirSync(assetsDir, { withFileTypes: true });
  const results: KinoAssetInfo[] = [];

  for (const entry of files) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const ext = path.extname(entry.name).toLowerCase();
    let mediaType: "video" | "audio" | "image" | null = null;
    if (VIDEO_EXTS.has(ext)) mediaType = "video";
    else if (AUDIO_EXTS.has(ext)) mediaType = "audio";
    else if (IMAGE_EXTS.has(ext)) mediaType = "image";
    if (!mediaType) continue;

    const fullPath = path.join(assetsDir, entry.name);
    const stat = fs.statSync(fullPath);
    const probed = mediaType === "video" || mediaType === "audio" ? probeMediaFile(fullPath) : {};

    results.push({
      id: entry.name,
      filename: entry.name,
      relativePath: `assets/${entry.name}`,
      mediaType,
      sizeBytes: stat.size,
      ...probed,
      url: `/api/projects/${encodeURIComponent(projectId)}/files/assets/${encodeURIComponent(entry.name)}`,
    });
  }

  return results;
}

function classifyTrack(el: Record<string, unknown>, index: number): {
  trackId: "T0" | "T1" | "T2" | "T3";
  type: KinoTimelineClip["type"];
} {
  const rawType = String(el.type || "").toLowerCase();
  const trackHint = String(el.track || el.layer || "").toUpperCase();
  if (trackHint === "T0" || trackHint === "T1" || trackHint === "T2" || trackHint === "T3") {
    const mappedType: KinoTimelineClip["type"] =
      rawType === "audio"
        ? "audio"
        : rawType === "text"
          ? "text"
          : rawType === "image"
            ? "image"
            : rawType === "video"
              ? "video"
              : "composition";
    return { trackId: trackHint, type: mappedType };
  }
  if (rawType === "audio") return { trackId: "T3", type: "audio" };
  if (rawType === "text") return { trackId: "T0", type: "text" };
  if (rawType === "image") return { trackId: index > 0 ? "T2" : "T1", type: "image" };
  if (rawType === "video") return { trackId: "T1", type: "video" };
  return { trackId: "T1", type: "composition" };
}

export function buildProjectTimeline(projectId: string): KinoTimelinePayload | null {
  const root = path.resolve(getProjectsDir());
  const projectDir = path.resolve(root, projectId);
  if (!projectDir.startsWith(root + path.sep) || !fs.existsSync(projectDir)) {
    return null;
  }

  const indexPath = path.join(projectDir, "index.html");
  const rawHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, "utf-8") : "";

  let meta: Record<string, unknown> = {};
  const metaPath = path.join(projectDir, "meta.json");
  if (fs.existsSync(metaPath)) {
    try {
      meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
    } catch {
      meta = {};
    }
  }

  let parsedElements: Array<Record<string, unknown>> = [];
  let width = Number(meta.width) || 1920;
  let height = Number(meta.height) || 1080;
  let fps = Number(meta.fps) || 30;
  let compDuration = Number(meta.duration) || 0;

  if (rawHtml.trim()) {
    try {
      const parsed = parseHtml(rawHtml);
      parsedElements = (parsed.elements || []) as unknown as Array<Record<string, unknown>>;
      if (parsed.resolution && parsed.resolution in CANVAS_DIMENSIONS) {
        const dims = CANVAS_DIMENSIONS[parsed.resolution];
        width = dims.width || width;
        height = dims.height || height;
      }
    } catch (err) {
      console.warn("[kino-timeline] parseHtml warning:", err);
    }

    try {
      const compMeta = extractCompositionMetadata(rawHtml);
      if (compMeta.compositionDuration) {
        compDuration = Math.max(compDuration, Number(compMeta.compositionDuration) || 0);
      }
    } catch {
      // optional metadata
    }
  }

  const tracks: KinoTimelinePayload["tracks"] = { T0: [], T1: [], T2: [], T3: [] };
  const clips: KinoTimelineClip[] = [];

  parsedElements.forEach((el, idx) => {
    const start = Number(el.startTime ?? el.start ?? 0) || 0;
    const duration = Math.max(0.1, Number(el.duration ?? 5) || 5);
    const { trackId, type } = classifyTrack(el, idx);
    const id = String(el.id || el.hfId || `clip-${idx + 1}`);
    const name = String(el.name || el.label || el.text || el.src || id).slice(0, 80);

    const clip: KinoTimelineClip = {
      id,
      ...(typeof el.hfId === "string" ? { hfId: el.hfId } : {}),
      trackId,
      type,
      name,
      start,
      duration,
      end: start + duration,
      ...(typeof el.src === "string" ? { src: el.src } : {}),
      ...(typeof el.text === "string" ? { text: el.text } : {}),
    };
    tracks[trackId].push(clip);
    clips.push(clip);
    compDuration = Math.max(compDuration, clip.end);
  });

  const aspectRatio =
    typeof meta.aspectRatio === "string"
      ? meta.aspectRatio
      : height > width
        ? "9:16"
        : width === height
          ? "1:1"
          : "16:9";

  return {
    projectId,
    name: String(meta.name || meta.title || projectId),
    width,
    height,
    fps,
    aspectRatio,
    duration: Math.max(compDuration, 10),
    tracks,
    clips,
    assets: scanProjectAssets(projectId, projectDir),
    rawHtml,
  };
}
