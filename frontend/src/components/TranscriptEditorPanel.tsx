"use client";

import React, { useState } from "react";
import {
  FileText,
  Scissors,
  Loader2,
  Play,
  Trash2,
  RotateCcw,
  RefreshCw,
} from "lucide-react";
import {
  TranscriptSegment,
  transcribeAsset,
  applyTranscriptCutsStream,
  SkillLogEvent,
} from "@/lib/ffmpeg-skills";

interface TranscriptEditorPanelProps {
  projectId: string;
  sourceAsset: string | null;
  currentTime: number;
  isBackendOnline: boolean;
  onSeekTo: (timeSec: number) => void;
  onSkillEvent: (evt: SkillLogEvent) => void;
  onApplyComplete: (outputAsset: any) => Promise<void>;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, "0");
  return `${m}:${s}`;
}

export const TranscriptEditorPanel: React.FC<TranscriptEditorPanelProps> = ({
  projectId,
  sourceAsset,
  currentTime,
  isBackendOnline,
  onSeekTo,
  onSkillEvent,
  onApplyComplete,
}) => {
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [deletedIds, setDeletedIds] = useState<Set<string>>(new Set());
  const [engineInfo, setEngineInfo] = useState<string>("");
  const [isTranscribing, setIsTranscribing] = useState<boolean>(false);
  const [isApplyingCuts, setIsApplyingCuts] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleTranscribe = async (force = false) => {
    if (!sourceAsset || !isBackendOnline) return;
    setIsTranscribing(true);
    setErrorMsg(null);
    try {
      const res = await transcribeAsset(projectId, sourceAsset, undefined, force);
      setSegments(res.segments || []);
      setDeletedIds(new Set());
      setEngineInfo(`${res.engine || "whisper"} · ${res.language || "auto"}${res.cached ? " (cached)" : ""}`);
      if (!res.segments || res.segments.length === 0) {
        setErrorMsg("No spoken words detected in this clip.");
      }
    } catch (e: any) {
      setErrorMsg(e?.message || "Transcription failed");
    } finally {
      setIsTranscribing(false);
    }
  };

  const toggleSegment = (id: string) => {
    setDeletedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleApplyTextCuts = async () => {
    if (!sourceAsset || deletedIds.size === 0 || isApplyingCuts) return;
    setIsApplyingCuts(true);
    setErrorMsg(null);
    try {
      const finalEvt = await applyTranscriptCutsStream(
        projectId,
        sourceAsset,
        Array.from(deletedIds),
        onSkillEvent
      );
      if (finalEvt?.event === "pipeline_complete" && finalEvt.output_asset) {
        await onApplyComplete(finalEvt.output_asset);
        setDeletedIds(new Set());
      } else if (finalEvt?.error) {
        setErrorMsg(finalEvt.error);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || "Failed to apply transcript cuts");
    } finally {
      setIsApplyingCuts(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
          <FileText size={12} className="text-[#34D399]" />
          <span>Transcript-First Editor</span>
        </div>
        {engineInfo && (
          <span className="text-[10px] font-mono text-zinc-500 truncate max-w-[130px]" title={engineInfo}>
            {engineInfo}
          </span>
        )}
      </div>

      {!sourceAsset ? (
        <div className="text-center py-6 text-[#9E9E98] text-xs leading-relaxed">
          Select or upload a video/audio clip with speech to transcribe and edit by text.
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!isBackendOnline || isTranscribing || isApplyingCuts}
              onClick={() => handleTranscribe(false)}
              className="flex-1 py-2 px-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/10 text-xs font-semibold text-white flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              {isTranscribing ? (
                <>
                  <Loader2 size={13} className="animate-spin text-[#34D399]" />
                  <span>Transcribing...</span>
                </>
              ) : (
                <>
                  <FileText size={13} className="text-[#34D399]" />
                  <span>{segments.length > 0 ? "Reload Transcript" : "Transcribe Clip"}</span>
                </>
              )}
            </button>
            {segments.length > 0 && (
              <button
                type="button"
                disabled={!isBackendOnline || isTranscribing}
                onClick={() => handleTranscribe(true)}
                title="Force re-transcribe"
                className="p-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-300 disabled:opacity-40"
              >
                <RefreshCw size={13} />
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="text-[11px] font-mono text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-lg p-2">
              {errorMsg}
            </div>
          )}

          {segments.length > 0 && (
            <>
              <div className="text-[10px] text-zinc-400 flex items-center justify-between">
                <span>Click text to seek · Click trash to cut</span>
                {deletedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setDeletedIds(new Set())}
                    className="text-zinc-400 hover:text-white flex items-center gap-1 font-mono"
                  >
                    <RotateCcw size={10} />
                    <span>Reset ({deletedIds.size})</span>
                  </button>
                )}
              </div>

              <div className="space-y-1.5 max-h-[340px] overflow-y-auto pr-0.5">
                {segments.map((seg) => {
                  const isCut = deletedIds.has(seg.id);
                  const isActive = currentTime >= seg.start && currentTime <= seg.end;
                  return (
                    <div
                      key={seg.id}
                      className={`p-2 rounded-xl border transition-all flex items-start gap-2 ${
                        isCut
                          ? "bg-red-950/20 border-red-500/20 opacity-55"
                          : isActive
                          ? "bg-[#34D399]/10 border-[#34D399]/40"
                          : "bg-[#222220] border-white/5 hover:border-white/15"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSeekTo(seg.start)}
                        className="text-left flex-1 min-w-0 space-y-0.5"
                        title="Seek playhead to this segment"
                      >
                        <div className="flex items-center gap-1.5 text-[10px] font-mono text-[#34D399]">
                          <Play size={9} />
                          <span>
                            {formatTime(seg.start)} – {formatTime(seg.end)}
                          </span>
                        </div>
                        <p
                          className={`text-xs leading-relaxed ${
                            isCut ? "line-through text-zinc-500" : "text-zinc-100"
                          }`}
                        >
                          {seg.text}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSegment(seg.id)}
                        className={`p-1.5 rounded-lg border transition-colors shrink-0 ${
                          isCut
                            ? "bg-red-500/20 border-red-500/40 text-red-300"
                            : "bg-white/5 hover:bg-red-500/20 border-white/5 text-zinc-400 hover:text-red-300"
                        }`}
                        title={isCut ? "Restore segment" : "Mark segment for removal"}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={deletedIds.size === 0 || isApplyingCuts}
                onClick={handleApplyTextCuts}
                className="w-full py-2.5 px-3 rounded-xl bg-[#34D399] hover:bg-[#2DD4BF] text-[#0F0F0E] font-semibold text-xs flex items-center justify-center gap-1.5 transition-all disabled:opacity-40"
              >
                {isApplyingCuts ? (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    <span>Cutting & Verifying...</span>
                  </>
                ) : (
                  <>
                    <Scissors size={13} />
                    <span>Apply Text Cuts ({deletedIds.size} removed)</span>
                  </>
                )}
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
};
