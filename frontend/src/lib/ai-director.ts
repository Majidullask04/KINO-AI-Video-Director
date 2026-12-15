"use client";

import { authFetch } from "@/lib/auth-fetch";
import { TimelineProjectState, TimelineClip } from "@/types";
import { API_BASE, getBackendUrl } from "@/utils/media";
import { checkBackendAvailability } from "./storage-adapter";
import {
  fetchSkillToolsContext,
  probeAsset,
  transcribeAsset,
  runSkillPipelineStream,
  executeAgentStream,
  applyVerifiedAssetToTimeline,
  SkillLogEvent,
  SkillPipelineStep,
  SkillToolsContext,
  TranscriptResult,
} from "./ffmpeg-skills";

import { useAgentStore, EngineId } from "./agent-store";
import { getApiBase } from "@/utils/media";

export interface ByokSettings {
  provider: "gemini" | "openai" | "anthropic" | "groq" | "openrouter" | "local_cli";
  apiKey: string;
  model?: string;
  customModel?: string;
  discoveredModels?: string[];
}

export interface AiActionResult {
  updatedTimeline: TimelineProjectState;
  logMessage: string;
  actionsTaken: Array<{ type: string; description: string }>;
  source: "local_cli" | "byok_api" | "builtin_rule" | "ffmpeg_skill" | "unified_agent" | "error" | "needs_asset";
  previousTimeline?: TimelineProjectState;
  skillEvents?: SkillLogEvent[];
  verifiedAsset?: any;
  contactSheetUrl?: string;
  errorDetail?: string;
  suggestedAction?: string;
  commitHash?: string;
  needsAsset?: {
    asset_type: string;
    title: string;
    message: string;
    options: string[];
  };
}

const BYOK_STORAGE_KEY = "kino_byok_settings";

export const GEMINI_MODEL_CASCADE = [
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash",
  "gemini-flash-latest",
];

export function getByokSettings(): ByokSettings {
  if (typeof window === "undefined") {
    return { provider: "gemini", apiKey: "" };
  }
  try {
    const raw = localStorage.getItem(BYOK_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const cachedActiveModel = localStorage.getItem("kino_active_gemini_model");
      if (cachedActiveModel && !parsed.model) {
        parsed.model = cachedActiveModel;
      }
      return parsed;
    }
  } catch {}
  return { provider: "gemini", apiKey: "" };
}

export function saveByokSettings(settings: ByokSettings): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(settings));
    if (settings.model) {
      localStorage.setItem("kino_active_gemini_model", settings.model);
    }
  } catch {}
}

/**
 * Discovers available Gemini models for this API key via GET /v1beta/models
 * Filters for supportedGenerationMethods includes 'generateContent' and name includes 'gemini'.
 * Strips 'models/' prefix to avoid models/models/ errors.
 */
export async function discoverGeminiModels(apiKey: string): Promise<string[]> {
  const key = apiKey.trim();
  if (!key) return [];
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models", {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": key,
      },
    });

    if (!res.ok) {
      // If Vertex AQ key, generativelanguage might return 403/404
      return [];
    }

    const data = await res.json().catch(() => ({}));
    if (!Array.isArray(data.models)) return [];

    const discovered = data.models
      .filter(
        (m: any) =>
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes("generateContent") &&
          typeof m.name === "string" &&
          m.name.toLowerCase().includes("gemini")
      )
      .map((m: any) => m.name.replace(/^models\//, ""));

    return discovered;
  } catch {
    return [];
  }
}

/**
 * Calls Gemini with an automatic retry cascade across known models
 * Supports Vertex AI Express mode for 'AQ.' keys
 */
export async function callGeminiWithCascade(
  prompt: string,
  systemPrompt: string,
  apiKey: string,
  preferredModel?: string
): Promise<{ text: string; workingModel: string }> {
  const key = apiKey.trim();
  const isVertexAqKey = key.startsWith("AQ.");

  // Build model priority cascade: preferred -> discovered/cascade
  const tryModels = [
    preferredModel,
    ...GEMINI_MODEL_CASCADE,
  ].filter((m, idx, arr): m is string => !!m && arr.indexOf(m) === idx);

  let lastError = "";

  for (const rawModel of tryModels) {
    const cleanModel = rawModel.replace(/^models\//, "");
    try {
      // 1. Try Google AI Studio (generativelanguage.googleapis.com) with x-goog-api-key header
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key,
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [{ text: `${systemPrompt}\n\nUser Directives: ${prompt}` }],
            },
          ],
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
        if (typeof window !== "undefined") {
          localStorage.setItem("kino_active_gemini_model", cleanModel);
        }
        return { text, workingModel: cleanModel };
      }

      const errData = await res.json().catch(() => ({}));
      lastError = errData?.error?.message || `HTTP ${res.status} (${res.statusText})`;

      // If 404 (model not entitled) or 503 (overloaded), cascade to next candidate
      if (res.status === 404 || res.status === 503) {
        continue;
      }

      // If 403 or 404 on an AQ. key, try Vertex AI Express Mode endpoint
      if (isVertexAqKey && (res.status === 403 || res.status === 404)) {
        const vertexUrl = `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/${cleanModel}:generateContent`;
        const vRes = await fetch(vertexUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": key,
          },
          body: JSON.stringify({
            contents: [
              {
                role: "user",
                parts: [{ text: `${systemPrompt}\n\nUser Directives: ${prompt}` }],
              },
            ],
          }),
        });

        if (vRes.ok) {
          const vData = await vRes.json();
          const text = vData?.candidates?.[0]?.content?.parts?.[0]?.text || "";
          if (typeof window !== "undefined") {
            localStorage.setItem("kino_active_gemini_model", cleanModel);
          }
          return { text, workingModel: cleanModel };
        }
      }
    } catch (e: any) {
      lastError = e.message;
    }
  }

  throw new Error(`Gemini API: ${lastError || "All model endpoints returned an error."}`);
}

/**
 * Validates an API key against the selected provider and auto-discovers models
 */
export async function testApiKey(
  settings: ByokSettings
): Promise<{ ok: boolean; message: string; workingModel?: string; discoveredModels?: string[] }> {
  if (settings.provider === "local_cli") {
    const online = await checkBackendAvailability(true);
    return online
      ? { ok: true, message: "Connected to local FastAPI + CLI agent bridge!" }
      : { ok: false, message: `Local FastAPI backend (${getBackendUrl()}) is not running.` };
  }

  const key = settings.apiKey.trim();
  if (!key) {
    return { ok: false, message: "Please enter an API key." };
  }

  try {
    if (settings.provider === "gemini") {
      // 1. Discover models via GET /v1beta/models
      const discovered = await discoverGeminiModels(key);

      // 2. Test actual generateContent with a tiny ping prompt
      const preferred = settings.model || (discovered.length > 0 ? discovered[0] : "gemini-3.8-flash");
      const result = await callGeminiWithCascade(
        "Ping. Reply with: OK",
        "You are an AI test probe. Reply with valid text.",
        key,
        preferred
      );

      return {
        ok: true,
        message: `✓ Connected (Using model: ${result.workingModel})`,
        workingModel: result.workingModel,
        discoveredModels: discovered,
      };
    }

    if (settings.provider === "openai") {
      const res = await fetch("https://api.openai.com/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (res.ok) {
        return { ok: true, message: "OpenAI API connected successfully!", workingModel: "gpt-4o" };
      }
      const data = await res.json().catch(() => ({}));
      return { ok: false, message: data.error?.message || `OpenAI check returned HTTP ${res.status}` };
    }

    if (settings.provider === "groq") {
      const res = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (res.ok) {
        return { ok: true, message: "Groq API connected successfully!", workingModel: "llama-3.3-70b-versatile" };
      }
      const data = await res.json().catch(() => ({}));
      return { ok: false, message: data.error?.message || `Groq check returned HTTP ${res.status}` };
    }

    if (settings.provider === "openrouter") {
      const res = await fetch("https://openrouter.ai/api/v1/auth/key", {
        headers: { Authorization: `Bearer ${key}` },
      });
      if (res.ok) {
        return { ok: true, message: "OpenRouter connected successfully!", workingModel: "google/gemini-3.5-flash-lite" };
      }
      return { ok: false, message: `OpenRouter returned HTTP ${res.status}` };
    }

    if (settings.provider === "anthropic") {
      const model = settings.model || "claude-3-5-sonnet-latest";
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": key,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 256,
          messages: [{ role: "user", content: "Reply with: OK" }],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = data?.content?.map((c: any) => c?.text || "").join("") || "OK";
        return { ok: true, message: `✓ Connected (Anthropic using model: ${model})`, workingModel: model };
      }
      const data = await res.json().catch(() => ({}));
      return { ok: false, message: data.error?.message || `Anthropic check returned HTTP ${res.status}` };
    }

    return { ok: true, message: "Key saved successfully." };
  } catch (err: any) {
    return { ok: false, message: `Connection test failed: ${err.message}` };
  }
}

/**
 * Dispatches an AI Director instruction using the best available path:
 * 1. In-Browser Direct BYOK API (Gemini / OpenAI / OpenRouter)
 * 2. Local CLI Agent Bridge (if local backend running and selected)
 * 3. Free Built-In Rules Engine (Deterministic client-side transformation)
 */
export interface PerceivedMediaContext {
  assetFilename: string;
  probeData?: any;
  transcript?: TranscriptResult | null;
}

const SPEECH_INTENT_REGEX = /\b(speech|intro|filler|hook|caption|captions|subtitle|subtitles|transcript|word|words|say|said|talk|talking|cut out)\b/i;

export async function executeAiDirective(
  projectId: string,
  prompt: string,
  currentTimeline: TimelineProjectState,
  onSkillEvent?: (evt: SkillLogEvent) => void,
  selectedClipId?: string | null,
  engineOverride?: EngineId
): Promise<AiActionResult> {
  const byok = getByokSettings();
  const activeEngine: EngineId = engineOverride || useAgentStore.getState().selectedEngine;

  // Explicit Offline Rules opt-in ONLY
  if (activeEngine === "rules") {
    const ruleResult = executeBuiltinRule(prompt, currentTimeline);
    return {
      updatedTimeline: ruleResult.timeline,
      logMessage: ruleResult.message,
      actionsTaken: ruleResult.actionsTaken,
      source: "builtin_rule",
      previousTimeline: currentTimeline,
    };
  }

  const isOnline = await checkBackendAvailability();

  // ── Unified Backend Brain + Hands (CLI Agents, Ollama, Gemini API) ──
  if (
    isOnline &&
    (activeEngine.startsWith("cli:") || activeEngine === "ollama" || activeEngine === "api:gemini")
  ) {
    const events: SkillLogEvent[] = [];
    let finalEvt: SkillLogEvent | null = null;
    try {
      finalEvt = await executeAgentStream(
        projectId,
        prompt,
        selectedClipId,
        activeEngine,
        (evt) => {
          events.push(evt);
          onSkillEvent?.(evt);
        }
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Agent request failed";
      return {
        updatedTimeline: currentTimeline,
        logMessage: msg,
        actionsTaken: [],
        source: "error",
        errorDetail: msg,
        suggestedAction: "switch_agent",
        skillEvents: events,
      };
    }

    if (finalEvt?.event === "needs_asset") {
      return {
        updatedTimeline: currentTimeline,
        logMessage: finalEvt.message || "Audio asset required.",
        actionsTaken: [],
        source: "needs_asset",
        skillEvents: events,
        needsAsset: {
          asset_type: finalEvt.asset_type || "audio",
          title: finalEvt.title || "Missing audio track",
          message: finalEvt.message || "Import or generate an audio track.",
          options: finalEvt.options || ["import_file", "import_url", "generate_ambient_bed"],
        },
      };
    }

    if (finalEvt?.event === "pipeline_complete" && finalEvt.timeline) {
      return {
        updatedTimeline: finalEvt.timeline,
        logMessage: finalEvt.explanation || finalEvt.message || "AI Director applied edits.",
        actionsTaken: events
          .filter((e) => (e.event === "step_complete" || e.event === "step") && (e.message || e.title))
          .map((e) => ({ type: e.tool || e.phase || "skill", description: e.message || e.title || "" })),
        source: activeEngine.startsWith("cli:") ? "local_cli" : "unified_agent",
        previousTimeline: currentTimeline,
        skillEvents: events,
        verifiedAsset: finalEvt.output_asset,
        contactSheetUrl: finalEvt.contact_sheet_url,
        commitHash: finalEvt.commit_hash,
      };
    }

    if (finalEvt?.event === "pipeline_error" || finalEvt?.event === "pipeline_cancelled") {
      const errMsg = finalEvt.error || finalEvt.message || "Agent execution failed";
      return {
        updatedTimeline: currentTimeline,
        logMessage: errMsg,
        actionsTaken: [],
        source: "error",
        errorDetail: errMsg,
        suggestedAction: finalEvt.suggested_action || "switch_agent",
        skillEvents: events,
      };
    }
  }

  if (!isOnline && (activeEngine.startsWith("cli:") || activeEngine === "ollama")) {
    return {
      updatedTimeline: currentTimeline,
      logMessage: "Local backend worker is offline. Start FastAPI on port 8001 to run Local CLI or Ollama agents.",
      actionsTaken: [],
      source: "error",
      errorDetail: "Local FastAPI backend (127.0.0.1:8001) is unreachable.",
      suggestedAction: "open_doctor",
    };
  }

  const skillContext = isOnline ? await fetchSkillToolsContext() : null;

  // ── Perceive Before Plan: Probe active clip (+ transcribe if speech/captions mentioned) ──
  let perceivedContext: PerceivedMediaContext | null = null;
  if (isOnline) {
    const activeMediaClip = currentTimeline.clips.find(
      (c) => (c.type === "video" || c.type === "audio") && c.sourceAsset
    );
    if (activeMediaClip?.sourceAsset) {
      onSkillEvent?.({
        event: "step_start",
        phase: "probe",
        tool: "probe",
        message: `Perceiving '${activeMediaClip.sourceAsset}' before planning...`,
      });
      const probeData = await probeAsset(projectId, activeMediaClip.sourceAsset);
      let transcript: TranscriptResult | null = null;
      if (SPEECH_INTENT_REGEX.test(prompt)) {
        try {
          transcript = await transcribeAsset(projectId, activeMediaClip.sourceAsset);
        } catch {
          transcript = null;
        }
      }
      perceivedContext = {
        assetFilename: activeMediaClip.sourceAsset,
        probeData,
        transcript,
      };
      onSkillEvent?.({
        event: "step_complete",
        phase: "probe",
        tool: "probe",
        success: Boolean(probeData),
        message: probeData
          ? `Perceived ${activeMediaClip.sourceAsset} (${probeData.duration ?? "?"}s${
              transcript?.segments?.length ? `, ${transcript.segments.length} transcript segments` : ""
            })`
          : `Using timeline metadata for ${activeMediaClip.sourceAsset}`,
      });
    }
  }

  // ── Path 1: In-Browser BYOK API (Gemini 3.x, OpenAI, Groq, Anthropic, OpenRouter) ──
  if (byok.apiKey && byok.apiKey.trim().length > 5 && byok.provider !== "local_cli") {
    try {
      const result = await executeByokRequest(
        prompt,
        currentTimeline,
        byok,
        skillContext,
        perceivedContext
      );

      // If Brain planned a deterministic ffmpeg_pipeline (Hands) and backend is online, execute it!
      if (isOnline && result.ffmpegPipeline && result.ffmpegPipeline.steps.length > 0) {
        const events: SkillLogEvent[] = [];
        const primaryVideo = currentTimeline.clips.find((c) => c.type === "video" && c.sourceAsset);
        const sourceAsset =
          result.ffmpegPipeline.source_asset ||
          perceivedContext?.assetFilename ||
          primaryVideo?.sourceAsset;

        const finalEvt = await runSkillPipelineStream(
          projectId,
          result.ffmpegPipeline.steps,
          sourceAsset,
          result.ffmpegPipeline.verify_platform,
          (evt) => {
            events.push(evt);
            onSkillEvent?.(evt);
          }
        );

        if (finalEvt?.event === "pipeline_complete" && finalEvt.output_asset) {
          const syncedTimeline = applyVerifiedAssetToTimeline(
            result.timeline,
            finalEvt.output_asset,
            primaryVideo?.id,
            result.ffmpegPipeline.steps.map((s) => s.tool).join("->")
          );
          return {
            updatedTimeline: syncedTimeline,
            logMessage: `${result.message} (${finalEvt.message})`,
            actionsTaken: [
              ...result.actionsTaken,
              { type: "ffmpeg_skill", description: `Verified output: ${finalEvt.output_file}` },
            ],
            source: "ffmpeg_skill",
            previousTimeline: currentTimeline,
            skillEvents: events,
            verifiedAsset: finalEvt.output_asset,
          };
        }
      }

      return {
        updatedTimeline: result.timeline,
        logMessage: result.message,
        actionsTaken: result.actionsTaken,
        source: "byok_api",
        previousTimeline: currentTimeline,
      };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Cloud API request failed";
      return {
        updatedTimeline: currentTimeline,
        logMessage: msg,
        actionsTaken: [],
        source: "error",
        errorDetail: msg,
        suggestedAction: "open_settings",
      };
    }
  }

  // Never silently fall back to executeBuiltinRule for API/CLI engines
  return {
    updatedTimeline: currentTimeline,
    logMessage: `Engine '${activeEngine}' requires an API key or online backend. Add a key in AI Keys or switch to an installed Local CLI agent.`,
    actionsTaken: [],
    source: "error",
    errorDetail: "Missing API key or backend connection for the selected engine.",
    suggestedAction: "open_settings",
  };
}

function inferLocalSkillPipeline(
  prompt: string
): { steps: SkillPipelineStep[]; verifyPlatform?: string } | null {
  const p = prompt.toLowerCase();
  if (p.includes("silence") || p.includes("dead air") || p.includes("pause")) {
    return { steps: [{ tool: "silence", args: { speech_aware: true } }] };
  }
  if (p.includes("loudness") || p.includes("normalize") || p.includes("lufs")) {
    return { steps: [{ tool: "loudness", args: { lufs: -14 } }] };
  }
  if (p.includes("stabilize") || p.includes("shaky")) {
    return { steps: [{ tool: "stabilize", args: {} }] };
  }
  if (p.includes("transcribe") || p.includes("burn caption") || p.includes("subtitles")) {
    return { steps: [{ tool: "caption", args: { transcribe: true, animate: "pop", karaoke: true } }] };
  }
  if ((p.includes("reframe") || p.includes("crop")) && (p.includes("9:16") || p.includes("vertical") || p.includes("short") || p.includes("reel"))) {
    return {
      steps: [{ tool: "fit", args: { aspect: "9:16", width: 1080, fit: "crop" } }],
      verifyPlatform: "reels",
    };
  }
  return null;
}

// ─────────────────────────────────────────────────────────────
// Built-In Deterministic Rules Engine (Free, Offline, Client-side)
// ─────────────────────────────────────────────────────────────

export function executeBuiltinRule(
  prompt: string,
  timeline: TimelineProjectState
): { timeline: TimelineProjectState; message: string; actionsTaken: Array<{ type: string; description: string }> } {
  const p = prompt.toLowerCase();
  let nextClips = [...timeline.clips];
  const actionsTaken: Array<{ type: string; description: string }> = [];

  // Rule 1: Auto-split video into 2.5s pacing cuts
  if (p.includes("split") || p.includes("pace") || p.includes("rhythm") || p.includes("cut")) {
    const videoClips = nextClips.filter((c) => c.type === "video");
    const otherClips = nextClips.filter((c) => c.type !== "video");
    const splitClips: TimelineClip[] = [];

    for (const vc of videoClips) {
      if (vc.duration > 3.5) {
        const segDuration = 2.5;
        let offset = 0;
        let count = 0;
        while (offset < vc.duration) {
          const dur = Math.min(segDuration, Math.round((vc.duration - offset) * 10) / 10);
          if (dur < 0.5 && splitClips.length > 0) {
            splitClips[splitClips.length - 1].duration += dur;
            break;
          }
          splitClips.push({
            ...vc,
            id: `${vc.id}-seg-${count}-${Date.now()}`,
            name: `${vc.name} (Beat ${count + 1})`,
            start: vc.start + offset,
            duration: dur,
            trimStart: (vc.trimStart || 0) + offset,
          });
          offset += dur;
          count++;
        }
      } else {
        splitClips.push(vc);
      }
    }

    actionsTaken.push({ type: "split_clip", description: `Split video into ${splitClips.length} pacing cuts of 2.5s` });

    return {
      timeline: { ...timeline, clips: [...splitClips, ...otherClips] },
      message: `Built-in Rule: Sliced video into ${splitClips.length} dynamic 2.5s pacing cuts.`,
      actionsTaken,
    };
  }

  // Rule 2: Amber Serif or Caption Styling
  if (p.includes("amber") || p.includes("caption") || p.includes("serif") || p.includes("subtitles")) {
    const textClips = nextClips.filter((c) => c.type === "text" && c.trackIndex === 0);
    if (textClips.length > 0) {
      nextClips = nextClips.map((c) => {
        if (c.type === "text") {
          return {
            ...c,
            style: {
              ...c.style,
              fontFamily: "'Playfair Display', serif",
              color: "#E9A23B",
              shadow: "0 0 24px rgba(251, 191, 36, 0.5)",
              fontWeight: 700,
            },
            animation: { in: "word-reveal" as const, out: "fade" as const, duration: 0.5 },
          };
        }
        return c;
      });
      actionsTaken.push({ type: "update_text_style", description: "Restyled captions to Amber Serif Glow" });
    } else {
      const duration = timeline.duration || 12.0;
      nextClips.push(
        {
          id: `amber-cap-1-${Date.now()}`,
          name: "Amber Caption 1",
          type: "text",
          start: 0.5,
          duration: Math.min(3.5, duration / 2),
          trackIndex: 0,
          text: "Welcome to KINO Video Director",
          transform: { x: 0, y: 35, width: 80, height: 14, scale: 1, rotation: 0, opacity: 1 },
          style: {
            fontFamily: "'Playfair Display', serif",
            fontSize: 28,
            color: "#E9A23B",
            fontWeight: 700,
            shadow: "0 0 20px rgba(251, 191, 36, 0.5)",
            textAlign: "center",
          },
          animation: { in: "word-reveal", out: "fade", duration: 0.5 },
        },
        {
          id: `amber-cap-2-${Date.now()}`,
          name: "Amber Caption 2",
          type: "text",
          start: Math.min(4.5, duration * 0.5),
          duration: Math.min(4.0, duration * 0.45),
          trackIndex: 0,
          text: "Build Faster with Pure OpenCut + AI Control",
          transform: { x: 0, y: 35, width: 85, height: 14, scale: 1, rotation: 0, opacity: 1 },
          style: {
            fontFamily: "'Playfair Display', serif",
            fontSize: 28,
            color: "#E9A23B",
            fontWeight: 700,
            shadow: "0 0 20px rgba(251, 191, 36, 0.5)",
            textAlign: "center",
          },
          animation: { in: "word-reveal", out: "fade", duration: 0.5 },
        }
      );
      actionsTaken.push({ type: "add_text_overlay", description: "Added Amber Serif Reveal captions" });
    }

    return {
      timeline: { ...timeline, clips: nextClips },
      message: "Built-in Rule: Applied Amber Serif Glow captions across the timeline.",
      actionsTaken,
    };
  }

  // Rule 3: Format Canvas to 9:16 Vertical
  if (p.includes("9:16") || p.includes("vertical") || p.includes("tiktok") || p.includes("reel") || p.includes("shorts")) {
    actionsTaken.push({ type: "set_aspect_ratio", description: "Canvas set to 9:16 Vertical (1080×1920)" });
    return {
      timeline: {
        ...timeline,
        width: 1080,
        height: 1920,
        aspectRatio: "9:16",
        background: { type: "gradient", value: "linear-gradient(180deg, #161B22 0%, #090B0E 100%)" },
      },
      message: "Built-in Rule: Formatted stage canvas to 9:16 Vertical (1080×1920).",
      actionsTaken,
    };
  }

  // Rule 4: Format Canvas to 16:9 Landscape
  if (p.includes("16:9") || p.includes("landscape") || p.includes("youtube") || p.includes("horizontal")) {
    actionsTaken.push({ type: "set_aspect_ratio", description: "Canvas set to 16:9 Landscape (1920×1080)" });
    return {
      timeline: {
        ...timeline,
        width: 1920,
        height: 1080,
        aspectRatio: "16:9",
        background: { type: "color", value: "#090B0E" },
      },
      message: "Built-in Rule: Formatted stage canvas to 16:9 Landscape (1920×1080).",
      actionsTaken,
    };
  }

  // Rule 5: Format Canvas to 1:1 Square
  if (p.includes("1:1") || p.includes("square") || p.includes("feed")) {
    actionsTaken.push({ type: "set_aspect_ratio", description: "Canvas set to 1:1 Square (1080×1080)" });
    return {
      timeline: {
        ...timeline,
        width: 1080,
        height: 1080,
        aspectRatio: "1:1",
        background: { type: "color", value: "#000000" },
      },
      message: "Built-in Rule: Formatted stage canvas to 1:1 Square (1080×1080).",
      actionsTaken,
    };
  }

  // Rule 6: Color filter / Noir / Vintage / Glow
  if (p.includes("bw") || p.includes("noir") || p.includes("black and white") || p.includes("vintage") || p.includes("glow") || p.includes("contrast")) {
    const filter = p.includes("bw") || p.includes("noir") ? "bw" : p.includes("vintage") ? "vintage" : p.includes("glow") ? "glow" : "contrast";
    nextClips = nextClips.map((c) => (c.type === "video" ? { ...c, filter } : c));
    actionsTaken.push({ type: "apply_video_filter", description: `Applied '${filter}' filter to video clips` });
    return {
      timeline: { ...timeline, clips: nextClips },
      message: `Built-in Rule: Applied '${filter}' color filter across video clips.`,
      actionsTaken,
    };
  }

  // Rule 6b: Cut silent gaps using audio waveform peaks (100% Free)
  if (p.includes("silent") || p.includes("silence") || p.includes("gap") || p.includes("quiet") || p.includes("pause")) {
    const trimmedClips = nextClips.map((c) => {
      if (c.type !== "video" || !c.waveform || c.waveform.length === 0) return c;
      const threshold = 0.12;
      const startIdx = c.waveform.findIndex((v) => v > threshold);
      const trimmedStart = startIdx > 0 ? startIdx : 0;
      const reversed = [...c.waveform].reverse();
      const endIdx = reversed.findIndex((v) => v > threshold);
      const trimmedEnd = endIdx >= 0 ? c.waveform.length - endIdx - 1 : c.waveform.length;
      const sourceSilence = trimmedStart - (c.trimStart || 0);
      const clipSilence = Math.max(0, trimmedEnd - trimmedStart - (c.duration - sourceSilence));
      if (sourceSilence <= 0.05 && clipSilence <= 0.05) return c;
      const duration = Math.max(0.2, c.duration - sourceSilence - clipSilence);
      return { ...c, duration, trimStart: (c.trimStart || 0) + sourceSilence };
    });
    nextClips = trimmedClips;
    actionsTaken.push({ type: "trim_clip", description: "Cut silent gaps using audio waveform peaks" });
    return {
      timeline: { ...timeline, clips: nextClips },
      message: `Built-in Rule: Cut silent gaps using audio waveform analysis.`,
      actionsTaken,
    };
  }

  // Rule 6c: Snap clip edges to audio waveform beat transients (100% Free)
  if (p.includes("snap") || p.includes("beat")) {
    const snappedClips = nextClips.map((c) => {
      if (!c.waveform || c.waveform.length === 0 || c.type === "audio") return c;
      const peakIdx = c.waveform.findIndex((v, i) => v > 0.5 && (i === 0 || c.waveform![i - 1] <= 0.5));
      const snappedTime = peakIdx >= 0 ? peakIdx * (c.duration / c.waveform.length) : c.start;
      return { ...c, start: Math.round(snappedTime * 10) / 10 };
    });
    nextClips = snappedClips;
    actionsTaken.push({ type: "snap_to_beat", description: "Snapped clip boundaries to audio beat transients" });
    return {
      timeline: { ...timeline, clips: nextClips },
      message: `Built-in Rule: Snapped timeline edges to audio beat transients.`,
      actionsTaken,
    };
  }

  // Rule 7: Generic Title / Headline addition
  const titleText = prompt.replace(/^(add|create|insert)\s+(title|heading|text|headline)[:\s]*/i, "").trim() || "KINO VIDEO DIRECT";
  const newTitleClip: TimelineClip = {
    id: `title-${Date.now()}`,
    name: "AI Headline",
    type: "text",
    start: 0.0,
    duration: 3.5,
    trackIndex: 0,
    text: titleText,
    transform: { x: 0, y: 0, width: 85, height: 20, scale: 1, rotation: 0, opacity: 1 },
    style: {
      fontSize: 48,
      color: "#FFFFFF",
      fontFamily: "Inter, sans-serif",
      fontWeight: 800,
      textAlign: "center",
      shadow: "0 4px 20px rgba(0,0,0,0.8)",
    },
    animation: { in: "pop", out: "fade", duration: 0.4 },
  };

  actionsTaken.push({ type: "add_text_overlay", description: `Inserted headline: "${titleText}"` });

  return {
    timeline: {
      ...timeline,
      clips: [...nextClips, newTitleClip],
    },
    message: `Built-in Rule: Inserted new headline layer: "${titleText}".`,
    actionsTaken,
  };
}

// ─────────────────────────────────────────────────────────────
// In-Browser Direct BYOK Execution (Gemini, OpenAI, OpenRouter)
// ─────────────────────────────────────────────────────────────

async function executeByokRequest(
  prompt: string,
  timeline: TimelineProjectState,
  byok: ByokSettings,
  skillContext?: SkillToolsContext | null,
  perceivedContext?: PerceivedMediaContext | null
): Promise<{
  timeline: TimelineProjectState;
  message: string;
  actionsTaken: Array<{ type: string; description: string }>;
  ffmpegPipeline?: {
    source_asset?: string;
    verify_platform?: string;
    steps: Array<SkillPipelineStep & { reason?: string }>;
  };
}> {
  const probeBlock = perceivedContext?.probeData
    ? `\n\nPROBED ACTIVE MEDIA (${perceivedContext.assetFilename}):\n${JSON.stringify({
        duration: perceivedContext.probeData.duration,
        video: perceivedContext.probeData.video,
        audio: perceivedContext.probeData.audio,
      })}`
    : "";

  const transcriptBlock = perceivedContext?.transcript?.segments?.length
    ? `\n\nTIMESTAMPED TRANSCRIPT (${perceivedContext.assetFilename}):\n${perceivedContext.transcript.segments
        .slice(0, 60)
        .map((s) => `[${s.start}s - ${s.end}s] ${s.text}`)
        .join("\n")}`
    : "";

  const skillToolsBlock = skillContext
    ? `\n\nDETERMINISTIC LOCAL FFMPEG-SKILL TOOLS (Contract-backed, sandboxed):\n${skillContext.tools
        .map((t) => `- ${t.name} (${t.role}): ${t.description} | params: ${Object.keys(t.parameters).join(", ")}`)
        .join("\n")}\n\nDUAL OUTPUT CONTRACT:
- For real media processing (cut, silence removal, join, fit 9:16, loudness normalization, audio cleanup, caption burning, platform export), return "ffmpeg_pipeline": { "source_asset": "<filename>", "verify_platform": "reels|youtube|tiktok|null", "steps": [{ "tool": "<tool_name>", "args": { ... }, "reason": "..." }] }.
- For editable on-screen T0 captions or text overlays, return "timeline_mutations": [{ "start": 0.0, "end": 3.0, "text": "...", "style": { "fontSize": 36, "color": "#FFFFFF", "fontFamily": "Mona Sans, sans-serif" } }].`
    : "";

  const systemPrompt = `You are KINO's AI Video Director (the planning Brain). Plan edits using real probed media telemetry and contract-backed ffmpeg-skill tools.
Current timeline metadata: duration=${timeline.duration}s, width=${timeline.width}, height=${timeline.height}, aspectRatio=${timeline.aspectRatio}, totalClips=${timeline.clips.length}.
Existing clips summary:
${timeline.clips.map((c, i) => `[Clip ${i + 1}] id=${c.id}, name="${c.name}", type=${c.type}, sourceAsset="${c.sourceAsset || ""}", start=${c.start}s, dur=${c.duration}s, track=${c.trackIndex}`).join("\n")}${probeBlock}${transcriptBlock}${skillToolsBlock}

Respond ONLY with a JSON object conforming to this schema:
{
  "summary": "Clear, concise sentence describing the exact changes made",
  "aspectRatio": "16:9" | "9:16" | "1:1",
  "actions": [
    {
      "action": "add_text_overlay",
      "text": "Caption text",
      "start": 0.0,
      "duration": 3.0,
      "style": { "fontSize": 32, "color": "#FFFFFF", "fontFamily": "Inter, sans-serif", "shadow": "0 2px 10px rgba(0,0,0,0.5)" },
      "animation": "pop" | "word-reveal" | "slide-up" | "fade"
    },
    {
      "action": "addTextClip",
      "text": "Caption text",
      "start": 0.0,
      "duration": 3.0,
      "style": { "fontSize": 32, "color": "#FFFFFF", "fontFamily": "Inter, sans-serif" }
    },
    {
      "action": "splitClip",
      "clipId": "clip-id-or-index",
      "interval": 2.5
    },
    {
      "action": "split_clips",
      "interval": 2.5
    },
    {
      "action": "trimClip",
      "clipId": "clip-id-or-index",
      "start": 0.0,
      "duration": 3.0
    },
    {
      "action": "deleteClip",
      "clipId": "clip-id-or-index"
    },
    {
      "action": "updateClipStyle",
      "clipId": "clip-id-or-index",
      "style": { "fontSize": 40, "color": "#E9A23B", "fontFamily": "Inter, sans-serif" },
      "animation": "pop"
    },
    {
      "action": "apply_video_filter",
      "filter": "none" | "glow" | "bw" | "vintage" | "contrast"
    },
    {
      "action": "set_playback_speed",
      "speed": 1.0
    },
    {
      "action": "set_aspect_ratio",
      "aspectRatio": "16:9" | "9:16" | "1:1"
    },
    {
      "action": "autoCutEveryNSeconds",
      "interval": 2.5
    },
    {
      "action": "generateBeatCaptions",
      "text": "Caption script lines...",
      "start": 0.0
    }
  ]
}`;

  const resolveClipIndex = (clipId: string): number => {
    const idx = timeline.clips.findIndex((c) => c.id === clipId);
    if (idx >= 0) return idx;
    const byName = timeline.clips.findIndex((c) => (c.name || "").toLowerCase().includes((clipId || "").toLowerCase()));
    return byName >= 0 ? byName : -1;
  };

  let rawResponse = "";

  if (byok.provider === "gemini") {
    const result = await callGeminiWithCascade(prompt, systemPrompt, byok.apiKey, byok.model);
    rawResponse = result.text;
  } else if (byok.provider === "openai") {
    const model = byok.model || "gpt-4o";
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${byok.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
        temperature: 0.3,
      }),
    });
    if (!res.ok) throw new Error(`OpenAI API error: HTTP ${res.status}`);
    const data = await res.json();
    rawResponse = data?.choices?.[0]?.message?.content || "";
  } else if (byok.provider === "groq") {
    const model = byok.model || "llama-3.3-70b-versatile";
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${byok.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
        temperature: 0.3,
      }),
    });
    if (!res.ok) throw new Error(`Groq API error: HTTP ${res.status}`);
    const data = await res.json();
    rawResponse = data?.choices?.[0]?.message?.content || "";
  } else if (byok.provider === "anthropic") {
    const model = byok.model || "claude-3-5-sonnet-latest";
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": byok.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0.3,
        system: systemPrompt,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API error: HTTP ${res.status}`);
    const data = await res.json();
    const textBlock = data?.content?.find((c: any) => c?.type === "text") || {};
    rawResponse = textBlock.text || "";
  } else {
    // OpenRouter fallback
    const model = byok.model || "google/gemini-3.5-flash-lite";
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${byok.apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
      }),
    });
    if (!res.ok) throw new Error(`OpenRouter API error: HTTP ${res.status}`);
    const data = await res.json();
    rawResponse = data?.choices?.[0]?.message?.content || "";
  }

  // Parse structured actions
  const jsonMatch = rawResponse.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return executeBuiltinRule(prompt, timeline);
  }

  const parsed = JSON.parse(jsonMatch[0]);
  let nextTimeline = { ...timeline };
  let nextClips = [...nextTimeline.clips];
  const actionsTaken: Array<{ type: string; description: string }> = [];

  if (parsed.aspectRatio) {
    nextTimeline.aspectRatio = parsed.aspectRatio;
    if (parsed.aspectRatio === "9:16") {
      nextTimeline.width = 1080;
      nextTimeline.height = 1920;
    } else if (parsed.aspectRatio === "16:9") {
      nextTimeline.width = 1920;
      nextTimeline.height = 1080;
    } else if (parsed.aspectRatio === "1:1") {
      nextTimeline.width = 1080;
      nextTimeline.height = 1080;
    }
    actionsTaken.push({ type: "set_aspect_ratio", description: `Canvas set to ${parsed.aspectRatio}` });
  }

  if (Array.isArray(parsed.actions)) {
    for (const act of parsed.actions) {
      if (act.action === "add_text_overlay" || act.action === "add_text") {
        nextClips.push({
          id: `ai-text-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          name: act.text || "AI Overlay",
          type: "text",
          start: act.start ?? 0,
          duration: act.duration ?? 3.5,
          trackIndex: 0,
          text: act.text,
          transform: { x: 0, y: 30, width: 85, height: 18, scale: 1, rotation: 0, opacity: 1 },
          style: {
            fontSize: act.style?.fontSize || 32,
            color: act.style?.color || "#FFFFFF",
            fontFamily: act.style?.fontFamily || "Inter, sans-serif",
            fontWeight: 700,
            textAlign: "center",
            shadow: act.style?.shadow || "0 2px 12px rgba(0,0,0,0.7)",
          },
          animation: { in: act.animation || "pop", out: "fade", duration: 0.4 },
        });
        actionsTaken.push({ type: "add_text_overlay", description: `Added text overlay "${act.text}"` });
      } else if (act.action === "split_clip" || act.action === "split_clips") {
        const interval = act.interval || 2.5;
        const videoClips = nextClips.filter((c) => c.type === "video");
        const otherClips = nextClips.filter((c) => c.type !== "video");
        const splitClips: TimelineClip[] = [];

        for (const vc of videoClips) {
          if (vc.duration > interval + 0.5) {
            let offset = 0;
            let count = 0;
            while (offset < vc.duration) {
              const dur = Math.min(interval, Math.round((vc.duration - offset) * 10) / 10);
              if (dur < 0.5 && splitClips.length > 0) {
                splitClips[splitClips.length - 1].duration += dur;
                break;
              }
              splitClips.push({
                ...vc,
                id: `${vc.id}-seg-${count}-${Date.now()}`,
                name: `${vc.name} (Beat ${count + 1})`,
                start: vc.start + offset,
                duration: dur,
                trimStart: (vc.trimStart || 0) + offset,
              });
              offset += dur;
              count++;
            }
          } else {
            splitClips.push(vc);
          }
        }
        nextClips = [...splitClips, ...otherClips];
        actionsTaken.push({ type: "split_clip", description: `Split video into ${splitClips.length} beats (${interval}s)` });
      } else if (act.action === "apply_video_filter" || act.action === "set_filter") {
        nextClips = nextClips.map((c) => (c.type === "video" ? { ...c, filter: act.filter } : c));
        actionsTaken.push({ type: "apply_video_filter", description: `Applied '${act.filter}' filter` });
      } else if (act.action === "set_playback_speed") {
        const speed = act.speed || 1.0;
        nextClips = nextClips.map((c) => (c.type === "video" ? { ...c, audio: { ...(c.audio || { volume: 100, muted: false, fadeIn: 0, fadeOut: 0, speed: 1.0 }), speed } } : c));
        actionsTaken.push({ type: "set_playback_speed", description: `Set video playback speed to ${speed}x` });
      } else if (act.action === "trimClip" || act.action === "trim") {
        const idx = resolveClipIndex(act.clipId || "");
        if (idx >= 0 && nextClips[idx]) {
          nextClips[idx] = { ...nextClips[idx], start: act.start ?? nextClips[idx].start, duration: act.duration ?? nextClips[idx].duration };
          actionsTaken.push({ type: "trim_clip", description: `Trimmed clip "${nextClips[idx].name}" to ${act.duration ?? nextClips[idx].duration}s` });
        }
      } else if (act.action === "deleteClip" || act.action === "delete") {
        const idx = resolveClipIndex(act.clipId || "");
        if (idx >= 0) {
          nextClips.splice(idx, 1);
          actionsTaken.push({ type: "delete_clip", description: `Deleted clip "${nextClips[idx]?.name || act.clipId}"` });
        }
      } else if (act.action === "addTextClip" || act.action === "add_text_clip") {
        nextClips.push({
          id: `ai-text-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          name: act.text || "AI Overlay",
          type: "text",
          start: act.start ?? 0,
          duration: act.duration ?? 3.5,
          trackIndex: 0,
          text: act.text,
          transform: { x: 0, y: 30, width: 85, height: 18, scale: 1, rotation: 0, opacity: 1 },
          style: { fontSize: act.style?.fontSize || 32, color: act.style?.color || "#FFFFFF", fontFamily: act.style?.fontFamily || "Inter, sans-serif", fontWeight: 700, textAlign: "center", shadow: act.style?.shadow || "0 2px 12px rgba(0,0,0,0.7)" },
          animation: { in: act.animation || "pop", out: "fade", duration: 0.4 },
        });
        actionsTaken.push({ type: "add_text_overlay", description: `Added text overlay "${act.text}"` });
      } else if (act.action === "updateClipStyle" || act.action === "update_style") {
        const idx = resolveClipIndex(act.clipId || "");
        if (idx >= 0 && nextClips[idx]) {
          nextClips[idx] = { ...nextClips[idx], style: { ...(nextClips[idx].style || {}), ...(act.style || {}) } };
          actionsTaken.push({ type: "update_text_style", description: `Updated style of clip "${nextClips[idx].name}"` });
        }
      } else if (act.action === "autoCutEveryNSeconds" || act.action === "auto_cut") {
        const interval = act.interval || 2.5;
        const videoClips = nextClips.filter((c) => c.type === "video");
        const otherClips = nextClips.filter((c) => c.type !== "video");
        const splitClips: any[] = [];
        for (const vc of videoClips) {
          if (vc.duration > interval + 0.5) {
            let offset = 0;
            let count = 0;
            while (offset < vc.duration) {
              const dur = Math.min(interval, Math.round((vc.duration - offset) * 10) / 10);
              if (dur < 0.5 && splitClips.length > 0) {
                splitClips[splitClips.length - 1].duration += dur;
                break;
              }
              splitClips.push({ ...vc, id: `${vc.id}-seg-${count}-${Date.now()}`, name: `${vc.name} (Beat ${count + 1})`, start: vc.start + offset, duration: dur, trimStart: (vc.trimStart || 0) + offset });
              offset += dur;
              count++;
            }
          } else {
            splitClips.push(vc);
          }
        }
        nextClips = [...splitClips, ...otherClips];
        actionsTaken.push({ type: "auto_cut", description: `Auto-cut every ${interval}s into pacing beats` });
      } else if (act.action === "generateBeatCaptions" || act.action === "generate_captions") {
        const captionClips: any[] = (act.text || "")
          .split("\n")
          .map((l: string) => l.trim())
          .filter(Boolean)
          .map((line: string, i: number) => ({
            id: `ai-cap-${Date.now()}-${i}`,
            name: `AI Caption ${i + 1}`,
            type: "text",
            start: act.start ?? 0,
            duration: 3,
            trackIndex: 0,
            text: line,
            transform: { x: 0, y: 30, width: 85, height: 16, scale: 1, rotation: 0, opacity: 1 },
            style: { fontSize: 30, color: "#E9A23B", fontFamily: "'Playfair Display', serif", fontWeight: 700, textAlign: "center", shadow: "0 0 20px rgba(251,191,36,0.5)" },
            animation: { in: "word-reveal", out: "fade", duration: 0.5 },
          }));
        nextClips = [...nextClips, ...captionClips];
        actionsTaken.push({ type: "generate_captions", description: `Generated ${captionClips.length} beat captions from script text` });
      }
    }
  }

  if (Array.isArray(parsed.timeline_mutations)) {
    for (const mut of parsed.timeline_mutations) {
      if (!mut?.text) continue;
      const start = Number(mut.start ?? 0);
      const end = Number(mut.end ?? start + 3.0);
      const duration = Math.max(0.5, Math.round((end - start) * 100) / 100);
      nextClips.push({
        id: `ai-mut-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        name: mut.text.slice(0, 32),
        type: "text",
        start,
        duration,
        trackIndex: 0,
        text: mut.text,
        transform: { x: 0, y: 28, width: 85, height: 18, scale: 1, rotation: 0, opacity: 1 },
        style: {
          fontSize: mut.style?.fontSize || 34,
          color: mut.style?.color || "#F3F4F6",
          fontFamily: mut.style?.fontFamily || "Mona Sans, sans-serif",
          fontWeight: mut.style?.fontWeight || 700,
          textAlign: "center",
          shadow: mut.style?.shadow || "0 2px 12px rgba(0,0,0,0.75)",
        },
        animation: { in: "pop", out: "fade", duration: 0.35 },
      });
      actionsTaken.push({
        type: "timeline_mutation",
        description: `Added T0 overlay "${mut.text}" (${start.toFixed(1)}s to ${end.toFixed(1)}s)`,
      });
    }
  }

  nextTimeline.clips = nextClips;
  return {
    timeline: nextTimeline,
    message: parsed.summary || "AI Director updated the composition successfully.",
    actionsTaken,
    ffmpegPipeline: parsed.ffmpeg_pipeline || parsed.skill_pipeline,
  };
}
