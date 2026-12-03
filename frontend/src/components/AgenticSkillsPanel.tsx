"use client";

import React from "react";
import {
  Cpu,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Scissors,
  Smartphone,
  Volume2,
  Captions,
  Rocket,
  Terminal,
  Square,
  Eye,
  RefreshCw,
} from "lucide-react";
import {
  QUICK_FFMPEG_SKILLS,
  QuickSkillPreset,
  SkillDoctorReport,
  SkillLogEvent,
} from "@/lib/ffmpeg-skills";

interface AgenticSkillsPanelProps {
  isBackendOnline: boolean;
  doctorReport: SkillDoctorReport | null;
  isCheckingDoctor: boolean;
  isRunningSkill: boolean;
  activeJobId: string | null;
  skillLogs: SkillLogEvent[];
  hasSourceAsset: boolean;
  lookSheetUrl?: string | null;
  isGeneratingLook?: boolean;
  onRunQuickSkill: (preset: QuickSkillPreset) => void;
  onGenerateLook?: () => void;
  onRetryDoctor: () => void;
  onCancelSkill: () => void;
  onClearLogs: () => void;
}

const PRESET_ICONS: Record<string, React.ReactNode> = {
  remove_silences: <Scissors size={12} className="text-accent shrink-0" />,
  reframe_9_16: <Smartphone size={12} className="text-accent shrink-0" />,
  normalize_audio: <Volume2 size={12} className="text-accent shrink-0" />,
  burn_captions: <Captions size={12} className="text-accent shrink-0" />,
  export_short: <Rocket size={12} className="text-warning shrink-0" />,
};

export const AgenticSkillsPanel: React.FC<AgenticSkillsPanelProps> = ({
  isBackendOnline,
  doctorReport,
  isCheckingDoctor,
  isRunningSkill,
  activeJobId,
  skillLogs,
  hasSourceAsset,
  lookSheetUrl,
  isGeneratingLook,
  onRunQuickSkill,
  onGenerateLook,
  onRetryDoctor,
  onCancelSkill,
  onClearLogs,
}) => {
  const usableCount = doctorReport?.tools
    ? Object.values(doctorReport.tools).filter((t) => t.usable === "yes").length
    : 0;
  const workerReady = isBackendOnline && Boolean(doctorReport?.ok);

  return (
    <div className="space-y-3">
      {/* Header & Unified Doctor Status */}
      <div className="bg-paper-3 border border-rule p-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <Cpu size={13} className="text-accent shrink-0" />
          <span className="text-xs text-ink font-medium">
            FFmpeg-Skill Engine
          </span>
        </div>

        {isCheckingDoctor ? (
          <span className="text-xs px-2 py-0.5 bg-paper-2 text-muted border border-rule flex items-center gap-1">
            <Loader2 size={10} className="animate-spin" />
            <span>Checking...</span>
          </span>
        ) : workerReady ? (
          <span
            className="text-xs px-2 py-0.5 bg-paper-2 text-accent border border-accent/40 tabular-nums"
            title={`Python ${doctorReport?.python} · FFmpeg ${doctorReport?.ffmpeg}`}
          >
            {usableCount} tools (v{doctorReport?.ffmpeg})
          </span>
        ) : (
          <div className="flex items-center gap-1.5">
            <span
              className="text-xs px-2 py-0.5 bg-paper-2 text-warning border border-warning/40"
              title="Run `backend/venv/bin/python -m uvicorn backend.main:app --port 8001` locally to enable FFmpeg-Skill execution."
            >
              Local Worker Offline
            </span>
            <button
              type="button"
              onClick={onRetryDoctor}
              className="text-xs px-1.5 py-0.5 bg-paper-2 hover:bg-paper text-ink border border-rule flex items-center gap-1 transition-colors"
              title="Retry local worker connection"
            >
              <RefreshCw size={10} />
              <span>Retry</span>
            </button>
          </div>
        )}
      </div>

      {/* Quick-Action Skill Triggers (2-column grid, full untruncated labels) */}
      <div className="grid grid-cols-2 gap-2">
        {QUICK_FFMPEG_SKILLS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={!workerReady || isRunningSkill || !hasSourceAsset}
            onClick={() => onRunQuickSkill(preset)}
            title={
              !workerReady
                ? "Start local backend worker to run FFmpeg skills"
                : !hasSourceAsset
                ? "Add a video or audio clip to the timeline first"
                : preset.description
            }
            className={`text-left text-xs px-2.5 py-2 border transition-colors flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed ${
              preset.id === "export_short"
                ? "col-span-2 bg-paper-3 hover:bg-paper border-accent/40 text-ink font-medium justify-center"
                : "bg-paper-3 hover:bg-paper border-rule hover:border-rule-2 text-ink"
            }`}
          >
            {PRESET_ICONS[preset.id]}
            <span className="leading-tight">{preset.label}</span>
          </button>
        ))}

        {onGenerateLook && (
          <button
            type="button"
            disabled={!workerReady || isRunningSkill || isGeneratingLook || !hasSourceAsset}
            onClick={onGenerateLook}
            title="Generate 3x2 contact sheet via look.py to visually inspect frames"
            className="col-span-2 text-xs px-2.5 py-2 border bg-paper-3 hover:bg-paper border-rule hover:border-rule-2 text-ink flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {isGeneratingLook ? (
              <Loader2 size={12} className="animate-spin text-accent" />
            ) : (
              <Eye size={12} className="text-accent" />
            )}
            <span>{isGeneratingLook ? "Generating Contact Sheet..." : "Visual Verify (3x2 Sheet)"}</span>
          </button>
        )}
      </div>

      {/* Contact Sheet Visual Verification Preview */}
      {lookSheetUrl && (
        <div className="bg-paper-3 border border-rule p-2.5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="flex items-center gap-1">
              <Eye size={11} className="text-accent" />
              <span>Visual Contact Sheet (look.py)</span>
            </span>
            <a
              href={lookSheetUrl}
              target="_blank"
              rel="noreferrer"
              className="text-accent hover:underline"
            >
              Open Full
            </a>
          </div>
          <img
            src={lookSheetUrl}
            alt="FFmpeg-Skill Visual Verification Contact Sheet"
            className="w-full border border-rule object-cover"
          />
        </div>
      )}

      {/* Live Probe -> Edit -> Check -> Verify Execution Log */}
      {(skillLogs.length > 0 || isRunningSkill) && (
        <div className="bg-paper-3 border border-rule p-2.5 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted flex items-center gap-1">
              <Terminal size={11} className="text-accent" />
              <span>Probe / Edit / Verify Log</span>
            </span>
            <div className="flex items-center gap-2">
              {isRunningSkill && activeJobId && (
                <button
                  type="button"
                  onClick={onCancelSkill}
                  className="text-xs px-1.5 py-0.5 bg-paper-2 hover:bg-paper text-error border border-error/40 flex items-center gap-1 transition-colors"
                  title="Cancel running FFmpeg-Skill job"
                >
                  <Square size={8} fill="currentColor" />
                  <span>Cancel</span>
                </button>
              )}
              {!isRunningSkill && (
                <button
                  type="button"
                  onClick={onClearLogs}
                  className="text-xs text-muted hover:text-ink transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
            {skillLogs.map((evt, i) => {
              const isError =
                evt.event === "step_error" ||
                evt.event === "pipeline_error" ||
                evt.event === "pipeline_cancelled";
              const isDone = evt.event === "step_complete" || evt.event === "pipeline_complete";
              const isStart = evt.event === "step_start";
              return (
                <div
                  key={i}
                  className={`text-xs px-2 py-1.5 border flex items-start gap-1.5 ${
                    isError
                      ? "bg-paper border-error/40 text-error"
                      : isDone
                      ? "bg-paper-2 border-accent/30 text-ink"
                      : "bg-paper border-rule text-muted"
                  }`}
                >
                  {isStart && <Loader2 size={11} className="animate-spin text-accent shrink-0 mt-0.5" />}
                  {isDone && <CheckCircle2 size={11} className="text-accent shrink-0 mt-0.5" />}
                  {isError && <AlertCircle size={11} className="text-error shrink-0 mt-0.5" />}
                  <div className="min-w-0 flex-1">
                    {evt.phase && (
                      <span className="text-xs px-1 py-0.2 bg-paper-3 border border-rule text-ink mr-1.5">
                        {evt.phase}
                      </span>
                    )}
                    {evt.tool && <span className="text-accent mr-1">{evt.tool}</span>}
                    <span className="break-words">{evt.message || evt.error}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
