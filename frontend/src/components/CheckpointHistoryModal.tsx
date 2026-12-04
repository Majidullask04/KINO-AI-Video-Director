"use client";

import React, { useState, useEffect } from "react";
import {
  GitCommit,
  RotateCcw,
  CheckCircle2,
  Clock,
  Plus,
  Trash2,
  AlertCircle,
  RefreshCw,
} from "lucide-react";
import { Project, TimelineProjectState, ProjectCheckpoint } from "@/types";
import {
  listCheckpoints,
  createCheckpoint,
  deleteCheckpoint,
  saveTimeline,
} from "@/lib/storage-adapter";
import { Modal } from "./ui/Modal";

interface CheckpointHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeProject: Project | null;
  currentTimeline?: TimelineProjectState | null;
  onRestoreTimeline?: (timeline: TimelineProjectState) => void;
  onRestored?: () => void;
}

export const CheckpointHistoryModal: React.FC<CheckpointHistoryModalProps> = ({
  isOpen,
  onClose,
  activeProject,
  currentTimeline,
  onRestoreTimeline,
  onRestored,
}) => {
  const [checkpoints, setCheckpoints] = useState<ProjectCheckpoint[]>([]);
  const [selectedCheckpoint, setSelectedCheckpoint] = useState<ProjectCheckpoint | null>(null);
  const [pendingRestore, setPendingRestore] = useState<ProjectCheckpoint | null>(null);
  const [newSnapshotName, setNewSnapshotName] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && activeProject) {
      loadAllCheckpoints();
    }
  }, [isOpen, activeProject?.id]);

  const loadAllCheckpoints = async () => {
    if (!activeProject) return;
    setIsLoading(true);
    setErrorNotice(null);
    try {
      const cps = await listCheckpoints(activeProject.id);
      setCheckpoints(cps);
      if (cps.length > 0) {
        setSelectedCheckpoint(cps[0]);
      } else {
        setSelectedCheckpoint(null);
      }
    } catch (e) {
      setErrorNotice("Could not load checkpoints. The local engine may be offline.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateSnapshot = async () => {
    if (!activeProject || !currentTimeline) return;
    setIsSaving(true);
    setErrorNotice(null);
    try {
      const name = newSnapshotName.trim() || `Snapshot at ${new Date().toLocaleTimeString()}`;
      const cp = await createCheckpoint(activeProject.id, name, currentTimeline);
      setNewSnapshotName("");
      setActionNotice(`Created “${cp.name}”`);
      await loadAllCheckpoints();
    } catch (e) {
      setErrorNotice(
        e instanceof Error ? e.message : "Could not save the checkpoint. Check the project folder."
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestoreCheckpoint = async (cp: ProjectCheckpoint) => {
    if (!activeProject) return;
    setIsSaving(true);
    setErrorNotice(null);
    try {
      if (cp.timeline) {
        await saveTimeline(activeProject.id, cp.timeline);
        if (onRestoreTimeline) {
          onRestoreTimeline(cp.timeline);
        }
      }
      setActionNotice(`Restored “${cp.name}”`);
      setPendingRestore(null);
      if (onRestored) onRestored();
      window.setTimeout(() => {
        onClose();
      }, 800);
    } catch (e) {
      setErrorNotice(
        e instanceof Error ? e.message : "Could not restore this checkpoint."
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setErrorNotice(null);
    try {
      await deleteCheckpoint(id);
      await loadAllCheckpoints();
    } catch {
      setErrorNotice("Could not delete this checkpoint.");
    }
  };

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Checkpoints"
      description={activeProject ? `Workspace history for ${activeProject.title}` : "Select a production"}
      icon={<GitCommit size={15} />}
      size="lg"
      footer={
        <>
          <span className="font-mono text-[10px] text-faint tabular-nums">
            {checkpoints.length} snapshot{checkpoints.length === 1 ? "" : "s"}
          </span>
          <button type="button" onClick={onClose} className="btn-secondary">
            Close
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {/* Create snapshot */}
        <div className="flex flex-col gap-2 rounded-lg border border-rule bg-paper-3 p-2.5 sm:flex-row sm:items-center">
          <input
            type="text"
            value={newSnapshotName}
            onChange={(e) => setNewSnapshotName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateSnapshot();
            }}
            placeholder="Name this snapshot, e.g. “Before splitting intro”"
            aria-label="Snapshot name"
            className="ui-input h-8 min-w-0 flex-1"
          />
          <button
            onClick={handleCreateSnapshot}
            disabled={isSaving || !currentTimeline}
            className="btn-primary shrink-0"
            title={currentTimeline ? "Save current workspace state" : "Open a timeline first"}
          >
            {isSaving ? <RefreshCw size={13} className="animate-spin" /> : <Plus size={13} />}
            {isSaving ? "Saving…" : "Save checkpoint"}
          </button>
        </div>

        {(actionNotice || errorNotice) && (
          <div
            role="status"
            className={`flex items-start gap-2 rounded-md border px-3 py-2 text-[11px] ${
              errorNotice
                ? "border-error/30 bg-error-soft text-error"
                : "border-accent-line bg-accent-soft text-accent"
            }`}
          >
            {errorNotice ? (
              <AlertCircle size={13} className="mt-0.5 shrink-0" />
            ) : (
              <CheckCircle2 size={13} className="mt-0.5 shrink-0" />
            )}
            <span className="min-w-0 flex-1 leading-5">{errorNotice || actionNotice}</span>
            {errorNotice && (
              <button
                type="button"
                onClick={loadAllCheckpoints}
                className="btn-secondary h-6 shrink-0 px-2 text-[10px]"
              >
                Retry
              </button>
            )}
          </div>
        )}

        <div className="grid min-h-[340px] grid-cols-1 gap-3 md:grid-cols-[250px_minmax(0,1fr)]">
          {/* List */}
          <div className="min-h-0 space-y-1 overflow-y-auto rounded-lg border border-rule bg-paper p-1.5 md:max-h-[420px]">
            {isLoading ? (
              <div className="space-y-1.5 p-1">
                {[0, 1, 2, 3].map((row) => (
                  <div key={row} className="ui-skeleton h-12" />
                ))}
              </div>
            ) : checkpoints.length === 0 ? (
              <div className="flex h-full min-h-[160px] flex-col items-center justify-center gap-2 px-4 text-center">
                <Clock size={18} className="text-faint" />
                <p className="text-[11px] leading-5 text-muted">
                  No checkpoints yet. Save the current workspace before a risky edit.
                </p>
              </div>
            ) : (
              checkpoints.map((cp) => {
                const isSelected = selectedCheckpoint?.id === cp.id;
                return (
                  <div
                    key={cp.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setSelectedCheckpoint(cp);
                      setPendingRestore(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setSelectedCheckpoint(cp);
                        setPendingRestore(null);
                      }
                    }}
                    className={`flex cursor-pointer items-start justify-between gap-2 rounded-md border px-2.5 py-2 transition-colors ${
                      isSelected
                        ? "border-accent-line bg-accent-soft"
                        : "border-transparent hover:border-rule hover:bg-paper-3"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className={`truncate text-[11.5px] font-medium ${isSelected ? "text-accent" : "text-ink"}`}>
                        {cp.name}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 font-mono text-[10px] text-faint tabular-nums">
                        <Clock size={9} />
                        <span>{new Date(cp.timestamp).toLocaleTimeString()}</span>
                        <span>·</span>
                        <span>{cp.timeline?.clips?.length || 0} clips</span>
                      </div>
                    </div>
                    <button
                      onClick={(e) => handleDelete(e, cp.id)}
                      className="ui-icon-btn h-6 w-6 shrink-0 hover:text-error"
                      title="Delete checkpoint"
                      aria-label={`Delete checkpoint ${cp.name}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })
            )}
          </div>

          {/* Details */}
          <div className="min-h-0 overflow-y-auto rounded-lg border border-rule bg-paper p-3 md:max-h-[420px]">
            {selectedCheckpoint ? (
              <div className="space-y-3">
                <div className="flex flex-col gap-2 border-b border-rule pb-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h3 className="truncate text-[13px] font-semibold text-ink">{selectedCheckpoint.name}</h3>
                    <p className="mt-0.5 font-mono text-[10px] text-faint">
                      {new Date(selectedCheckpoint.timestamp).toLocaleString()}
                    </p>
                  </div>
                  {pendingRestore?.id === selectedCheckpoint.id ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        onClick={() => setPendingRestore(null)}
                        className="btn-secondary h-7 px-2 text-[10px]"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={() => handleRestoreCheckpoint(selectedCheckpoint)}
                        disabled={isSaving}
                        className="btn-primary h-7 px-2 text-[10px]"
                      >
                        <RotateCcw size={11} />
                        Confirm restore
                      </button>
                    </div>
                  ) : (
                    <button
                      onClick={() => setPendingRestore(selectedCheckpoint)}
                      disabled={isSaving}
                      className="btn-secondary h-7 shrink-0 px-2.5 text-[10px]"
                    >
                      <RotateCcw size={11} />
                      Restore state
                    </button>
                  )}
                </div>

                {pendingRestore?.id === selectedCheckpoint.id && (
                  <div className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[11px] leading-5 text-ink-2">
                    This replaces the current clips, tracks, and timing with this snapshot.
                  </div>
                )}

                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { label: "Duration", value: `${selectedCheckpoint.timeline?.duration?.toFixed(1) || "12.0"}s` },
                    { label: "Aspect", value: selectedCheckpoint.timeline?.aspectRatio || "16:9" },
                    { label: "Clips", value: String(selectedCheckpoint.timeline?.clips?.length || 0) },
                  ].map((stat) => (
                    <div key={stat.label} className="rounded-md border border-rule bg-paper-3 px-2.5 py-2">
                      <span className="font-mono text-[10px] uppercase tracking-[0.06em] text-faint">
                        {stat.label}
                      </span>
                      <span className="num mt-0.5 block text-[12px] font-semibold text-ink">
                        {stat.value}
                      </span>
                    </div>
                  ))}
                </div>

                <div>
                  <h4 className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
                    Clips in this snapshot
                  </h4>
                  <div className="max-h-52 space-y-1 overflow-y-auto">
                    {(selectedCheckpoint.timeline?.clips || []).length === 0 ? (
                      <p className="rounded-md border border-rule bg-paper-3 px-2.5 py-3 text-center text-[10px] text-muted">
                        This snapshot has no clips.
                      </p>
                    ) : (
                      selectedCheckpoint.timeline?.clips.map((clip, i) => (
                        <div
                          key={clip.id || i}
                          className="flex items-center justify-between gap-2 rounded border border-rule bg-paper-3 px-2 py-1.5"
                        >
                          <span className="truncate text-[11px] text-ink-2">{clip.name}</span>
                          <span className="num shrink-0 text-[10px] text-accent">
                            {clip.start.toFixed(1)}–{(clip.start + clip.duration).toFixed(1)}s
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex h-full min-h-[200px] items-center justify-center px-6 text-center text-[11px] leading-5 text-muted">
                Select a checkpoint to inspect its composition.
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
};
