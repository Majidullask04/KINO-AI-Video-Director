"use client";

import { authFetch } from "@/lib/auth-fetch";
import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  Terminal,
  Play,
  RotateCcw,
  Square,
  Sparkles,
  Layers,
  CheckCircle2,
  X,
} from "lucide-react";
import { Project } from "@/types";
import { getBackendUrl, getBackendWsUrl, getBackendHostLabel } from "@/utils/media";
import { useAgentStore, getCliIdFromEngine, EngineId } from "@/lib/agent-store";

interface CliTerminalDrawerProps {
  activeProject: Project | null;
  isOpen: boolean;
  onToggle: () => void;
  onCheckpointCreated?: () => void;
  /** Called when the backend reports the workspace changed (terminal/agent/plan). */
  onWorkspaceUpdated?: () => void;
}

type ConnectionState = "connecting" | "connected" | "reconnecting" | "offline";

interface WsMessage {
  type: string;
  text?: string;
  stage_index?: number;
  passed?: boolean;
  commit_hash?: string;
  exit_code?: number;
  message?: string;
}

const RECONNECT_DELAYS_MS = [1000, 2000, 4000, 10000];

interface PlanStage {
  id: string;
  name: string;
  status: "idle" | "running" | "passed" | "warning";
}

const STAGE_DOT: Record<PlanStage["status"], string> = {
  idle: "bg-faint",
  running: "bg-accent",
  passed: "bg-success",
  warning: "bg-warning",
};

export const CliTerminalDrawer: React.FC<CliTerminalDrawerProps> = ({
  activeProject,
  isOpen,
  onToggle,
  onCheckpointCreated,
  onWorkspaceUpdated,
}) => {
  const storeEngine = useAgentStore((s) => s.selectedEngine);
  const setStoreEngine = useAgentStore((s) => s.setSelectedEngine);
  const [drawerMode, setDrawerMode] = useState<"plan" | "command">("plan");
  const [selectedPlan, setSelectedPlan] = useState<string>("quick_edit");
  const [selectedAgent, setSelectedAgent] = useState<string>(() => getCliIdFromEngine(storeEngine) || "opencode");
  const [showRawLogs, setShowRawLogs] = useState<boolean>(true);
  const [elapsedSec, setElapsedSec] = useState<number>(0);

  useEffect(() => {
    const cliId = getCliIdFromEngine(storeEngine);
    if (cliId) setSelectedAgent(cliId);
  }, [storeEngine]);

  const [isRunning, setIsRunning] = useState<boolean>(false);

  useEffect(() => {
    if (!isRunning) {
      setElapsedSec(0);
      return;
    }
    const id = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [isRunning]);
  const [briefInput, setBriefInput] = useState<string>(
    "High-energy product reveal with kinetic typography and smooth GSAP zooms"
  );
  const [commandInput, setCommandInput] = useState<string>("npx hyperframes check");
  const [logs, setLogs] = useState<string[]>([
    "KINO local host CLI & autonomous agent engine initialized.",
    "Ready for workflows.",
  ]);
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  const [activeStageIndex, setActiveStageIndex] = useState<number>(-1);
  const [stages, setStages] = useState<PlanStage[]>([
    { id: "script_storyboard", name: "Narrative", status: "idle" },
    { id: "design_tokens", name: "Brand tokens", status: "idle" },
    { id: "composition", name: "Composition", status: "idle" },
    { id: "verify_heal", name: "Quality gate", status: "idle" },
  ]);

  const wsRef = useRef<WebSocket | null>(null);
  const logContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onToggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onToggle]);

  // WebSocket connection with exponential-backoff reconnect. The desktop shell
  // restarts the backend independently of the UI, so the drawer must recover
  // instead of dead-ending on a single "WebSocket disconnected" state.
  const hasConnectedRef = useRef(false);

  const handleWebSocketMessage = useCallback(
    (data: WsMessage) => {
      switch (data.type) {
        case "stdout":
          setLogs((prev) => [...prev, data.text ?? ""]);
          break;
        case "plan_start":
          setIsRunning(true);
          setActiveStageIndex(-1);
          setStages((prev) => prev.map((s) => ({ ...s, status: "idle" })));
          break;
        case "stage_start":
          setActiveStageIndex(data.stage_index ?? -1);
          setStages((prev) =>
            prev.map((s, idx) =>
              idx === data.stage_index ? { ...s, status: "running" } : s
            )
          );
          break;
        case "stage_complete":
          setStages((prev) =>
            prev.map((s, idx) =>
              idx === data.stage_index
                ? { ...s, status: data.passed !== false ? "passed" : "warning" }
                : s
            )
          );
          break;
        case "checkpoint_created":
          setLogs((prev) => [
            ...prev,
            `\n[Git checkpoint] Workspace committed: ${data.commit_hash || "HEAD"}`,
          ]);
          if (onCheckpointCreated) onCheckpointCreated();
          break;
        case "command_complete":
          setIsRunning(false);
          setLogs((prev) => [...prev, `[Exit code ${data.exit_code}]`]);
          break;
        case "workspace_updated":
          if (onWorkspaceUpdated) onWorkspaceUpdated();
          break;
        case "plan_complete":
          setIsRunning(false);
          setActiveStageIndex(-1);
          setLogs((prev) => [...prev, "\n[Plan complete] Autonomous execution finished."]);
          break;
        case "cancelled":
          setIsRunning(false);
          setLogs((prev) => [...prev, "\n[Cancelled] Process stopped by user."]);
          break;
        case "error":
          setLogs((prev) => [...prev, `\n[Error] ${data.message}`]);
          setIsRunning(false);
          break;
      }
    },
    [onCheckpointCreated, onWorkspaceUpdated]
  );

  useEffect(() => {
    if (!activeProject?.id) {
      return;
    }

    let disposed = false;
    let attempt = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let socket: WebSocket | null = null;
    hasConnectedRef.current = false;

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
      attempt += 1;
      setConnectionState("reconnecting");
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, delay);
    };

    const connect = () => {
      if (disposed) return;
      setConnectionState(attempt === 0 ? "connecting" : "reconnecting");
      const wsUrl = `${getBackendWsUrl()}/api/cli/ws/${activeProject.id}`;
      try {
        socket = new WebSocket(wsUrl);
      } catch (e) {
        console.warn("WebSocket connection error:", e);
        scheduleReconnect();
        return;
      }
      wsRef.current = socket;

      socket.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setConnectionState("connected");
        if (!hasConnectedRef.current) {
          hasConnectedRef.current = true;
          setLogs((prev) => [...prev, "CLI bridge connected."]);
        }
      };

      socket.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as WsMessage;
          handleWebSocketMessage(data);
        } catch {
          setLogs((prev) => [...prev, String(event.data)]);
        }
      };

      socket.onerror = () => {
        // `onclose` always follows and owns reconnection scheduling.
        try {
          socket?.close();
        } catch {
          /* noop */
        }
      };

      socket.onclose = () => {
        if (wsRef.current === socket) wsRef.current = null;
        if (disposed) return;
        scheduleReconnect();
      };
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current === socket) wsRef.current = null;
      try {
        socket?.close();
      } catch {
        /* noop */
      }
    };
  }, [activeProject?.id, handleWebSocketMessage]);

  const effectiveConnection: ConnectionState = activeProject ? connectionState : "offline";
  const statusLabel = isRunning
    ? "Running"
    : effectiveConnection === "connected"
      ? "Connected"
      : effectiveConnection === "offline"
        ? "Offline"
        : "Reconnecting…";
  const statusDotClass = isRunning
    ? "is-live"
    : effectiveConnection === "connected"
      ? "is-live"
      : effectiveConnection === "offline"
        ? "is-error"
        : "is-warn";
  const statusTextClass = isRunning
    ? "text-accent"
    : effectiveConnection === "connected"
      ? "text-success"
      : effectiveConnection === "offline"
        ? "text-error"
        : "text-warning";

  const runPlan = () => {
    if (!activeProject) return;
    setIsRunning(true);
    setLogs((prev) => [
      ...prev,
      `\n[Autonomous plan] Starting “${selectedPlan}” with ${selectedAgent.toUpperCase()}…`,
      `Brief: “${briefInput}”`,
    ]);
    setStages((prev) => prev.map((s) => ({ ...s, status: "idle" })));
    setActiveStageIndex(-1);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          action: "run_plan",
          plan_id: selectedPlan,
          agent_id: selectedAgent,
          brief: briefInput,
        })
      );
    } else {
      setLogs((prev) => [
        ...prev,
        "[Fallback] CLI WebSocket is reconnecting; sending this directive as a single agent request over HTTP…",
      ]);
      authFetch(`${getBackendUrl()}/api/cli/agent/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_id: activeProject.id,
          agent_id: selectedAgent,
          prompt: briefInput,
        }),
      })
        .then((r) => r.json())
        .then((d) => {
          setLogs((prev) => [...prev, d.stdout || d.stderr || "Executed"]);
          if (d.workspace_updated && onWorkspaceUpdated) onWorkspaceUpdated();
          setIsRunning(false);
        })
        .catch((e) => {
          setLogs((prev) => [...prev, `Error: ${String(e)}`]);
          setIsRunning(false);
        });
    }
  };

  const killProcess = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ action: "kill" }));
    }
    if (activeProject) {
      authFetch(`${getBackendUrl()}/api/cli/kill`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project_id: activeProject.id }),
      });
    }
    setIsRunning(false);
  };

  const runSingleCommand = () => {
    if (!commandInput.trim() || !activeProject) return;
    setIsRunning(true);
    setLogs((prev) => [...prev, `\n$ ${commandInput}`]);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          action: "run_command",
          command: commandInput,
        })
      );
      // Stay in the "Running" state until `command_complete` arrives.
    } else {
      authFetch(`${getBackendUrl()}/api/cli/execute`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: commandInput,
          project_id: activeProject.id,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.stdout) setLogs((prev) => [...prev, data.stdout]);
          if (data.stderr) setLogs((prev) => [...prev, `[stderr] ${data.stderr}`]);
          setLogs((prev) => [...prev, `[Exit code ${data.exit_code}]`]);
          if (data.workspace_updated && onWorkspaceUpdated) onWorkspaceUpdated();
        })
        .finally(() => setIsRunning(false));
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[400] flex justify-end bg-scrim backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onToggle();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Host CLI and autonomous plans"
        className="flex h-full w-full max-w-[560px] flex-col border-l border-rule-2 bg-paper-2"
      >
        {/* Header */}
        <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-rule px-4">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal size={15} className="text-accent" />
            <span className="truncate text-[12.5px] font-semibold text-ink">Host CLI</span>
            <span className={`ui-status h-5 ${statusTextClass}`}>
              <span className={`ui-status-dot ${statusDotClass}`} />
              {statusLabel}
            </span>
          </div>
          <button onClick={onToggle} className="ui-icon-btn h-7 w-7" aria-label="Close host CLI">
            <X size={14} />
          </button>
        </div>

        {/* Mode + actions */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-rule bg-paper-2 px-3 py-2">
          <div className="ui-seg">
            <button
              onClick={() => setDrawerMode("plan")}
              role="tab"
              aria-selected={drawerMode === "plan"}
              className="ui-seg-item"
            >
              Plan
            </button>
            <button
              onClick={() => setDrawerMode("command")}
              role="tab"
              aria-selected={drawerMode === "command"}
              className="ui-seg-item"
            >
              Shell
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setLogs([])}
              className="ui-icon-btn h-7 w-7"
              title="Clear terminal"
              aria-label="Clear terminal"
            >
              <RotateCcw size={12} />
            </button>
            {isRunning ? (
              <button onClick={killProcess} className="btn-danger h-7 border border-error/30 px-2 text-[10px]">
                <Square size={10} fill="currentColor" />
                Abort
              </button>
            ) : drawerMode === "plan" ? (
              <button onClick={runPlan} disabled={!activeProject} className="btn-primary h-7 px-2.5 text-[10px]">
                <Sparkles size={11} />
                Run plan
              </button>
            ) : null}
          </div>
        </div>

        {/* Plan controls */}
        {drawerMode === "plan" && (
          <div className="shrink-0 space-y-2 border-b border-rule bg-paper px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="ui-label mb-0 shrink-0">Plan</span>
                <select
                  value={selectedPlan}
                  onChange={(e) => setSelectedPlan(e.target.value)}
                  disabled={isRunning}
                  className="ui-input h-7 min-w-0 flex-1 text-[10px]"
                >
                  <option value="quick_edit">Quick Edit (Single-Turn)</option>
                  <option value="full_production">Full video production</option>
                  <option value="kinetic_typography">Kinetic typography</option>
                  <option value="social_vertical">Social 9:16 reflow</option>
                </select>
              </label>
              <label className="flex min-w-0 flex-1 items-center gap-1.5">
                <span className="ui-label mb-0 shrink-0">Agent</span>
                <select
                  value={selectedAgent}
                  onChange={(e) => {
                    const id = e.target.value;
                    setSelectedAgent(id);
                    if (id !== "custom") {
                      setStoreEngine(`cli:${id}` as EngineId);
                    }
                  }}
                  disabled={isRunning}
                  className="ui-input h-7 min-w-0 flex-1 text-[10px] text-accent"
                >
                  <option value="opencode">OpenCode</option>
                  <option value="claude">Claude Code</option>
                  <option value="gemini">Gemini CLI</option>
                  <option value="codex">Codex CLI</option>
                  <option value="custom">Shell script</option>
                </select>
              </label>
            </div>

            <input
              type="text"
              value={briefInput}
              onChange={(e) => setBriefInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !isRunning) runPlan();
              }}
              disabled={isRunning}
              placeholder="Creative brief or directive…"
              aria-label="Creative brief"
              className="ui-input h-8"
            />

            <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
              {stages.map((stage, idx) => {
                const isCurrent = activeStageIndex === idx;
                return (
                  <span
                    key={stage.id}
                    className={`ui-chip h-6 shrink-0 ${
                      isCurrent ? "ui-chip-accent" : stage.status === "passed" ? "ui-chip-success" : ""
                    }`}
                  >
                    {stage.status === "passed" ? (
                      <CheckCircle2 size={10} />
                    ) : (
                      <span className={`h-1.5 w-1.5 rounded-full ${STAGE_DOT[stage.status]}`} />
                    )}
                    {stage.name}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* Terminal log */}
        <div
          ref={logContainerRef}
          className="num min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap bg-paper px-3.5 py-3 text-[10.5px] leading-5"
        >
          {/* Current Action Banner + Raw Logs Toggle */}
          <div className="mb-2 flex items-center justify-between rounded border border-white/[0.08] bg-[#101318] px-2.5 py-1.5 font-sans text-[11px]">
            <div className="flex items-center gap-2 min-w-0">
              <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${isRunning ? "bg-[#10B981]" : "bg-zinc-500"}`} />
              <span className="truncate text-[#F3F4F6]">
                {isRunning
                  ? `${selectedAgent} is editing workspace…`
                  : logs.length > 0
                  ? "Ready · Last run finished"
                  : "Idle · Ready for Quick Edit or Full Production"}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {isRunning && (
                <span className="font-mono text-[10px] text-[#9CA3AF] tabular-nums">
                  {String(Math.floor(elapsedSec / 60)).padStart(2, "0")}:{String(elapsedSec % 60).padStart(2, "0")}
                </span>
              )}
              <button
                type="button"
                onClick={() => setShowRawLogs((v) => !v)}
                className="text-[10px] text-[#9CA3AF] hover:text-[#F3F4F6]"
              >
                {showRawLogs ? "Hide raw logs" : "Show raw logs"}
              </button>
            </div>
          </div>

          {!showRawLogs ? null : logs.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <Layers size={18} className="text-faint" />
              <p className="font-sans text-[11px] text-muted">Terminal is clear. Run a plan or command.</p>
            </div>
          ) : (
            logs.map((line, idx) => (
              <div
                key={idx}
                className={
                  line.startsWith("$")
                    ? "text-accent"
                    : line.includes("[Error]") || line.includes("[stderr]") || line.includes("❌")
                    ? "text-error"
                    : line.includes("[Plan complete]") ||
                      line.includes("[Git checkpoint]") ||
                      line.includes("[Quality Gate PASSED]")
                    ? "text-success"
                    : line.includes("⚠") || line.includes("[Self-Healing Loop]")
                    ? "text-warning"
                    : "text-ink-2"
                }
              >
                {line}
              </div>
            ))
          )}
        </div>

        {/* Command bar */}
        {drawerMode === "command" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runSingleCommand();
            }}
            className="flex shrink-0 items-center gap-2 border-t border-rule bg-paper-2 px-3 py-2.5"
          >
            <span className="font-mono text-[12px] font-bold text-accent">$</span>
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              placeholder="npx hyperframes check"
              aria-label="Command"
              disabled={isRunning}
              className="num min-w-0 flex-1 bg-transparent text-[11px] text-ink outline-none placeholder:text-faint"
            />
            <button type="submit" disabled={isRunning} className="btn-primary h-7 px-3 text-[10px]">
              <Play size={10} />
              Run
            </button>
          </form>
        )}

        <div className="flex h-9 shrink-0 items-center justify-between border-t border-rule px-3 text-[10px] text-faint">
          <span className="font-mono truncate">
            {activeProject ? activeProject.title : "No production open"}
          </span>
          <span className="font-mono">{getBackendHostLabel()}</span>
        </div>
      </div>
    </div>
  );
};
