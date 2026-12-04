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
  AlertCircle,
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
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink">
          <FileText size={12} className="shrink-0 text-faint" />
          <span className="truncate">Transcript editor</span>
        </span>
        {engineInfo && (
          <span className="shrink-0 font-mono text-[10px] text-faint" title={engineInfo}>
            {engineInfo}
          </span>
        )}
      </div>

      {!sourceAsset ? (
        <div className="rounded-md border border-rule bg-paper-3 px-3 py-4 text-center">
          <p className="text-[10.5px] leading-5 text-muted">
            Select a clip with speech to transcribe it and edit the cut by text.
          </p>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!isBackendOnline || isTranscribing || isApplyingCuts}
              onClick={() => handleTranscribe(false)}
              className="btn-secondary h-8 flex-1 justify-center"
            >
              {isTranscribing ? (
                <>
                  <Loader2 size={12} className="animate-spin" />
                  Transcribing…
                </>
              ) : (
                <>
                  <FileText size={12} />
                  {segments.length > 0 ? "Reload" : "Transcribe"}
                </>
              )}
            </button>
            {segments.length > 0 && (
              <button
                type="button"
                disabled={!isBackendOnline || isTranscribing}
                onClick={() => handleTranscribe(true)}
                title="Force re-transcribe"
                aria-label="Force re-transcribe"
                className="ui-icon-btn h-8 w-8 border border-rule bg-paper-3"
              >
                <RefreshCw size={12} className={isTranscribing ? "animate-spin" : ""} />
              </button>
            )}
          </div>

          {errorMsg && (
            <div
              role="status"
              className="flex items-start gap-1.5 rounded-md border border-error/30 bg-error-soft px-2.5 py-2 text-[10.5px] leading-5 text-error"
            >
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              <span className="min-w-0 break-words">{errorMsg}</span>
            </div>
          )}

          {segments.length > 0 && (
            <>
              <div className="flex items-center justify-between gap-2 text-[10px] text-faint">
                <span className="truncate">Click a line to seek · trash to cut</span>
                {deletedIds.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setDeletedIds(new Set())}
                    className="flex shrink-0 items-center gap-1 text-muted transition-colors hover:text-ink"
                  >
                    <RotateCcw size={10} />
                    Reset ({deletedIds.size})
                  </button>
                )}
              </div>

              <div className="max-h-[42vh] space-y-1 overflow-y-auto">
                {segments.map((seg) => {
                  const isCut = deletedIds.has(seg.id);
                  const isActive = currentTime >= seg.start && currentTime <= seg.end;
                  return (
                    <div
                      key={seg.id}
                      className={`flex items-start gap-1.5 rounded-md border px-2 py-1.5 transition-colors ${
                        isCut
                          ? "border-error/25 bg-error-soft/40"
                          : isActive
                            ? "border-accent-line bg-accent-soft"
                            : "border-rule bg-paper-3 hover:border-rule-2"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onSeekTo(seg.start)}
                        className="min-w-0 flex-1 space-y-0.5 text-left"
                        title="Seek the playhead to this line"
                      >
                        <span className="num flex items-center gap-1 text-[10px] text-accent">
                          <Play size={8} className="shrink-0" />
                          {formatTime(seg.start)}–{formatTime(seg.end)}
                        </span>
                        <span
                          className={`block text-[11px] leading-5 break-words ${
                            isCut ? "text-faint line-through" : "text-ink-2"
                          }`}
                        >
                          {seg.text}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleSegment(seg.id)}
                        aria-pressed={isCut}
                        className={`ui-icon-btn h-6 w-6 shrink-0 border ${
                          isCut
                            ? "border-error/30 bg-error-soft text-error"
                            : "border-rule bg-paper-2 hover:text-error"
                        }`}
                        title={isCut ? "Restore line" : "Mark line for removal"}
                        aria-label={isCut ? "Restore line" : "Mark line for removal"}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={deletedIds.size === 0 || isApplyingCuts}
                onClick={handleApplyTextCuts}
                className="btn-primary h-8 w-full justify-center"
              >
                {isApplyingCuts ? (
                  <>
                    <Loader2 size={12} className="animate-spin" />
                    Cutting &amp; verifying…
                  </>
                ) : (
                  <>
                    <Scissors size={12} />
                    Apply cuts ({deletedIds.size})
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
