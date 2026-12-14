"use client";

import { authFetch } from "@/lib/auth-fetch";
import React, { useState, useEffect } from "react";
import {
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Cpu,
  Terminal,
  Circle,
} from "lucide-react";
import { getBackendUrl, getBackendHostLabel } from "@/utils/media";
import { Modal } from "./ui/Modal";

interface SettingsDoctorModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface AgentProfile {
  id: string;
  name: string;
  command?: string;
  description?: string;
  available?: boolean;
}

function ToolRow({
  label,
  value,
  ok,
  detail,
}: {
  label: string;
  value: string;
  ok: boolean;
  detail?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-md border border-rule bg-paper-3 px-3 py-2.5">
      <div className="min-w-0">
        <p className="text-[12px] font-medium text-ink">{label}</p>
        <p className="mt-0.5 truncate font-mono text-[10px] text-muted" title={value}>
          {value}
        </p>
        {detail && <p className="mt-0.5 text-[10px] text-faint">{detail}</p>}
      </div>
      <span
        className={`flex shrink-0 items-center gap-1.5 font-mono text-[10px] ${
          ok ? "text-success" : "text-warning"
        }`}
      >
        {ok ? <CheckCircle2 size={13} /> : <AlertCircle size={13} />}
        {ok ? "Ready" : "Check"}
      </span>
    </div>
  );
}

export const SettingsDoctorModal: React.FC<SettingsDoctorModalProps> = ({ isOpen, onClose }) => {
  const [prereqs, setPrereqs] = useState<any>(null);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      loadPrerequisites();
    }
  }, [isOpen]);

  const loadPrerequisites = async (force = false) => {
    setIsLoading(true);
    setError(null);

    const timeout = new Promise<never>((_, reject) =>
      window.setTimeout(() => reject(new Error("The local engine did not respond in time.")), 6000)
    );

    try {
      const [data, agentsData] = await Promise.race([
        Promise.all([
          authFetch(`${getBackendUrl()}/api/cli/prerequisites${force ? "?force=1" : ""}`).then(async (res) => {
            if (!res.ok) throw new Error(`Engine returned ${res.status}`);
            return res.json();
          }),
          authFetch(`${getBackendUrl()}/api/cli/agents`).then(async (res) => {
            if (!res.ok) return { agents: [] };
            return res.json();
          }),
        ]),
        timeout,
      ]);

      setPrereqs(data);
      setAgents(agentsData.agents || []);
    } catch (e) {
      console.warn("Failed to check prerequisites:", e);
      setError(e instanceof Error ? e.message : "Could not reach the local engine.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="System doctor"
      description="Host toolchain and local agent bridge"
      icon={<Cpu size={15} />}
      size="md"
      footer={
        <>
          <button
            type="button"
            onClick={() => loadPrerequisites(true)}
            disabled={isLoading}
            className="btn-ghost"
          >
            <RefreshCw size={12} className={isLoading ? "animate-spin" : ""} />
            Re-scan environment
          </button>
          <button type="button" onClick={onClose} className="btn-secondary">
            Done
          </button>
        </>
      }
    >
      {error ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-error/30 bg-error-soft p-4">
          <div className="flex items-start gap-2.5">
            <AlertCircle size={16} className="mt-0.5 shrink-0 text-error" />
            <div>
              <p className="text-[12.5px] font-medium text-ink">Local engine unavailable</p>
              <p className="mt-1 text-[11px] leading-5 text-muted">
                {error} Start the local KINO engine ({getBackendHostLabel()}), then retry.
              </p>
            </div>
          </div>
          <button type="button" onClick={() => loadPrerequisites(true)} className="btn-secondary h-7 px-2.5">
            <RefreshCw size={12} />
            Retry
          </button>
        </div>
      ) : isLoading ? (
        <div className="space-y-2">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="ui-skeleton h-[58px]" />
          ))}
        </div>
      ) : (
        <div className="space-y-5">
          <section>
            <h3 className="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
              Render toolchain
            </h3>
            <div className="space-y-1.5">
              <ToolRow
                label="Node.js engine"
                value={prereqs?.node_version || "Not detected"}
                ok={Boolean(prereqs?.node_valid)}
                detail="Required: v22 or newer"
              />
              <ToolRow
                label="FFmpeg"
                value={prereqs?.ffmpeg_version || "bin/ffmpeg"}
                ok={Boolean(prereqs?.ffmpeg_version)}
              />
              <ToolRow
                label="FFprobe"
                value={prereqs?.ffprobe_version || "bin/ffprobe"}
                ok={Boolean(prereqs?.ffprobe_version)}
              />
              <ToolRow
                label="Headless renderer"
                value="HyperFrames · Chrome · deterministic DOM"
                ok={Boolean(prereqs?.node_valid)}
              />
            </div>
          </section>

          <section>
            <h3 className="mb-2 font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
              Agent profiles
            </h3>
            {agents.length === 0 ? (
              <div className="rounded-md border border-rule bg-paper-3 px-3 py-4 text-center text-[11px] text-muted">
                No agent profiles reported. Re-scan to probe local CLIs.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {agents.map((agent) => (
                  <div
                    key={agent.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-rule bg-paper-3 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[11.5px] font-medium text-ink">{agent.name}</p>
                      <p className="truncate font-mono text-[10px] text-faint">
                        {agent.command ? `$ ${agent.command}` : agent.description || "Shell"}
                      </p>
                    </div>
                    <span
                      className={`flex shrink-0 items-center gap-1 font-mono text-[10px] ${
                        agent.available ? "text-success" : "text-faint"
                      }`}
                    >
                      <Circle size={6} fill="currentColor" strokeWidth={0} />
                      {agent.available ? "Ready" : "Off"}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="flex items-center gap-2 rounded-md border border-rule bg-paper px-3 py-2">
            <Terminal size={12} className="text-faint" />
            <span className="font-mono text-[10px] text-muted">
              Local bridge · {getBackendHostLabel()} · FFmpeg skills
            </span>
          </div>
        </div>
      )}
    </Modal>
  );
};
