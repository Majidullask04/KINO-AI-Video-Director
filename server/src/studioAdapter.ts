import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { validateCompositionHtml } from "@hyperframes/parsers";
import { bundleToSingleHtml } from "@hyperframes/core/compiler";
import {
  openProjectHistory,
  PREVIEW_BUNDLE_OPTIONS,
  type ProjectHistory,
  type ResolvedProject,
  type RenderJobState,
  type StudioApiAdapter,
} from "@hyperframes/studio-server";
import { getAugmentedEnv, getHyperframesBin, getProjectsDir } from "./env.js";

const historyCache = new Map<string, Promise<ProjectHistory>>();
const signatureMap = new Map<string, string>();
const activeRenders = new Map<string, { proc: ChildProcess; state: RenderJobState }>();

function safeProjectDir(id: string): string | null {
  if (!id || id.includes("..") || id.includes("/") || id.includes("\\")) {
    return null;
  }
  const root = path.resolve(getProjectsDir());
  const dir = path.resolve(root, id);
  if (!dir.startsWith(root + path.sep)) return null;
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return null;
  return dir;
}

function readProjectTitle(dir: string, fallbackId: string): string {
  const metaPath = path.join(dir, "meta.json");
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf-8"));
      if (typeof meta.name === "string" && meta.name.trim()) return meta.name.trim();
      if (typeof meta.title === "string" && meta.title.trim()) return meta.title.trim();
    } catch {
      // ignore invalid meta.json
    }
  }
  return fallbackId;
}

export function createKinoStudioAdapter(): StudioApiAdapter {
  return {
    listProjects(): ResolvedProject[] {
      const root = getProjectsDir();
      if (!fs.existsSync(root)) return [];
      const entries = fs.readdirSync(root, { withFileTypes: true });
      const projects: ResolvedProject[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
        const dir = path.join(root, entry.name);
        if (!fs.existsSync(path.join(dir, "index.html")) && !fs.existsSync(path.join(dir, "meta.json"))) {
          continue;
        }
        projects.push({
          id: entry.name,
          dir,
          title: readProjectTitle(dir, entry.name),
        });
      }
      return projects;
    },

    resolveProject(id: string): ResolvedProject | null {
      const dir = safeProjectDir(id);
      if (!dir) return null;
      return {
        id,
        dir,
        title: readProjectTitle(dir, id),
      };
    },

    async history(project: ResolvedProject) {
      let cached = historyCache.get(project.dir);
      if (!cached) {
        cached = openProjectHistory({
          projectDir: project.dir,
          historyRoot: path.join(project.dir, ".hyperframes", "history"),
        });
        historyCache.set(project.dir, cached);
      }
      try {
        return await cached;
      } catch {
        historyCache.delete(project.dir);
        return null;
      }
    },

    async bundle(projectDir, options) {
      try {
        let html = await bundleToSingleHtml(projectDir, {
          ...PREVIEW_BUNDLE_OPTIONS,
          ...options,
        });
        html = html.replace(
          'data-hyperframes-preview-runtime="1" src=""',
          'data-hyperframes-preview-runtime="1" src="/api/runtime.js"'
        );
        if (!html.includes('src="/api/runtime.js"') && html.includes("</head>")) {
          html = html.replace(
            "</head>",
            '<script data-hyperframes-preview-runtime="1" src="/api/runtime.js"></script>\n</head>'
          );
        }
        return html;
      } catch (err) {
        console.error("[kino-studio] bundle failed:", err);
        return null;
      }
    },

    getProjectSignature(projectDir: string): string {
      const existing = signatureMap.get(projectDir);
      if (existing) return existing;
      const indexPath = path.join(projectDir, "index.html");
      const mtime = fs.existsSync(indexPath) ? String(fs.statSync(indexPath).mtimeMs) : "0";
      const sig = `kino-${mtime}`;
      signatureMap.set(projectDir, sig);
      return sig;
    },

    invalidateProjectSignature(projectDir: string) {
      signatureMap.delete(projectDir);
    },

    outsideAssetsAllowed() {
      return true;
    },

    lint(html: string, opts) {
      try {
        const res = validateCompositionHtml(html);
        const findings = [
          ...(res.errors || []).map((msg: string) => ({
            severity: "error",
            message: msg,
            file: opts?.filePath || "index.html",
          })),
          ...(res.warnings || []).map((msg: string) => ({
            severity: "warning",
            message: msg,
            file: opts?.filePath || "index.html",
          })),
        ];
        return { findings };
      } catch (err) {
        return {
          findings: [
            {
              severity: "error",
              message: err instanceof Error ? err.message : String(err),
              file: opts?.filePath || "index.html",
            },
          ],
        };
      }
    },

    runtimeUrl: "/api/runtime.js",

    rendersDir(project: ResolvedProject): string {
      const dir = path.join(project.dir, "renders");
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    },

    startRender(opts): RenderJobState {
      fs.mkdirSync(path.dirname(opts.outputPath), { recursive: true });
      const state: RenderJobState = {
        id: opts.jobId,
        status: "rendering",
        progress: 0,
        stage: "Starting HyperFrames render...",
        outputPath: opts.outputPath,
        cancel: () => {
          const entry = activeRenders.get(opts.jobId);
          if (entry) {
            state.status = "cancelled";
            try {
              entry.proc.kill("SIGTERM");
            } catch {
              // ignore
            }
          }
        },
      };

      const bin = getHyperframesBin();
      const fpsStr =
        typeof opts.fps === "object" && opts.fps !== null && "num" in opts.fps
          ? String(Math.round((opts.fps as { num: number; den: number }).num / ((opts.fps as { num: number; den: number }).den || 1)))
          : String(opts.fps || 30);

      const args = [
        "render",
        opts.project.dir,
        "-o",
        opts.outputPath,
        "--fps",
        fpsStr,
        "--quality",
        opts.quality || "standard",
      ];
      if (opts.composition) {
        args.push("--entry", opts.composition);
      }

      const proc = spawn(bin, args, {
        cwd: opts.project.dir,
        env: getAugmentedEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });

      activeRenders.set(opts.jobId, { proc, state });

      const parseProgress = (chunk: Buffer) => {
        const text = chunk.toString("utf-8");
        const pctMatch = text.match(/(\d{1,3})%/);
        if (pctMatch) {
          const pct = Math.min(99, Math.max(1, parseInt(pctMatch[1], 10)));
          state.progress = pct;
        }
        const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        if (lines.length > 0) {
          state.stage = lines[lines.length - 1].slice(0, 140);
        }
      };

      proc.stdout?.on("data", parseProgress);
      proc.stderr?.on("data", parseProgress);

      proc.on("close", (code) => {
        activeRenders.delete(opts.jobId);
        if (state.status === "cancelled") return;
        if (code === 0 && fs.existsSync(opts.outputPath)) {
          state.status = "complete";
          state.progress = 100;
          state.stage = "Render complete";
        } else {
          state.status = "failed";
          state.error = `HyperFrames render exited with code ${code}`;
        }
      });

      proc.on("error", (err) => {
        activeRenders.delete(opts.jobId);
        if (state.status === "cancelled") return;
        state.status = "failed";
        state.error = err.message;
      });

      return state;
    },
  };
}
