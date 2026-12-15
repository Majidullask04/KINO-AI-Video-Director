"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { getApiBase } from "@/utils/media";
import { authFetch } from "@/lib/auth-fetch";

export type EngineId =
  | "cli:opencode"
  | "cli:claude"
  | "cli:gemini"
  | "cli:codex"
  | "ollama"
  | "api:gemini"
  | "api:openai"
  | "api:anthropic"
  | "api:openrouter"
  | "rules";

export interface CliAgentInfo {
  id: string;
  name: string;
  command: string;
  description: string;
  available: boolean;
}

export interface AgentOptionMeta {
  id: EngineId;
  label: string;
  subtitle: string;
  group: "Local CLI Agents" | "Local LLM" | "Cloud API (BYOK)" | "Offline";
  isCli: boolean;
  cliId?: string;
}

export const ALL_ENGINE_OPTIONS: AgentOptionMeta[] = [
  { id: "cli:opencode", label: "OpenCode CLI", subtitle: "opencode run · zero API key", group: "Local CLI Agents", isCli: true, cliId: "opencode" },
  { id: "cli:claude", label: "Claude Code", subtitle: "claude -p · zero API key", group: "Local CLI Agents", isCli: true, cliId: "claude" },
  { id: "cli:gemini", label: "Gemini CLI", subtitle: "gemini -p · zero API key", group: "Local CLI Agents", isCli: true, cliId: "gemini" },
  { id: "cli:codex", label: "Codex CLI", subtitle: "codex exec · zero API key", group: "Local CLI Agents", isCli: true, cliId: "codex" },
  { id: "ollama", label: "Ollama Local", subtitle: "127.0.0.1:11434 · local LLM", group: "Local LLM", isCli: false },
  { id: "api:gemini", label: "Google Gemini", subtitle: "gemini-3.8-flash · BYOK", group: "Cloud API (BYOK)", isCli: false },
  { id: "api:openai", label: "OpenAI", subtitle: "gpt-4o · BYOK", group: "Cloud API (BYOK)", isCli: false },
  { id: "api:anthropic", label: "Anthropic Claude", subtitle: "claude-sonnet-4-5 · BYOK", group: "Cloud API (BYOK)", isCli: false },
  { id: "api:openrouter", label: "OpenRouter", subtitle: "Multi-model · BYOK", group: "Cloud API (BYOK)", isCli: false },
  { id: "rules", label: "Offline Quick Rules", subtitle: "Deterministic · opt-in only", group: "Offline", isCli: false },
];

interface AgentStoreState {
  selectedEngine: EngineId;
  cliAgents: CliAgentInfo[];
  ollamaModel: string;
  ollamaUrl: string;
  hasLoadedAgents: boolean;
  hasAutoSelected: boolean;
  setSelectedEngine: (engine: EngineId) => void;
  setOllamaModel: (model: string) => void;
  setOllamaUrl: (url: string) => void;
  loadCliAgents: (hasCloudKey?: boolean) => Promise<void>;
}

export const useAgentStore = create<AgentStoreState>()(
  persist(
    (set, get) => ({
      selectedEngine: "cli:opencode",
      cliAgents: [],
      ollamaModel: "qwen2.5-coder:14b",
      ollamaUrl: "http://127.0.0.1:11434",
      hasLoadedAgents: false,
      hasAutoSelected: false,

      setSelectedEngine: (engine) => set({ selectedEngine: engine, hasAutoSelected: true }),
      setOllamaModel: (ollamaModel) => set({ ollamaModel }),
      setOllamaUrl: (ollamaUrl) => set({ ollamaUrl }),

      loadCliAgents: async (hasCloudKey = false) => {
        try {
          const res = await authFetch(`${getApiBase()}/api/cli/agents`);
          if (!res.ok) return;
          const data = await res.json();
          const agents: CliAgentInfo[] = Array.isArray(data.agents) ? data.agents : [];
          set({ cliAgents: agents, hasLoadedAgents: true });

          // Auto-select the first installed local CLI agent (prefer opencode or claude)
          // on first launch when no cloud API key is configured.
          if (!get().hasAutoSelected && !hasCloudKey) {
            const preferredOrder = ["opencode", "claude", "gemini", "codex"];
            for (const pid of preferredOrder) {
              const found = agents.find((a) => a.id === pid && a.available);
              if (found) {
                set({ selectedEngine: `cli:${found.id}` as EngineId, hasAutoSelected: true });
                return;
              }
            }
          }
        } catch {
          // Backend offline; keep persisted selection
        }
      },
    }),
    {
      name: "kino-agent-store-v1",
      partialize: (state) => ({
        selectedEngine: state.selectedEngine,
        ollamaModel: state.ollamaModel,
        ollamaUrl: state.ollamaUrl,
        hasAutoSelected: state.hasAutoSelected,
      }),
    }
  )
);

export function getCliIdFromEngine(engine: EngineId): string | null {
  return engine.startsWith("cli:") ? engine.slice(4) : null;
}

export function getEngineDisplayBadge(
  engine: EngineId,
  cliAgents: CliAgentInfo[],
  hasApiKey: boolean
): { label: string; status: "ready" | "missing" | "offline"; statusText: string } {
  const opt = ALL_ENGINE_OPTIONS.find((o) => o.id === engine) || ALL_ENGINE_OPTIONS[0];
  if (opt.isCli && opt.cliId) {
    const found = cliAgents.find((a) => a.id === opt.cliId);
    const installed = Boolean(found?.available);
    return {
      label: `${opt.label} · Local CLI`,
      status: installed ? "ready" : "missing",
      statusText: installed ? "Installed" : "Not found",
    };
  }
  if (engine === "ollama") {
    return { label: "Ollama · Local LLM", status: "ready", statusText: "Localhost" };
  }
  if (engine === "rules") {
    return { label: "Offline rules", status: "offline", statusText: "Manual opt-in" };
  }
  return {
    label: `${opt.label} · API`,
    status: hasApiKey ? "ready" : "missing",
    statusText: hasApiKey ? "Key ready" : "No API key",
  };
}
