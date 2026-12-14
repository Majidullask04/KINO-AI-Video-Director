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
  Sliders,
  Play,
} from "lucide-react";
import { HairlineFigure } from "./HairlineFigure";
import { getBackendHostLabel } from "@/utils/media";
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
  remove_silences: <Scissors size={12} strokeWidth={1.6} />,
  reframe_9_16: <Smartphone size={12} strokeWidth={1.6} />,
  normalize_audio: <Volume2 size={12} strokeWidth={1.6} />,
  burn_captions: <Captions size={12} strokeWidth={1.6} />,
  cinematic_grade: <Sliders size={12} strokeWidth={1.6} />,
  export_short: <Rocket size={12} strokeWidth={1.6} />,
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
  const skillsDisabled = !workerReady || isRunningSkill || !hasSourceAsset;

  return (
    <div className="space-y-2.5">
      {/* Engine status */}
      <div className="flex items-center justify-between gap-2 rounded-md border border-rule bg-paper-3 px-2.5 py-2">
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink">
          <Cpu size={12} className="shrink-0 text-faint" />
          <span className="truncate">FFmpeg skills</span>
        </span>

        {isCheckingDoctor ? (
          <span className="ui-chip h-5 shrink-0 gap-1">
            <Loader2 size={9} className="animate-spin" />
            Checking
          </span>
        ) : workerReady ? (
          <span className="ui-chip ui-chip-success h-5 shrink-0 tabular-nums">
            {usableCount} tools
          </span>
        ) : (
          <span className="ui-chip h-5 shrink-0 text-warning">Worker offline</span>
        )}
      </div>

      {/* Offline recovery */}
      {!isCheckingDoctor && !workerReady && (
        <div className="rounded-md border border-rule bg-paper px-3 py-3">
          <HairlineFigure kind="terminal" label="Local FFmpeg worker offline" showCaption={false} />
          <p className="mt-2 text-center text-[10.5px] leading-5 text-muted">
            Start the local worker at <span className="num text-ink">{getBackendHostLabel()}</span> to
            unlock the FFmpeg toolset.
          </p>
          <button onClick={onRetryDoctor} className="btn-secondary mt-2 h-7 w-full justify-center text-[10px]">
            <RefreshCw size={11} />
            Retry connection
          </button>
        </div>
      )}

      {/* Presets */}
      <div className="space-y-1.5">
        {QUICK_FFMPEG_SKILLS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={skillsDisabled}
            onClick={() => onRunQuickSkill(preset)}
            title={
              !workerReady
                ? "Start the local worker to run FFmpeg skills"
                : !hasSourceAsset
                  ? "Add a video or audio clip to the timeline first"
                  : preset.description
            }
            className="flex w-full items-center gap-2 rounded-md border border-rule bg-paper-3 px-2.5 py-1.5 text-left text-[11px] text-ink-2 transition-colors hover:border-rule-2 hover:bg-paper-4 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            <span className="shrink-0 text-faint">{PRESET_ICONS[preset.id]}</span>
            <span className="min-w-0 flex-1 leading-4 break-words">{preset.label}</span>
            <Play size={9} className="shrink-0 text-faint" />
          </button>
        ))}

        {onGenerateLook && (
          <button
            type="button"
            disabled={skillsDisabled || isGeneratingLook}
            onClick={onGenerateLook}
            title="Generate a 3×2 contact sheet of frames for visual verification"
            className="flex w-full items-center justify-center gap-1.5 rounded-md border border-rule bg-paper-3 px-2.5 py-1.5 text-[11px] text-ink-2 transition-colors hover:border-rule-2 hover:bg-paper-4 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
          >
            {isGeneratingLook ? (
              <Loader2 size={11} className="animate-spin text-accent" />
            ) : (
              <Eye size={11} className="text-faint" />
            )}
            {isGeneratingLook ? "Building contact sheet…" : "Visual verify (3×2)"}
          </button>
        )}
      </div>

      {/* Contact sheet preview */}
      {lookSheetUrl && (
        <div className="space-y-1.5 rounded-md border border-rule bg-paper-3 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
              <Eye size={10} className="shrink-0" />
              Contact sheet
            </span>
            <a
              href={lookSheetUrl}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 text-[10px] text-accent underline-offset-2 hover:underline"
            >
              Open
            </a>
          </div>
          <img
            src={lookSheetUrl}
            alt="Contact sheet of frames for visual verification"
            className="w-full rounded border border-rule object-cover"
          />
        </div>
      )}

      {/* Execution log */}
      {(skillLogs.length > 0 || isRunningSkill) && (
        <div className="space-y-1.5 rounded-md border border-rule bg-paper-3 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
              <Terminal size={10} className="shrink-0" />
              Run log
            </span>
            {isRunningSkill && activeJobId ? (
              <button
                type="button"
                onClick={onCancelSkill}
                className="btn-danger h-5 shrink-0 px-1.5 text-[10px]"
                title="Cancel the running job"
              >
                <Square size={7} fill="currentColor" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={onClearLogs}
                className="shrink-0 text-[10px] text-faint transition-colors hover:text-ink"
              >
                Clear
              </button>
            )}
          </div>

          <div className="max-h-40 space-y-1 overflow-y-auto">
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
                  className={`flex items-start gap-1.5 rounded border px-1.5 py-1 text-[10px] leading-4 ${
                    isError
                      ? "border-error/30 bg-error-soft text-error"
                      : isDone
                        ? "border-rule bg-paper-2 text-ink-2"
                        : "border-rule bg-paper text-muted"
                  }`}
                >
                  {isStart && <Loader2 size={9} className="mt-0.5 shrink-0 animate-spin text-accent" />}
                  {isDone && <CheckCircle2 size={9} className="mt-0.5 shrink-0 text-success" />}
                  {isError && <AlertCircle size={9} className="mt-0.5 shrink-0" />}
                  <div className="min-w-0 flex-1 break-words">
                    {evt.phase && (
                      <span className="mr-1 rounded border border-rule bg-paper-3 px-1 font-mono text-[10px] text-faint">
                        {evt.phase}
                      </span>
                    )}
                    {evt.tool && <span className="mr-1 font-mono text-[10px] text-accent">{evt.tool}</span>}
                    {evt.message || evt.error}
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
