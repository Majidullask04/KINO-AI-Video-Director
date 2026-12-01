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
  isRunningSkill: boolean;
  activeJobId: string | null;
  skillLogs: SkillLogEvent[];
  hasSourceAsset: boolean;
  lookSheetUrl?: string | null;
  isGeneratingLook?: boolean;
  onRunQuickSkill: (preset: QuickSkillPreset) => void;
  onGenerateLook?: () => void;
  onCancelSkill: () => void;
  onClearLogs: () => void;
}

const PRESET_ICONS: Record<string, React.ReactNode> = {
  remove_silences: <Scissors size={11} className="text-[#34D399]" />,
  reframe_9_16: <Smartphone size={11} className="text-[#34D399]" />,
  normalize_audio: <Volume2 size={11} className="text-[#34D399]" />,
  burn_captions: <Captions size={11} className="text-[#34D399]" />,
  export_short: <Rocket size={11} className="text-amber-400" />,
};

export const AgenticSkillsPanel: React.FC<AgenticSkillsPanelProps> = ({
  isBackendOnline,
  doctorReport,
  isRunningSkill,
  activeJobId,
  skillLogs,
  hasSourceAsset,
  lookSheetUrl,
  isGeneratingLook,
  onRunQuickSkill,
  onGenerateLook,
  onCancelSkill,
  onClearLogs,
}) => {
  const usableCount = doctorReport?.tools
    ? Object.values(doctorReport.tools).filter((t) => t.usable === "yes").length
    : 0;

  return (
    <div className="bg-[#222220]/70 border border-white/10 rounded-xl p-2.5 space-y-2">
      {/* Header & Doctor Status */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Cpu size={12} className="text-[#34D399]" />
          <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-300 font-semibold">
            FFmpeg-Skill Engine
          </span>
        </div>
        {isBackendOnline && doctorReport?.ok ? (
          <span
            className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-950/70 text-[#34D399] border border-emerald-500/30"
            title={`Python ${doctorReport.python} · FFmpeg ${doctorReport.ffmpeg}`}
          >
            {usableCount} tools ready
          </span>
        ) : (
          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/5 text-zinc-400 border border-white/10">
            {isBackendOnline ? "Checking..." : "Offline"}
          </span>
        )}
      </div>

      {/* Quick-Action Skill Triggers */}
      <div className="grid grid-cols-2 gap-1.5">
        {QUICK_FFMPEG_SKILLS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={!isBackendOnline || isRunningSkill || !hasSourceAsset}
            onClick={() => onRunQuickSkill(preset)}
            title={
              !isBackendOnline
                ? "Start local backend to run FFmpeg skills"
                : !hasSourceAsset
                ? "Upload or add a video/audio clip to the timeline first"
                : preset.description
            }
            className={`text-left text-[11px] px-2 py-1.5 rounded-lg border transition-all flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed ${
              preset.id === "export_short"
                ? "col-span-2 bg-[#34D399]/10 hover:bg-[#34D399]/20 border-[#34D399]/30 text-[#34D399] font-medium justify-center"
                : "bg-white/5 hover:bg-white/10 border-white/5 text-zinc-200"
            }`}
          >
            {PRESET_ICONS[preset.id]}
            <span className="truncate">{preset.label}</span>
          </button>
        ))}
        {onGenerateLook && (
          <button
            type="button"
            disabled={!isBackendOnline || isRunningSkill || isGeneratingLook || !hasSourceAsset}
            onClick={onGenerateLook}
            title="Generate 3x2 contact sheet via look.py to visually inspect frames"
            className="col-span-2 text-[11px] px-2 py-1.5 rounded-lg border bg-white/5 hover:bg-white/10 border-white/10 text-zinc-200 flex items-center justify-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {isGeneratingLook ? (
              <Loader2 size={11} className="animate-spin text-[#34D399]" />
            ) : (
              <Eye size={11} className="text-[#34D399]" />
            )}
            <span>{isGeneratingLook ? "Generating Contact Sheet..." : "Visual Verify (3×2 Sheet)"}</span>
          </button>
        )}
      </div>

      {/* Milestone 3: Contact Sheet Visual Verification Preview */}
      {lookSheetUrl && (
        <div className="pt-1.5 border-t border-white/10 space-y-1">
          <div className="flex items-center justify-between text-[10px] font-mono text-zinc-400">
            <span className="flex items-center gap-1">
              <Eye size={10} className="text-[#34D399]" />
              <span>Visual Contact Sheet (look.py)</span>
            </span>
            <a
              href={lookSheetUrl}
              target="_blank"
              rel="noreferrer"
              className="text-[#34D399] hover:underline"
            >
              Open Full
            </a>
          </div>
          <img
            src={lookSheetUrl}
            alt="FFmpeg-Skill Visual Verification Contact Sheet"
            className="w-full rounded-lg border border-white/10 object-cover"
          />
        </div>
      )}

      {/* Live Probe -> Edit -> Check -> Verify Execution Log */}
      {(skillLogs.length > 0 || isRunningSkill) && (
        <div className="pt-1.5 border-t border-white/10 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono text-zinc-400 flex items-center gap-1">
              <Terminal size={10} className="text-[#34D399]" />
              <span>Probe → Edit → Verify Log</span>
            </span>
            <div className="flex items-center gap-2">
              {isRunningSkill && activeJobId && (
                <button
                  type="button"
                  onClick={onCancelSkill}
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-red-950/60 hover:bg-red-900/70 text-red-300 border border-red-500/30 flex items-center gap-1"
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
                  className="text-[10px] text-zinc-500 hover:text-zinc-300 font-mono"
                >
                  Clear
                </button>
              )}
            </div>
          </div>
          <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
            {skillLogs.map((evt, i) => {
              const isError = evt.event === "step_error" || evt.event === "pipeline_error";
              const isDone = evt.event === "step_complete" || evt.event === "pipeline_complete";
              const isStart = evt.event === "step_start";
              return (
                <div
                  key={i}
                  className={`text-[10px] font-mono px-2 py-1 rounded-md border flex items-start gap-1.5 ${
                    isError
                      ? "bg-red-950/40 border-red-500/30 text-red-300"
                      : isDone
                      ? "bg-emerald-950/30 border-emerald-500/20 text-zinc-200"
                      : "bg-white/[0.03] border-white/5 text-zinc-400"
                  }`}
                >
                  {isStart && <Loader2 size={11} className="animate-spin text-[#34D399] shrink-0 mt-0.5" />}
                  {isDone && <CheckCircle2 size={11} className="text-[#34D399] shrink-0 mt-0.5" />}
                  {isError && <AlertCircle size={11} className="text-red-400 shrink-0 mt-0.5" />}
                  <div className="min-w-0 flex-1">
                    {evt.phase && (
                      <span className="uppercase text-[9px] px-1 py-0.2 rounded bg-white/10 text-zinc-300 mr-1.5">
                        {evt.phase}
                      </span>
                    )}
                    {evt.tool && <span className="text-[#34D399] mr-1">{evt.tool}</span>}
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
