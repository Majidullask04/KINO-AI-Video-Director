"use client";

import { authFetch } from "@/lib/auth-fetch";
import { API_BASE } from "@/utils/media";
import { TimelineProjectState, TimelineClip, LocalAssetRecord } from "@/types";
import { checkBackendAvailability } from "./storage-adapter";

export interface SkillToolSchema {
  name: string;
  role: string;
  description: string;
  positional: string[];
  parameters: Record<string, { type: string; description: string; enum?: string[] }>;
}

export interface SkillToolsContext {
  skill_name: string;
  skill_rules: string;
  tools: SkillToolSchema[];
}

export interface SkillDoctorReport {
  ok: boolean;
  python?: string;
  ffmpeg?: string;
  ffprobe?: string;
  tools?: Record<string, { usable: string }>;
  gpu_encoders?: { present?: string[] };
  speech_engines?: Record<string, { usable?: boolean }>;
  missing?: string[];
  error?: string;
}

export interface SkillPipelineStep {
  tool: string;
  args: Record<string, any>;
}

export interface SkillLogEvent {
  event:
    | "pipeline_started"
    | "step_start"
    | "step_complete"
    | "step_error"
    | "pipeline_error"
    | "pipeline_cancelled"
    | "pipeline_complete"
    | "step"
    | "log"
    | "needs_asset"
    | "workspace_updated";
  job_id?: string;
  phase?: "probe" | "edit" | "check" | "verify" | "inspect" | "plan" | "execute" | "sync";
  step_index?: number;
  tool?: string;
  title?: string;
  detail?: string;
  text?: string;
  asset_type?: string;
  options?: string[];
  commit_hash?: string;
  suggested_action?: string;
  args?: Record<string, any>;
  success?: boolean;
  output_file?: string;
  output_asset?: any;
  contact_sheet_url?: string;
  timeline?: TimelineProjectState;
  assets?: LocalAssetRecord[];
  chat_messages?: any[];
  explanation?: string;
  data?: any;
  message?: string;
  error?: string;
}

export interface QuickSkillPreset {
  id: string;
  label: string;
  description: string;
  steps: SkillPipelineStep[];
  verifyPlatform?: string;
}

export const QUICK_FFMPEG_SKILLS: QuickSkillPreset[] = [
  {
    id: "remove_silences",
    label: "Remove Silences",
    description: "Jump-cut dead air using speech-aware silence detection",
    steps: [{ tool: "silence", args: { speech_aware: true } }],
  },
  {
    id: "reframe_9_16",
    label: "Auto-Reframe 9:16",
    description: "Crop & scale active clip to 1080x1920 vertical Reels/Shorts",
    steps: [{ tool: "fit", args: { aspect: "9:16", width: 1080, fit: "crop" } }],
    verifyPlatform: "reels",
  },
  {
    id: "normalize_audio",
    label: "Normalize Audio",
    description: "Two-pass EBU R128 loudness normalization (-14 LUFS)",
    steps: [{ tool: "loudness", args: { lufs: -14 } }],
  },
  {
    id: "burn_captions",
    label: "Burn Captions",
    description: "Transcribe speech locally with Whisper and burn pop captions",
    steps: [{ tool: "caption", args: { transcribe: true, animate: "pop", karaoke: true } }],
  },
  {
    id: "cinematic_grade",
    label: "Color Grade",
    description: "Apply balanced filmic contrast and subtle warmth",
    steps: [{ tool: "color", args: { preset: "cinematic" } }],
  },
  {
    id: "export_short",
    label: "Export Short",
    description: "Reframe 9:16, normalize -14 LUFS, and export Reels preset",
    steps: [
      { tool: "fit", args: { aspect: "9:16", width: 1080, fit: "crop" } },
      { tool: "loudness", args: { input: "$prev", lufs: -14 } },
      { tool: "export", args: { input: "$prev", preset: "reels" } },
    ],
    verifyPlatform: "reels",
  },
];

let _cachedToolsContext: SkillToolsContext | null = null;

export async function fetchSkillDoctor(force = false): Promise<SkillDoctorReport> {
  const isOnline = await checkBackendAvailability();
  if (!isOnline) {
    return { ok: false, error: "Local Worker Offline" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/doctor${force ? "?force=true" : ""}`, {
      signal: controller.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return await res.json();
  } catch (e: any) {
    const isAbort = e?.name === "AbortError";
    return { ok: false, error: isAbort ? "Doctor check timed out (>4s)" : e?.message || "Local Worker Offline" };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchSkillToolsContext(full = false): Promise<SkillToolsContext | null> {
  if (_cachedToolsContext && !full) return _cachedToolsContext;
  const isOnline = await checkBackendAvailability();
  if (!isOnline) return null;
  try {
    const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/tools${full ? "?full=true" : ""}`);
    if (!res.ok) return null;
    const data = (await res.json()) as SkillToolsContext;
    if (!full) _cachedToolsContext = data;
    return data;
  } catch {
    return null;
  }
}

export async function probeAsset(projectId: string, assetFilename: string): Promise<any | null> {
  try {
    const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        project_id: projectId,
        tool: "probe",
        args: { inputs: [assetFilename] },
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.success ? data.data : null;
  } catch {
    return null;
  }
}

export async function cancelSkillJob(jobId: string): Promise<{ job_id: string; cancelled: boolean }> {
  try {
    const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/cancel/${encodeURIComponent(jobId)}`, {
      method: "POST",
    });
    if (!res.ok) return { job_id: jobId, cancelled: false };
    return await res.json();
  } catch {
    return { job_id: jobId, cancelled: false };
  }
}

async function _readSsePipeline(
  res: Response,
  onEvent: (evt: SkillLogEvent) => void
): Promise<SkillLogEvent | null> {
  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    const errEvt: SkillLogEvent = { event: "pipeline_error", error: errText };
    onEvent(errEvt);
    return errEvt;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalEvent: SkillLogEvent | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const jsonStr = trimmed.slice(5).trim();
      if (!jsonStr) continue;
      try {
        const evt = JSON.parse(jsonStr) as SkillLogEvent;
        onEvent(evt);
        if (
          evt.event === "pipeline_complete" ||
          evt.event === "pipeline_error" ||
          evt.event === "pipeline_cancelled"
        ) {
          finalEvent = evt;
        }
      } catch {
        // Ignore malformed SSE chunks
      }
    }
  }
  return finalEvent;
}

export async function runSkillPipelineStream(
  projectId: string,
  steps: SkillPipelineStep[],
  sourceAsset: string | undefined,
  verifyPlatform: string | undefined,
  onEvent: (evt: SkillLogEvent) => void
): Promise<SkillLogEvent | null> {
  const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/run-pipeline`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_id: projectId,
      source_asset: sourceAsset || null,
      verify_platform: verifyPlatform || null,
      steps,
    }),
  });
  return _readSsePipeline(res, onEvent);
}

// ─────────────────────────────────────────────────────────────
// Milestone 2: Transcript-First Editing Helpers
// ─────────────────────────────────────────────────────────────

export interface TranscriptWord {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: TranscriptWord[];
}

export interface TranscriptResult {
  project_id: string;
  asset: string;
  engine?: string;
  language?: string;
  segments: TranscriptSegment[];
  cached?: boolean;
  transcript_file?: string;
}

export async function transcribeAsset(
  projectId: string,
  assetFilename: string,
  language?: string,
  force = false
): Promise<TranscriptResult> {
  const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/transcribe`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_id: projectId,
      asset_filename: assetFilename,
      language: language || null,
      force,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    throw new Error(err.detail || `Transcription failed (HTTP ${res.status})`);
  }
  return await res.json();
}

export async function applyTranscriptCutsStream(
  projectId: string,
  sourceAsset: string,
  deleteSegmentIds: string[],
  onEvent: (evt: SkillLogEvent) => void
): Promise<SkillLogEvent | null> {
  const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/apply-transcript-cuts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_id: projectId,
      source_asset: sourceAsset,
      delete_segment_ids: deleteSegmentIds,
    }),
  });
  return _readSsePipeline(res, onEvent);
}

// ─────────────────────────────────────────────────────────────
// Milestone 3: Visual Verification (look.py Contact Sheet)
// ─────────────────────────────────────────────────────────────

export interface VisualLookResult {
  ok: boolean;
  asset: string;
  sheet_file: string;
  sheet_url: string;
}

export async function generateVisualLook(
  projectId: string,
  assetFilename: string,
  tiles = "3x2",
  safe?: string
): Promise<VisualLookResult> {
  const res = await authFetch(`${API_BASE}/api/skills/ffmpeg/look`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_id: projectId,
      asset_filename: assetFilename,
      tiles,
      safe: safe || null,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `HTTP ${res.status}` }));
    throw new Error(err.detail || `Visual look failed (HTTP ${res.status})`);
  }
  return await res.json();
}

// ─────────────────────────────────────────────────────────────
// Phase 3/4: Unified Brain Agent SSE + Settings Sync
// ─────────────────────────────────────────────────────────────

export async function executeAgentStream(
  projectId: string,
  prompt: string,
  selectedClipId: string | null | undefined,
  engine: string,
  onEvent: (evt: SkillLogEvent) => void
): Promise<SkillLogEvent | null> {
  const normalizedEngine = engine.startsWith("cli:")
    ? engine.slice(4)
    : engine.startsWith("api:")
      ? engine.slice(4)
      : engine;
  let apiKey: string | undefined;
  try {
    apiKey = localStorage.getItem("kino_gemini_api_key") || undefined;
  } catch {
    apiKey = undefined;
  }
  const res = await authFetch(`${API_BASE}/api/agent/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_id: projectId,
      prompt,
      selected_clip_id: selectedClipId || null,
      engine: normalizedEngine,
      ...(apiKey ? { api_key: apiKey } : {}),
    }),
  });
  return _readSsePipeline(res, onEvent);
}

export async function saveBackendSettings(payload: Record<string, any>): Promise<void> {
  try {
    await authFetch(`${API_BASE}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Ignore when backend offline
  }
}

/**
 * Syncs a verified `ffmpeg-skill` output asset back into KINO's TimelineProjectState
 * without breaking existing manual edits or T0 text overlays.
 */
export function applyVerifiedAssetToTimeline(
  timeline: TimelineProjectState,
  outputAsset: any,
  targetClipId?: string | null,
  toolLabel?: string
): TimelineProjectState {
  if (!outputAsset || !outputAsset.filename) return timeline;

  const resolvedUrl = outputAsset.url?.startsWith("http")
    ? outputAsset.url
    : `${API_BASE}${outputAsset.url}`;
  const duration = Number(outputAsset.duration) > 0 ? Number(outputAsset.duration) : 4.0;
  const width = Number(outputAsset.width) || timeline.width;
  const height = Number(outputAsset.height) || timeline.height;

  // Update canvas aspect ratio if the processed video changed orientation (e.g. 9:16 reframe)
  let nextAspectRatio = timeline.aspectRatio;
  let nextWidth = timeline.width;
  let nextHeight = timeline.height;
  if (outputAsset.has_video && width > 0 && height > 0) {
    if (height > width) {
      nextAspectRatio = "9:16";
      nextWidth = 1080;
      nextHeight = 1920;
    } else if (width === height) {
      nextAspectRatio = "1:1";
      nextWidth = 1080;
      nextHeight = 1080;
    } else {
      nextAspectRatio = "16:9";
      nextWidth = 1920;
      nextHeight = 1080;
    }
  }

  let nextClips = [...(timeline.clips || [])];
  const targetIdx = targetClipId ? nextClips.findIndex((c) => c.id === targetClipId) : -1;

  if (targetIdx >= 0 && (nextClips[targetIdx].type === "video" || nextClips[targetIdx].type === "audio")) {
    const prev = nextClips[targetIdx];
    nextClips[targetIdx] = {
      ...prev,
      name: toolLabel ? `${outputAsset.filename}` : prev.name,
      sourceAsset: outputAsset.filename,
      sourceUrl: resolvedUrl,
      duration,
      trimStart: 0,
      trimEnd: 0,
    };
  } else {
    const isAudioOnly = outputAsset.has_video === false && outputAsset.has_audio;
    const trackIndex = isAudioOnly ? 3 : 1;
    const existingOnTrack = nextClips.filter((c) => c.trackIndex === trackIndex);
    const startAt = existingOnTrack.reduce((max, c) => Math.max(max, c.start + c.duration), 0);

    const newClip: TimelineClip = {
      id: `clip-skill-${Date.now()}`,
      name: outputAsset.filename,
      type: isAudioOnly ? "audio" : "video",
      start: startAt,
      duration,
      trimStart: 0,
      trimEnd: 0,
      trackIndex,
      sourceAsset: outputAsset.filename,
      sourceUrl: resolvedUrl,
      transform: { x: 0, y: 0, width: 100, height: 100, scale: 1, rotation: 0, opacity: 1 },
      audio: { volume: 100, muted: false, fadeIn: 0, fadeOut: 0, speed: 1 },
    };
    nextClips.push(newClip);
  }

  const maxClipEnd = nextClips.reduce((m, c) => Math.max(m, c.start + c.duration), 0);

  return {
    ...timeline,
    width: nextWidth,
    height: nextHeight,
    aspectRatio: nextAspectRatio,
    duration: Math.max(timeline.duration, maxClipEnd),
    clips: nextClips,
  };
}

export interface IngestUrlEvent {
  event: "ingest_start" | "download_progress" | "ingest_complete" | "ingest_error";
  status?: string;
  percent?: number | null;
  speed?: string | null;
  eta?: string | null;
  message?: string;
  error?: string;
  asset?: {
    id: string;
    filename: string;
    original_name?: string;
    media_type: "video" | "audio";
    duration: number;
    width: number;
    height: number;
    fps: number;
    url: string;
    title?: string;
  };
}

export async function ingestUrlStream(
  projectId: string,
  url: string,
  options: { audioOnly?: boolean; autoAddToTimeline?: boolean } = {},
  onEvent: (evt: IngestUrlEvent) => void
): Promise<IngestUrlEvent | null> {
  const res = await authFetch(`${API_BASE}/api/ingest/url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_id: projectId,
      url,
      audio_only: Boolean(options.audioOnly),
      auto_add_to_timeline: options.autoAddToTimeline ?? true,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `URL ingest failed (${res.status})`);
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error("No response stream");

  const decoder = new TextDecoder();
  let buffer = "";
  let finalEvt: IngestUrlEvent | null = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n\n");
    buffer = chunks.pop() || "";
    for (const chunk of chunks) {
      for (const line of chunk.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        try {
          const evt = JSON.parse(line.slice(6)) as IngestUrlEvent;
          onEvent(evt);
          if (evt.event === "ingest_complete" || evt.event === "ingest_error") {
            finalEvt = evt;
          }
        } catch {
          // ignore malformed keepalive
        }
      }
    }
  }
  return finalEvt;
}

export async function generateAmbientBedApi(
  projectId: string,
  duration = 12.0
): Promise<{ asset: any; timeline: TimelineProjectState }> {
  const res = await authFetch(`${API_BASE}/api/agent/generate-ambient-bed`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project_id: projectId, duration }),
  });
  if (!res.ok) {
    throw new Error(await res.text());
  }
  const data = await res.json();
  return {
    asset: data.asset || { filename: data.filename, url: data.url },
    timeline: data.timeline,
  };
}

export async function cancelAgentExecutionApi(projectId: string): Promise<void> {
  await authFetch(`${API_BASE}/api/agent/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project_id: projectId }),
  });
}
