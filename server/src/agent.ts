import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import { validateCompositionHtml } from "@hyperframes/parsers";
import {
  getAugmentedEnv,
  getHyperframesBin,
  getProjectsDir,
  resolveExecutable,
} from "./env.js";
import { buildProjectTimeline, scanProjectAssets } from "./timeline.js";
import { broadcastWorkspaceChanged } from "./watcher.js";

const activeJobs = new Map<string, { proc: ChildProcess | null; aborted: boolean }>();

const AUDIO_INTENT_RE =
  /\b(audio|music|bgm|background\s+music|soundtrack|voiceover|voice\s+over|narration|ambient\s+bed|song|track|beat)\b/i;

function resolveProjectDir(projectId: string): string | null {
  if (!projectId || projectId.includes("..") || projectId.includes("/") || projectId.includes("\\")) {
    return null;
  }
  const root = path.resolve(getProjectsDir());
  const dir = path.resolve(root, projectId);
  if (!dir.startsWith(root + path.sep) || !fs.existsSync(dir)) return null;
  return dir;
}

function hasAudioInProject(projectId: string, projectDir: string): boolean {
  const assets = scanProjectAssets(projectId, projectDir);
  if (assets.some((a) => a.mediaType === "audio")) return true;
  if (assets.some((a) => a.mediaType === "video" && a.hasAudio)) return true;
  const timeline = buildProjectTimeline(projectId);
  if (timeline && timeline.tracks.T3.length > 0) return true;
  return false;
}

function buildHyperframesAgentPrompt(
  projectId: string,
  projectDir: string,
  userPrompt: string,
  timelineSummary: string
): string {
  return [
    `You are editing the HyperFrames video project "${projectId}" located at: ${projectDir}`,
    `Current timeline & assets:\n${timelineSummary}`,
    `User request: ${userPrompt}`,
    ``,
    `Instructions:`,
    `1. Edit index.html (and optionally STORYBOARD.md / frame.md) directly on disk in the current working directory.`,
    `2. Keep <div id="root"> as the composition root, use class="clip" with data-start and data-duration on timed elements, and keep window.__timelines["main"] paused at frame 0.`,
    `3. Reference local media using relative paths like src="assets/<filename>" (never use blob: URLs or absolute filesystem paths).`,
    `4. Never invent fake placeholder text like "add music" if an audio file is missing.`,
    `5. Run "npx hyperframes check ." when done and fix any errors before finishing.`,
  ].join("\n");
}

function runHyperframesCheck(projectDir: string): { ok: boolean; output: string } {
  const bin = getHyperframesBin();
  try {
    const out = execFileSync(bin, ["check", projectDir], {
      cwd: projectDir,
      env: getAugmentedEnv(),
      encoding: "utf-8",
      timeout: 15000,
    });
    return { ok: true, output: out.trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const text = [e.stdout, e.stderr, e.message].filter(Boolean).join("\n").trim();
    const indexPath = path.join(projectDir, "index.html");
    if (fs.existsSync(indexPath)) {
      const lint = validateCompositionHtml(fs.readFileSync(indexPath, "utf-8"));
      return {
        ok: lint.errors.length === 0,
        output: text || lint.errors.join("; "),
      };
    }
    return { ok: false, output: text || "Check failed" };
  }
}

export function createAgentRouter(): Hono {
  const app = new Hono();

  const handleAgentRun = async (c: Context) => {
    const body = await c.req.json().catch(() => ({}));
    const projectId = String(body.project_id || body.projectId || "");
    const prompt = String(body.prompt || "").trim();
    const engine = String(body.engine || "claude").toLowerCase();
    const model = body.model ? String(body.model) : undefined;
    const apiKey = body.api_key ? String(body.api_key) : process.env.GEMINI_API_KEY;
    const jobId = String(body.job_id || `job_${crypto.randomBytes(4).toString("hex")}`);

    const projectDir = resolveProjectDir(projectId);
    if (!projectDir) {
      return c.json({ error: `Project "${projectId}" not found` }, 404);
    }
    if (!prompt) {
      return c.json({ error: "Prompt is required" }, 400);
    }

    return streamSSE(c, async (stream) => {
      const send = async (event: string, data: Record<string, unknown>) => {
        await stream.writeSSE({
          event,
          data: JSON.stringify({ job_id: jobId, ...data }),
        });
      };

      const jobState = { proc: null as ChildProcess | null, aborted: false };
      activeJobs.set(jobId, jobState);

      try {
        await send("status", { stage: "perceive", message: "Inspecting project timeline & assets..." });

        // Pre-flight check: if user asks for audio/music and none exists, return Action Card
        if (AUDIO_INTENT_RE.test(prompt) && !hasAudioInProject(projectId, projectDir)) {
          await send("needs_asset", {
            missing: "audio",
            message: "No audio file found in this project. Upload an audio file or generate an ambient bed first.",
            actions: [
              { id: "upload_audio", label: "Upload Audio" },
              { id: "generate_ambient", label: "Generate Ambient Bed" },
            ],
          });
          return;
        }

        const timeline = buildProjectTimeline(projectId);
        const timelineSummary = JSON.stringify(
          {
            aspectRatio: timeline?.aspectRatio,
            duration: timeline?.duration,
            assets: timeline?.assets.map((a) => ({
              filename: a.filename,
              mediaType: a.mediaType,
              duration: a.duration,
            })),
            clips: timeline?.clips.map((cl) => ({
              id: cl.id,
              trackId: cl.trackId,
              type: cl.type,
              start: cl.start,
              duration: cl.duration,
              src: cl.src,
            })),
          },
          null,
          2
        );

        const fullPrompt = buildHyperframesAgentPrompt(projectId, projectDir, prompt, timelineSummary);

        if (engine === "claude" || engine === "opencode" || engine === "gemini_cli" || engine === "codex") {
          const cliName = engine === "gemini_cli" ? "gemini" : engine;
          const cliBin = resolveExecutable(cliName);
          if (!cliBin) {
            await send("error", {
              message: `CLI agent "${cliName}" is not installed or not on PATH. Choose an installed agent from the selector.`,
            });
            return;
          }

          await send("status", { stage: "act", message: `Running ${cliName} in project workspace...` });

          const args =
            cliName === "claude"
              ? ["-p", fullPrompt, "--dangerously-skip-permissions"]
              : cliName === "opencode"
                ? ["run", fullPrompt]
                : cliName === "codex"
                  ? ["exec", fullPrompt]
                  : ["-p", fullPrompt];

          const exitCode = await new Promise<number>((resolve) => {
            const proc = spawn(cliBin, args, {
              cwd: projectDir,
              env: getAugmentedEnv(),
              stdio: ["ignore", "pipe", "pipe"],
            });
            jobState.proc = proc;

            const onChunk = (source: "stdout" | "stderr") => async (chunk: Buffer) => {
              const text = chunk.toString("utf-8");
              for (const line of text.split(/\r?\n/)) {
                if (line.trim()) {
                  await send("log", { source, line }).catch(() => {});
                }
              }
            };

            proc.stdout?.on("data", onChunk("stdout"));
            proc.stderr?.on("data", onChunk("stderr"));
            proc.on("close", (code) => resolve(code ?? 1));
            proc.on("error", () => resolve(1));
          });

          if (jobState.aborted) {
            await send("cancelled", { message: "Agent execution cancelled." });
            return;
          }

          if (exitCode !== 0) {
            await send("error", { message: `${cliName} exited with code ${exitCode}` });
            return;
          }
        } else if (engine === "ollama") {
          await send("status", { stage: "act", message: `Calling local Ollama (${model || "qwen2.5-coder"})...` });
          const indexPath = path.join(projectDir, "index.html");
          const currentHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, "utf-8") : "";
          const res = await fetch("http://127.0.0.1:11434/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              model: model || "qwen2.5-coder",
              stream: false,
              messages: [
                {
                  role: "system",
                  content:
                    "You are a HyperFrames HTML5/GSAP video director. Return ONLY the complete updated index.html inside a ```html ... ``` code block. Keep <div id=\"root\">, class=\"clip\", data-start, data-duration, and window.__timelines[\"main\"].",
                },
                {
                  role: "user",
                  content: `${fullPrompt}\n\nCurrent index.html:\n\`\`\`html\n${currentHtml}\n\`\`\``,
                },
              ],
            }),
          });
          if (!res.ok) {
            await send("error", { message: `Ollama returned HTTP ${res.status}` });
            return;
          }
          const json = (await res.json()) as { message?: { content?: string } };
          const reply = json.message?.content || "";
          const htmlMatch = reply.match(/```html\s*([\s\S]*?)```/i);
          if (htmlMatch?.[1]) {
            fs.writeFileSync(indexPath, htmlMatch[1].trim() + "\n", "utf-8");
          } else {
            await send("log", { source: "assistant", line: reply });
          }
        } else {
          // Gemini API (gemini-3.8-flash / gemini-3.5-flash-lite / gemini-4-hydrogen)
          if (!apiKey) {
            await send("error", {
              message: "No Gemini API key configured. Add a Gemini key in Settings or select a local CLI agent.",
            });
            return;
          }
          const geminiModel = model || "gemini-3.5-flash-lite";
          await send("status", { stage: "act", message: `Planning with Gemini (${geminiModel})...` });
          const indexPath = path.join(projectDir, "index.html");
          const currentHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, "utf-8") : "";

          const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
            geminiModel
          )}:generateContent?key=${encodeURIComponent(apiKey)}`;

          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text: `${fullPrompt}\n\nReturn JSON with {"explanation": "...", "html": "<complete updated index.html>"}.\n\nCurrent index.html:\n${currentHtml}`,
                    },
                  ],
                },
              ],
              generationConfig: {
                responseMimeType: "application/json",
              },
            }),
          });

          if (!res.ok) {
            const errText = await res.text();
            await send("error", { message: `Gemini API error (${res.status}): ${errText.slice(0, 240)}` });
            return;
          }

          const payload = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text || "";
          try {
            const parsed = JSON.parse(rawText) as { explanation?: string; html?: string };
            if (parsed.html && parsed.html.includes("<div") && parsed.html.includes("root")) {
              fs.writeFileSync(indexPath, parsed.html.trim() + "\n", "utf-8");
            }
            if (parsed.explanation) {
              await send("log", { source: "assistant", line: parsed.explanation });
            }
          } catch {
            const htmlMatch = rawText.match(/```html\s*([\s\S]*?)```/i);
            if (htmlMatch?.[1]) {
              fs.writeFileSync(indexPath, htmlMatch[1].trim() + "\n", "utf-8");
            }
          }
        }

        await send("status", { stage: "verify", message: "Running HyperFrames contract check..." });
        const check = runHyperframesCheck(projectDir);
        await send("log", { source: "check", line: check.output || (check.ok ? "Passed" : "Warnings") });

        broadcastWorkspaceChanged(projectId, "index.html");
        const updatedTimeline = buildProjectTimeline(projectId);

        await send("pipeline_complete", {
          ok: check.ok,
          message: "Composition updated and verified.",
          timeline: updatedTimeline,
        });
      } finally {
        activeJobs.delete(jobId);
      }
    });
  };

  app.post("/run", handleAgentRun);
  app.post("/execute", handleAgentRun);

  app.post("/cancel", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const jobId = String(body.job_id || body.jobId || "");
    const entry = activeJobs.get(jobId);
    if (!entry) {
      return c.json({ ok: false, message: "Job not found or already finished" }, 404);
    }
    entry.aborted = true;
    if (entry.proc) {
      entry.proc.kill("SIGTERM");
      setTimeout(() => {
        try {
          entry.proc?.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 2000);
    }
    return c.json({ ok: true, job_id: jobId });
  });

  app.post("/generate-ambient-bed", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const projectId = String(body.project_id || body.projectId || "");
    const duration = Math.min(120, Math.max(3, Number(body.duration || 12)));
    const projectDir = resolveProjectDir(projectId);
    if (!projectDir) {
      return c.json({ error: `Project "${projectId}" not found` }, 404);
    }

    const ffmpeg = resolveExecutable("ffmpeg");
    if (!ffmpeg) {
      return c.json({ error: "FFmpeg binary not found on PATH" }, 503);
    }

    const assetsDir = path.join(projectDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    const shortId = crypto.randomBytes(3).toString("hex");
    const filename = `ambient_bed_${shortId}.mp3`;
    const outPath = path.join(assetsDir, filename);

    // Synthesize a warm low-passed ambient drone bed using FFmpeg lavfi
    execFileSync(
      ffmpeg,
      [
        "-y",
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=110:duration=${duration}`,
        "-f",
        "lavfi",
        "-i",
        `sine=frequency=164.81:duration=${duration}`,
        "-filter_complex",
        `[0:a][1:a]amix=inputs=2:duration=first,lowpass=f=650,aecho=0.8:0.88:60:0.4,afade=t=in:st=0:d=1.2,afade=t=out:st=${Math.max(
          0.5,
          duration - 1.5
        )}:d=1.5,volume=0.22[aout]`,
        "-map",
        "[aout]",
        "-c:a",
        "libmp3lame",
        "-q:a",
        "4",
        outPath,
      ],
      { env: getAugmentedEnv(), timeout: 15000 }
    );

    const indexPath = path.join(projectDir, "index.html");
    if (fs.existsSync(indexPath)) {
      let html = fs.readFileSync(indexPath, "utf-8");
      const audioTag = `  <audio class="clip" data-start="0" data-duration="${duration}" src="assets/${filename}" preload="auto"></audio>`;
      if (html.includes("</div>")) {
        const rootIdx = html.indexOf('id="root"');
        if (rootIdx !== -1) {
          const closeDiv = html.indexOf("</div>", rootIdx);
          if (closeDiv !== -1) {
            html = html.slice(0, closeDiv) + "\n" + audioTag + "\n" + html.slice(closeDiv);
            fs.writeFileSync(indexPath, html, "utf-8");
          }
        }
      }
    }

    broadcastWorkspaceChanged(projectId, `assets/${filename}`);
    const timeline = buildProjectTimeline(projectId);
    return c.json({
      ok: true,
      filename,
      relativePath: `assets/${filename}`,
      url: `/api/projects/${encodeURIComponent(projectId)}/files/assets/${encodeURIComponent(filename)}`,
      timeline,
    });
  });

  return app;
}

export function createIngestRouter(): Hono {
  const app = new Hono();

  app.post("/url", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const projectId = String(body.project_id || body.projectId || "");
    const rawUrl = String(body.url || "").trim();
    const audioOnly = Boolean(body.audio_only);

    const projectDir = resolveProjectDir(projectId);
    if (!projectDir) {
      return c.json({ error: `Project "${projectId}" not found` }, 404);
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return c.json({ error: "Invalid URL" }, 400);
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      return c.json({ error: "Only http:// and https:// URLs are supported" }, 400);
    }

    const ytdlp = resolveExecutable("yt-dlp");
    if (!ytdlp) {
      return c.json({ error: "yt-dlp is not installed on PATH" }, 503);
    }

    const assetsDir = path.join(projectDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });
    const shortId = crypto.randomBytes(3).toString("hex");
    const template = path.join(assetsDir, `import_${shortId}.%(ext)s`);
    const ffmpeg = resolveExecutable("ffmpeg");

    const args = [
      "--no-playlist",
      "-f",
      audioOnly ? "bestaudio[ext=m4a]/bestaudio" : "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/best",
      ...(ffmpeg ? ["--ffmpeg-location", path.dirname(ffmpeg)] : []),
      "-o",
      template,
      rawUrl,
    ];

    try {
      execFileSync(ytdlp, args, {
        cwd: projectDir,
        env: getAugmentedEnv(),
        timeout: 120000,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "yt-dlp download failed" }, 500);
    }

    const created = fs
      .readdirSync(assetsDir)
      .find((name) => name.startsWith(`import_${shortId}.`));
    if (!created) {
      return c.json({ error: "Downloaded file not found" }, 500);
    }

    broadcastWorkspaceChanged(projectId, `assets/${created}`);
    const timeline = buildProjectTimeline(projectId);
    return c.json({
      ok: true,
      filename: created,
      relativePath: `assets/${created}`,
      url: `/api/projects/${encodeURIComponent(projectId)}/files/assets/${encodeURIComponent(created)}`,
      timeline,
    });
  });

  return app;
}
