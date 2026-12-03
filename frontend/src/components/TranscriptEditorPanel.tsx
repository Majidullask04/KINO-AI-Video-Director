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
      setEngineInfo(`${res.engine || "whisper"} (${res.language || "auto"})${res.cached ? " cached" : ""}`);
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
        <div className="text-xs text-muted flex items-center gap-1.5 font-medium">
          <FileText size={12} className="text-accent" />
          <span>Transcript-First Editor</span>
        </div>
        {engineInfo && (
          <span className="text-xs text-muted truncate max-w-[140px]" title={engineInfo}>
            {engineInfo}
          </span>
        )}
      </div>

      {!sourceAsset ? (
        <div className="text-center py-6 text-muted text-xs leading-relaxed">
          Select or upload a video or audio clip with speech to transcribe and edit by text.
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!isBackendOnline || isTranscribing || isApplyingCuts}
              onClick={() => handleTranscribe(false)}
              className="flex-1 py-2 px-3 bg-paper-3 hover:bg-paper border border-rule text-xs font-semibold text-ink flex items-center justify-center gap-1.5 disabled:opacity-40 transition-colors"
            >
              {isTranscribing ? (
                <>
                  <Loader2 size={13} className="animate-spin text-accent" />
                  <span>Transcribing...</span>
                </>
              ) : (
                <>
                  <FileText size={13} className="text-accent" />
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
                className="p-2 bg-paper-3 hover:bg-paper border border-rule text-muted hover:text-ink disabled:opacity-40 transition-colors"
              >
                <RefreshCw size={13} />
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="text-xs text-warning bg-paper-3 border border-warning/40 p-2">
              {errorMsg}
            </div>
          )}

          {segments.length > 0 && (
            <>
              <div className="text-xs text-muted flex items-center justify-between">
                <span>Click text to seek, trash to cut</span>
                {deletedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setDeletedIds(new Set())}
                    className="text-muted hover:text-ink flex items-center gap-1 transition-colors"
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
                      className={`p-2 border transition-colors flex items-start gap-2 ${
                        isCut
                          ? "bg-paper border-error/30 opacity-55"
                          : isActive
                          ? "bg-paper-3 border-accent"
                          : "bg-paper-3 border-rule hover:border-rule-2"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSeekTo(seg.start)}
                        className="text-left flex-1 min-w-0 space-y-0.5"
                        title="Seek playhead to this segment"
                      >
                        <div className="flex items-center gap-1.5 text-xs tabular-nums text-accent">
                          <Play size={9} />
                          <span>
                            {formatTime(seg.start)} to {formatTime(seg.end)}
                          </span>
                        </div>
                        <p
                          className={`text-xs leading-relaxed ${
                            isCut ? "line-through text-muted" : "text-ink"
                          }`}
                        >
                          {seg.text}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSegment(seg.id)}
                        className={`p-1.5 border transition-colors shrink-0 ${
                          isCut
                            ? "bg-paper border-error/40 text-error"
                            : "bg-paper-2 hover:bg-paper border-rule text-muted hover:text-error"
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
                className="w-full py-2.5 px-3 bg-accent hover:bg-accent-hover text-accent-ink font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40"
              >
                {isApplyingCuts ? (
                  <>
                    <Loader2 size={13} className="animate-spin" />
                    <span>Cutting &amp; Verifying...</span>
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
