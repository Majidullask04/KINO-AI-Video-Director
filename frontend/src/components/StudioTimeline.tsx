"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  TimelineProjectState,
  TimelineClip,
  TimelineTrack,
  CutDecision,
  formatSMPTE,
} from "@/types";
import {
  Play,
  Pause,
  Scissors,
  MousePointer,
  Magnet,
  Layers,
  Volume2,
  VolumeX,
  Lock,
  Unlock,
  Sparkles,
  Eye,
  EyeOff,
  Plus,
  Trash2,
  Copy,
  ZoomIn,
  ZoomOut,
  Type,
  Film,
  Music,
  Maximize2,
} from "lucide-react";

interface StudioTimelineProps {
  timeline?: TimelineProjectState;
  onUpdateTimeline?: (timeline: TimelineProjectState, recordUndo?: boolean) => void;
  selectedClipId?: string | null;
  onSelectClip?: (clipId: string | null) => void;
  // Backward-compatible props
  decisions?: CutDecision[];
  selectedDecisionId?: string | null;
  onSelectDecision?: (d: CutDecision) => void;
  currentTime: number;
  totalDuration: number;
  onSeek: (time: number) => void;
  isPlaying: boolean;
  onTogglePlay: () => void;
  activeVersionNum?: number;
}

export const StudioTimeline: React.FC<StudioTimelineProps> = ({
  timeline,
  onUpdateTimeline,
  selectedClipId,
  onSelectClip,
  decisions = [],
  selectedDecisionId,
  onSelectDecision,
  currentTime,
  totalDuration,
  onSeek,
  isPlaying,
  onTogglePlay,
  activeVersionNum = 1,
}) => {
  const [activeTool, setActiveTool] = useState<"pointer" | "razor">("pointer");
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [zoomLevel, setZoomLevel] = useState<number>(1); // 1x to 4x
  const [isAddTrackOpen, setIsAddTrackOpen] = useState<boolean>(false);

  // Track lock/mute/hide states if timeline doesn't have them
  const [trackLocks, setTrackLocks] = useState<Record<number, boolean>>({});
  const [trackMutes, setTrackMutes] = useState<Record<number, boolean>>({});
  const [trackHides, setTrackHides] = useState<Record<number, boolean>>({});

  // Clip drag & trim state
  const [dragState, setDragState] = useState<{
    clipId: string;
    mode: "move" | "trim-left" | "trim-right";
    initialMouseX: number;
    initialStart: number;
    initialDuration: number;
    trackIndex: number;
  } | null>(null);

  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const headerScrollRef = useRef<HTMLDivElement | null>(null);
  const laneScrollRef = useRef<HTMLDivElement | null>(null);
  const syncScroll = (from: HTMLDivElement | null, to: HTMLDivElement | null) => {
    if (from && to && to.scrollTop !== from.scrollTop) {
      to.scrollTop = from.scrollTop;
    }
  };
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const dragCommittedRef = useRef<TimelineClip[] | null>(null);

  const duration = Math.max(1, timeline?.duration || totalDuration || 12.0);
  const effectiveSelectedId = selectedClipId || selectedDecisionId || null;

  // Convert legacy decisions into TimelineClips if no rich timeline is passed
  const activeClips: TimelineClip[] = timeline?.clips || (
    decisions.length > 0
      ? decisions.map((d, idx) => ({
          id: d.decision_id || `legacy-clip-${idx}`,
          name: `${d.order}. ${d.narrative_beat || "Scene"}`,
          type: "video",
          start: d.source_in_sec,
          duration: Math.max(0.5, d.source_out_sec - d.source_in_sec),
          trackIndex: 1,
          sourceAsset: d.source_asset,
          transform: { x: 0, y: 0, width: 100, height: 100, scale: 1, rotation: 0, opacity: 1 },
          narrative_beat: d.narrative_beat,
          order: d.order,
        }))
      : []
  );

  const defaultTracks: TimelineTrack[] = [
    { id: "track-0", index: 0, kind: "text", name: "T0 Overlays & Text", locked: false, muted: false, hidden: false },
    { id: "track-1", index: 1, kind: "video", name: "T1 Main Video", locked: false, muted: false, hidden: false },
    { id: "track-2", index: 2, kind: "overlay", name: "T2 B-Roll & PIP", locked: false, muted: false, hidden: false },
    { id: "track-3", index: 3, kind: "audio", name: "T3 Master Audio", locked: false, muted: false, hidden: false },
  ];

  const tracks: TimelineTrack[] = timeline?.tracks && timeline.tracks.length > 0
    ? timeline.tracks
    : defaultTracks;

  // SMPTE ticks every 1s (or 0.5s if zoomed)
  const tickStep = zoomLevel >= 2 ? 0.5 : 1.0;
  const tickCount = Math.floor(duration / tickStep);
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => i * tickStep);

  const progressPercent = Math.min(100, Math.max(0, (currentTime / duration) * 100));

  // ── Keyboard Shortcuts (single authoritative handler) ──
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't intercept if user is typing in an input
      if (
        document.activeElement?.tagName === "INPUT" ||
        document.activeElement?.tagName === "TEXTAREA" ||
        (document.activeElement as HTMLElement)?.isContentEditable
      ) {
        return;
      }

      if (e.code === "Space") {
        e.preventDefault();
        onTogglePlay();
      } else if (e.key === "s" || e.key === "S") {
        if (!e.metaKey && !e.ctrlKey) {
          e.preventDefault();
          handleSplitAtPlayhead();
        }
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        handleDeleteSelectedClip();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d") {
        e.preventDefault();
        handleDuplicateSelectedClip();
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        setSnapEnabled((prev) => !prev);
      } else if (e.key === "v" || e.key === "V") {
        setActiveTool("pointer");
      } else if (e.key === "c" || e.key === "C") {
        setActiveTool("razor");
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        onSeek(Math.max(0, currentTime - 0.1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        onSeek(Math.min(duration, currentTime + 0.1));
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [currentTime, duration, effectiveSelectedId, activeClips, timeline, onTogglePlay, onSeek]);

  // ── Mouse Dragging for Clip Move & Trimming ──
  useEffect(() => {
    if (!dragState) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!timelineContainerRef.current) return;
      const rect = timelineContainerRef.current.getBoundingClientRect();
      const pixelsPerSecond = rect.width / duration;
      const deltaSeconds = (e.clientX - dragState.initialMouseX) / pixelsPerSecond;

      let nextClips = [...activeClips];
      const targetClipIndex = nextClips.findIndex((c) => c.id === dragState.clipId);
      if (targetClipIndex === -1) return;

      const clip = { ...nextClips[targetClipIndex] };

      if (dragState.mode === "move") {
        let newStart = Math.max(0, dragState.initialStart + deltaSeconds);
        newStart = Math.min(duration - clip.duration, newStart);

        // Magnetic Snapping
        if (snapEnabled) {
          const snapThreshold = 0.2; // 200ms snap window
          if (Math.abs(newStart - currentTime) < snapThreshold) {
            newStart = currentTime;
          } else if (Math.abs(newStart - 0) < snapThreshold) {
            newStart = 0;
          } else {
            // Snap to other clips
            for (const other of nextClips) {
              if (other.id === clip.id) continue;
              const otherEnd = other.start + other.duration;
              if (Math.abs(newStart - otherEnd) < snapThreshold) {
                newStart = otherEnd;
                break;
              }
              if (Math.abs(newStart + clip.duration - other.start) < snapThreshold) {
                newStart = other.start - clip.duration;
                break;
              }
            }
          }
        }

        clip.start = Math.max(0, Math.round(newStart * 100) / 100);

        // Drag Between Tracks: resolve which track lane the pointer is over.
        const targetEl = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
        const trackEl = targetEl?.closest?.("[data-track-index]") as HTMLElement | null;
        const hoveredTrackIndex = trackEl ? Number(trackEl.dataset.trackIndex) : dragState.trackIndex;
        if (!Number.isNaN(hoveredTrackIndex)) {
          clip.trackIndex = hoveredTrackIndex;
        }
      } else if (dragState.mode === "trim-left") {
        let newStart = Math.max(0, dragState.initialStart + deltaSeconds);
        const originalEnd = dragState.initialStart + dragState.initialDuration;
        const minDuration = 0.2;

        if (newStart > originalEnd - minDuration) {
          newStart = originalEnd - minDuration;
        }

        const newDuration = originalEnd - newStart;
        clip.start = Math.round(newStart * 100) / 100;
        clip.duration = Math.round(newDuration * 100) / 100;
        clip.trimStart = (clip.trimStart || 0) + (clip.start - dragState.initialStart);
      } else if (dragState.mode === "trim-right") {
        let newDuration = Math.max(0.2, dragState.initialDuration + deltaSeconds);
        if (clip.start + newDuration > duration) {
          newDuration = duration - clip.start;
        }
        clip.duration = Math.round(newDuration * 100) / 100;
      }

      nextClips[targetClipIndex] = clip;
      dragCommittedRef.current = nextClips;

      if (onUpdateTimeline && timeline) {
        onUpdateTimeline({ ...timeline, clips: nextClips }, false);
      }
    };

    const handleMouseUp = () => {
      if (dragCommittedRef.current && onUpdateTimeline && timeline) {
        onUpdateTimeline({ ...timeline, clips: dragCommittedRef.current }, true);
        dragCommittedRef.current = null;
      }
      setDragState(null);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [dragState, activeClips, duration, snapEnabled, currentTime, timeline, onUpdateTimeline]);

  // ── Edit Actions ──

  const handleSelectClip = (clip: TimelineClip) => {
    if (onSelectClip) {
      onSelectClip(clip.id);
    }
    if (onSelectDecision) {
      onSelectDecision({
        decision_id: clip.id,
        order: clip.order || 1,
        track: `V${clip.trackIndex}`,
        narrative_beat: clip.narrative_beat || clip.name,
        source_asset: clip.sourceAsset || clip.name,
        clip_id: clip.id,
        source_in_sec: clip.start,
        source_out_sec: clip.start + clip.duration,
        duration: clip.duration,
        track_index: clip.trackIndex,
        track_kind: clip.type === "audio" ? "audio" : "video",
      });
    }
  };

  const handleToggleTrack = (trackIndex: number, prop: "locked" | "muted" | "hidden") => {
    if (!timeline || !onUpdateTimeline) return;
    const updated = tracks.map((t) =>
      t.index === trackIndex ? { ...t, [prop]: !t[prop] } : t
    );
    onUpdateTimeline({ ...timeline, tracks: updated });
  };

  // Split selected clip or clip under playhead
  const handleSplitAtPlayhead = () => {
    let targetClip: TimelineClip | undefined;

    if (effectiveSelectedId) {
      targetClip = activeClips.find(
        (c) => c.id === effectiveSelectedId && currentTime > c.start && currentTime < c.start + c.duration
      );
    }

    if (!targetClip) {
      // Find top-most clip spanning current time
      const spanning = activeClips.filter(
        (c) => currentTime > c.start && currentTime < c.start + c.duration
      );
      if (spanning.length > 0) {
        targetClip = spanning.sort((a, b) => (b.trackIndex ?? 0) - (a.trackIndex ?? 0))[0];
      }
    }

    if (!targetClip) return;

    // Check if track is locked
    const isLocked = tracks.find((t) => t.index === targetClip!.trackIndex)?.locked;
    if (isLocked) return;

    const splitOffset = currentTime - targetClip.start;
    if (splitOffset <= 0.1 || targetClip.duration - splitOffset <= 0.1) return;

    const firstHalf: TimelineClip = {
      ...targetClip,
      id: `${targetClip.id}-a-${Date.now()}`,
      duration: Math.round(splitOffset * 100) / 100,
    };

    const secondHalf: TimelineClip = {
      ...targetClip,
      id: `${targetClip.id}-b-${Date.now()}`,
      start: Math.round(currentTime * 100) / 100,
      duration: Math.round((targetClip.duration - splitOffset) * 100) / 100,
      trimStart: (targetClip.trimStart || 0) + splitOffset,
    };

    const updated = activeClips
      .filter((c) => c.id !== targetClip!.id)
      .concat([firstHalf, secondHalf]);

    if (onUpdateTimeline && timeline) {
      onUpdateTimeline({ ...timeline, clips: updated });
    }
    if (onSelectClip) {
      onSelectClip(secondHalf.id);
    }
  };

  // Split specific clip at arbitrary timestamp (used by Razor tool click)
  const handleSplitClipAtTime = (clip: TimelineClip, splitTime: number) => {
    const isLocked = tracks.find((t) => t.index === clip.trackIndex)?.locked;
    if (isLocked) return;

    if (splitTime <= clip.start + 0.1 || splitTime >= clip.start + clip.duration - 0.1) {
      return;
    }

    const firstDuration = Math.round((splitTime - clip.start) * 100) / 100;
    const secondDuration = Math.round((clip.duration - firstDuration) * 100) / 100;

    const firstHalf: TimelineClip = {
      ...clip,
      id: `${clip.id}-a-${Date.now()}`,
      duration: firstDuration,
    };

    const secondHalf: TimelineClip = {
      ...clip,
      id: `${clip.id}-b-${Date.now()}`,
      start: Math.round(splitTime * 100) / 100,
      duration: secondDuration,
      trimStart: (clip.trimStart || 0) + firstDuration,
    };

    const updated = activeClips
      .filter((c) => c.id !== clip.id)
      .concat([firstHalf, secondHalf]);

    if (onUpdateTimeline && timeline) {
      onUpdateTimeline({ ...timeline, clips: updated }, true);
    }
    if (onSelectClip) {
      onSelectClip(secondHalf.id);
    }
  };

  // Delete selected clip (with ripple delete: shifts later clips on the track earlier)
  const handleDeleteSelectedClip = () => {
    if (!effectiveSelectedId) return;
    const clip = activeClips.find((c) => c.id === effectiveSelectedId);
    if (!clip) return;

    // Check if track is locked
    const isLocked = tracks.find((t) => t.index === clip.trackIndex)?.locked;
    if (isLocked) return;

    const gapStart = clip.start;
    const gapEnd = clip.start + clip.duration;

    const updated = activeClips
      .filter((c) => c.id !== effectiveSelectedId)
      .map((c) => {
        const isOnSameTrack = (c.trackIndex ?? 1) === (clip.trackIndex ?? 1);
        const fallsInGap = c.start >= gapStart && c.start < gapEnd;
        if (isOnSameTrack && fallsInGap) {
          // Clip was fully swallowed by the deleted window — drop it.
          return null;
        }
        if (isOnSameTrack && c.start >= gapEnd) {
          // Ripple: shift the later clip earlier to close the gap.
          const shift = clip.duration;
          return {
            ...c,
            start: Math.round((c.start - shift) * 100) / 100,
          };
        }
        return c;
      })
      .filter((c): c is TimelineClip => c !== null);

    if (onUpdateTimeline && timeline) {
      onUpdateTimeline({ ...timeline, clips: updated });
    }
    if (onSelectClip) {
      onSelectClip(null);
    }
  };

  // Duplicate selected clip
  const handleDuplicateSelectedClip = () => {
    if (!effectiveSelectedId) return;
    const clip = activeClips.find((c) => c.id === effectiveSelectedId);
    if (!clip) return;

    const duplicated: TimelineClip = {
      ...clip,
      id: `clip-copy-${Date.now()}`,
      name: `${clip.name} (Copy)`,
      start: Math.min(duration - clip.duration, clip.start + clip.duration),
    };

    const updated = [...activeClips, duplicated];
    if (onUpdateTimeline && timeline) {
      onUpdateTimeline({ ...timeline, clips: updated });
    }
    if (onSelectClip) {
      onSelectClip(duplicated.id);
    }
  };

  // Add new track
  const handleAddTrack = (kind: "video" | "audio" | "text") => {
    setIsAddTrackOpen(false);
    const newIndex = tracks.length;
    const newTrack: TimelineTrack = {
      id: `track-${newIndex}`,
      index: newIndex,
      kind,
      name: `T${newIndex} ${kind.charAt(0).toUpperCase() + kind.slice(1)}`,
      locked: false,
      muted: false,
      hidden: false,
    };

    if (onUpdateTimeline && timeline) {
      onUpdateTimeline({ ...timeline, tracks: [...tracks, newTrack] });
    }
  };

  return (
    <div className="flex h-full select-none flex-col overflow-hidden bg-paper">
      {/* ── Toolbar ── */}
      <div className="flex min-h-9 shrink-0 flex-wrap items-center justify-between gap-y-1 border-b border-rule bg-paper-2 px-2.5 py-1">
        {/* Left: transport + edit tools */}
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            onClick={onTogglePlay}
            className="flex h-7 w-7 items-center justify-center rounded-md border border-rule bg-paper-3 text-ink transition-colors hover:bg-paper-4"
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            aria-label={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <Pause className="h-3.5 w-3.5 text-accent" />
            ) : (
              <Play className="ml-0.5 h-3.5 w-3.5 fill-current text-ink" />
            )}
          </button>

          <div className="num flex items-center gap-1.5 rounded-md border border-rule bg-paper px-2 py-1 text-[11px]">
            <span className="font-medium text-accent">{formatSMPTE(currentTime)}</span>
            <span className="text-faint">/</span>
            <span className="text-muted">{formatSMPTE(duration)}</span>
          </div>

          <span className="mx-0.5 h-4 w-px bg-rule" />

          <div className="ui-seg h-7">
            <button
              onClick={() => setActiveTool("pointer")}
              aria-selected={activeTool === "pointer"}
              className="ui-seg-item h-6 w-6 px-0"
              title="Selection (V)"
              aria-label="Selection tool"
            >
              <MousePointer className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => setActiveTool((prev) => (prev === "razor" ? "pointer" : "razor"))}
              aria-selected={activeTool === "razor"}
              className="ui-seg-item h-6 w-6 px-0"
              title="Razor cut (C)"
              aria-label="Razor cut tool"
            >
              <Scissors className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={handleSplitAtPlayhead}
              className="ui-seg-item h-6 px-2 font-mono text-[10px] font-semibold"
              title="Split at playhead (S)"
            >
              Split
            </button>
            <button
              onClick={handleDuplicateSelectedClip}
              disabled={!effectiveSelectedId}
              className="ui-seg-item h-6 w-6 px-0 disabled:opacity-30"
              title="Duplicate selected (⌘D)"
              aria-label="Duplicate selected clip"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={handleDeleteSelectedClip}
              disabled={!effectiveSelectedId}
              className="ui-seg-item h-6 w-6 px-0 text-error disabled:opacity-30"
              title="Delete selected (⌫)"
              aria-label="Delete selected clip"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            onClick={() => setSnapEnabled(!snapEnabled)}
            aria-pressed={snapEnabled}
            className={`ui-chip h-6 cursor-pointer gap-1 transition-colors ${
              snapEnabled ? "ui-chip-accent" : ""
            }`}
            title="Toggle snapping (M)"
          >
            <Magnet className="h-3 w-3" />
            Snap
          </button>
        </div>

        {/* Right: zoom + add track + fps */}
        <div className="flex shrink-0 items-center gap-1.5">
          <div className="flex items-center gap-0.5 rounded-md border border-rule bg-paper px-1 py-0.5 text-muted">
            <button
              onClick={() => setZoomLevel((z) => Math.max(1, z - 0.5))}
              className="flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-paper-3 hover:text-ink"
              title="Zoom out"
              aria-label="Zoom out timeline"
            >
              <ZoomOut className="h-3 w-3" />
            </button>
            <span className="num w-8 text-center text-[10px] text-ink-2">
              {zoomLevel.toFixed(1)}x
            </span>
            <button
              onClick={() => setZoomLevel((z) => Math.min(4, z + 0.5))}
              className="flex h-5 w-5 items-center justify-center rounded transition-colors hover:bg-paper-3 hover:text-ink"
              title="Zoom in"
              aria-label="Zoom in timeline"
            >
              <ZoomIn className="h-3 w-3" />
            </button>
          </div>

          <div className="relative">
            <button
              onClick={() => setIsAddTrackOpen(!isAddTrackOpen)}
              aria-expanded={isAddTrackOpen}
              className="btn-secondary h-7 px-2 text-[10px]"
            >
              <Plus className="h-3 w-3" />
              Track
            </button>
            {isAddTrackOpen && (
              <div className="absolute right-0 top-full z-50 mt-1 w-36 rounded-lg border border-rule-2 bg-paper-3 py-1 text-[11px] shadow-[var(--shadow-popover)]">
                <button
                  onClick={() => handleAddTrack("video")}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-ink-2 transition-colors hover:bg-paper-4 hover:text-ink"
                >
                  <Film className="h-3 w-3" />
                  Video track
                </button>
                <button
                  onClick={() => handleAddTrack("text")}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-ink-2 transition-colors hover:bg-paper-4 hover:text-ink"
                >
                  <Type className="h-3 w-3" />
                  Text track
                </button>
                <button
                  onClick={() => handleAddTrack("audio")}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-ink-2 transition-colors hover:bg-paper-4 hover:text-ink"
                >
                  <Music className="h-3 w-3" />
                  Audio track
                </button>
              </div>
            )}
          </div>

          <span className="ui-chip h-6 tabular-nums">30 FPS</span>
        </div>
      </div>

      {/* ── Lanes ── */}
      <div className="relative flex flex-1 overflow-hidden">
        {/* Track headers */}
        <div className="z-20 flex w-[148px] shrink-0 flex-col border-r border-rule bg-paper-2">
          <div className="flex h-6 items-center border-b border-rule px-3 text-[10px] text-faint">
            Tracks
          </div>

          <div
            ref={headerScrollRef}
            onScroll={() => syncScroll(headerScrollRef.current, laneScrollRef.current)}
            className="flex-1 overflow-y-auto"
          >
            {tracks.map((track) => {
              const isLocked = trackLocks[track.index] ?? track.locked;
              const isMuted = trackMutes[track.index] ?? track.muted;
              const isHidden = trackHides[track.index] ?? track.hidden;

              return (
                <div
                  key={track.id || track.index}
                  className="flex h-14 flex-col justify-between border-b border-rule bg-paper-2 px-2.5 py-1.5 transition-colors hover:bg-paper-3/60"
                >
                  <div className="flex items-center justify-between">
                    <span className="flex min-w-0 items-center gap-1.5 truncate text-[11px] font-medium text-ink-2">
                      {track.kind === "text" && <Type className="h-3 w-3 shrink-0 text-faint" />}
                      {track.kind === "video" && <Film className="h-3 w-3 shrink-0 text-faint" />}
                      {track.kind === "audio" && <Music className="h-3 w-3 shrink-0 text-faint" />}
                      <span className="truncate">{track.name}</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleToggleTrack(track.index, "locked")}
                      className={`flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                        isLocked
                          ? "border-accent-line bg-accent-soft text-accent"
                          : "border-transparent bg-paper-3 text-faint hover:text-ink"
                      }`}
                      title={isLocked ? "Unlock track" : "Lock track"}
                      aria-label={isLocked ? "Unlock track" : "Lock track"}
                    >
                      {isLocked ? <Lock className="h-2.5 w-2.5" /> : <Unlock className="h-2.5 w-2.5" />}
                    </button>
                    {track.kind === "audio" ? (
                      <button
                        onClick={() => handleToggleTrack(track.index, "muted")}
                        className={`flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                          isMuted
                            ? "border-error/30 bg-error-soft text-error"
                            : "border-transparent bg-paper-3 text-faint hover:text-ink"
                        }`}
                        title={isMuted ? "Unmute track" : "Mute track"}
                        aria-label={isMuted ? "Unmute track" : "Mute track"}
                      >
                        {isMuted ? <VolumeX className="h-2.5 w-2.5" /> : <Volume2 className="h-2.5 w-2.5" />}
                      </button>
                    ) : (
                      <button
                        onClick={() => handleToggleTrack(track.index, "hidden")}
                        className={`flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                          isHidden
                            ? "border-accent-line bg-accent-soft text-accent"
                            : "border-transparent bg-paper-3 text-faint hover:text-ink"
                        }`}
                        title={isHidden ? "Show track" : "Hide track"}
                        aria-label={isHidden ? "Show track" : "Hide track"}
                      >
                        {isHidden ? <EyeOff className="h-2.5 w-2.5" /> : <Eye className="h-2.5 w-2.5" />}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Scrollable canvas */}
        <div
          ref={laneScrollRef}
          onScroll={() => syncScroll(laneScrollRef.current, headerScrollRef.current)}
          className="relative flex-1 overflow-x-auto overflow-y-auto bg-paper"
        >
          <div
            ref={timelineContainerRef}
            style={{ width: `${zoomLevel * 100}%`, minWidth: "100%" }}
            className="relative flex min-h-full flex-col justify-between select-none"
          >
            {/* Ruler */}
            <div
              ref={rulerRef}
              className="relative h-6 min-h-6 cursor-pointer touch-none border-b border-rule bg-paper-2"
              onPointerDown={(e) => {
                const target = e.currentTarget;
                target.setPointerCapture(e.pointerId);
                const seekFromEvent = (clientX: number) => {
                  const rect = target.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                  onSeek(ratio * duration);
                };
                seekFromEvent(e.clientX);
                const onMove = (pe: PointerEvent) => seekFromEvent(pe.clientX);
                const onUp = (pe: PointerEvent) => {
                  target.releasePointerCapture(pe.pointerId);
                  target.removeEventListener("pointermove", onMove);
                  target.removeEventListener("pointerup", onUp);
                };
                target.addEventListener("pointermove", onMove);
                target.addEventListener("pointerup", onUp);
              }}
            >
              {ticks.map((sec) => (
                <div
                  key={sec}
                  style={{ left: `${(sec / duration) * 100}%` }}
                  className="pointer-events-none absolute top-0 bottom-0 flex flex-col items-center"
                >
                  <span className="num mt-0.5 text-[10px] text-faint">
                    {formatSMPTE(sec).slice(3)}
                  </span>
                  <div className="mt-auto h-1.5 w-px bg-rule-2" />
                </div>
              ))}
            </div>

            {/* Playhead */}
            <div
              style={{ left: `${progressPercent}%` }}
              className="absolute top-0 bottom-0 z-30 w-[2px] cursor-ew-resize touch-none bg-accent"
              onPointerDown={(e) => {
                e.stopPropagation();
                const container = timelineContainerRef.current;
                if (!container) return;
                const target = e.currentTarget;
                target.setPointerCapture(e.pointerId);
                const onMove = (pe: PointerEvent) => {
                  const rect = container.getBoundingClientRect();
                  const ratio = Math.max(0, Math.min(1, (pe.clientX - rect.left) / rect.width));
                  onSeek(ratio * duration);
                };
                const onUp = (pe: PointerEvent) => {
                  target.releasePointerCapture(pe.pointerId);
                  target.removeEventListener("pointermove", onMove);
                  target.removeEventListener("pointerup", onUp);
                };
                target.addEventListener("pointermove", onMove);
                target.addEventListener("pointerup", onUp);
              }}
            >
              <div className="absolute -ml-[6px] top-0 h-3.5 w-3.5 rounded-b-md bg-accent shadow-sm transition-transform hover:scale-125" />
            </div>

            {/* Track lanes */}
            <div className="flex-1">
              {tracks.map((track) => {
                const trackClips = activeClips.filter(
                  (c) => (c.trackIndex ?? 1) === track.index
                );

                return (
                  <div
                    key={track.id || track.index}
                    data-track-index={track.index}
                    className="relative flex h-14 items-center border-b border-rule p-1.5 transition-colors hover:bg-paper-2/40"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const clickX = e.clientX - rect.left;
                      const ratio = Math.max(0, Math.min(1, clickX / rect.width));
                      onSeek(ratio * duration);
                    }}
                  >
                    {trackClips.map((clip) => {
                      const leftPercent = (clip.start / duration) * 100;
                      const widthPercent = (clip.duration / duration) * 100;
                      const isSelected = effectiveSelectedId === clip.id;

                      return (
                        <div
                          key={clip.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (activeTool === "razor") {
                              const rect = e.currentTarget.getBoundingClientRect();
                              const clickRatio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                              const splitTime = clip.start + clickRatio * clip.duration;
                              handleSplitClipAtTime(clip, splitTime);
                              return;
                            }
                            handleSelectClip(clip);
                            onSeek(clip.start);
                          }}
                          onMouseDown={(e) => {
                            if (activeTool === "razor") return;
                            if ((e.target as HTMLElement).dataset.handle) return;
                            setDragState({
                              clipId: clip.id,
                              mode: "move",
                              initialMouseX: e.clientX,
                              initialStart: clip.start,
                              initialDuration: clip.duration,
                              trackIndex: track.index,
                            });
                          }}
                          style={{
                            left: `${leftPercent}%`,
                            width: `${Math.max(1, widthPercent)}%`,
                          }}
                          className={`absolute top-1.5 bottom-1.5 flex flex-col justify-between overflow-hidden rounded-md border px-2 transition-colors ${
                            activeTool === "razor" ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing"
                          } ${
                            isSelected
                              ? "z-10 border-accent bg-accent-soft text-ink"
                              : "border-rule-2 bg-paper-3 text-ink-2 hover:border-rule-3"
                          }`}
                        >
                          {/* Filmstrip */}
                          {clip.type === "video" && (clip.filmstrip || clip.sourceUrl) && (
                            <div className="pointer-events-none absolute inset-0 flex overflow-hidden rounded-md opacity-20">
                              {clip.filmstrip && clip.filmstrip.length > 0 ? (
                                clip.filmstrip.map((thumb, idx) => (
                                  <img
                                    key={idx}
                                    src={thumb}
                                    alt=""
                                    className="h-full flex-1 border-r border-rule object-cover"
                                  />
                                ))
                              ) : clip.sourceUrl ? (
                                <img src={clip.sourceUrl} alt="" className="h-full w-full object-cover" />
                              ) : null}
                            </div>
                          )}

                          {/* Waveform */}
                          {(clip.type === "audio" || (clip.type === "video" && clip.waveform)) && clip.waveform && (
                            <div className="pointer-events-none absolute inset-x-2 bottom-1 top-4 flex items-end gap-0.5 overflow-hidden opacity-40">
                              {clip.waveform.slice(0, 50).map((peak, idx) => (
                                <div
                                  key={idx}
                                  style={{ height: `${Math.max(15, peak * 100)}%` }}
                                  className="w-1 shrink-0 rounded-t-sm bg-accent"
                                />
                              ))}
                            </div>
                          )}

                          {/* Trim handles */}
                          <div
                            data-handle="left"
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              setDragState({
                                clipId: clip.id,
                                mode: "trim-left",
                                initialMouseX: e.clientX,
                                initialStart: clip.start,
                                initialDuration: clip.duration,
                                trackIndex: track.index,
                              });
                            }}
                            className="absolute bottom-0 left-0 top-0 z-20 w-2 cursor-ew-resize rounded-l bg-rule-2 transition-colors hover:bg-accent"
                            title="Drag to trim start"
                          />

                          <div className="pointer-events-none z-10 mt-0.5 flex items-center justify-between gap-1 text-[10px] font-medium">
                            <span className="flex min-w-0 items-center gap-1 truncate">
                              {clip.type === "video" && <Film className="h-2.5 w-2.5 shrink-0 text-faint" />}
                              {clip.type === "audio" && <Music className="h-2.5 w-2.5 shrink-0 text-faint" />}
                              {clip.type === "text" && <Type className="h-2.5 w-2.5 shrink-0 text-faint" />}
                              <span className="truncate">{clip.name}</span>
                            </span>
                            <div className="ml-1 flex shrink-0 items-center gap-1">
                              {clip.transition && clip.transition.type !== "none" && (
                                <span className="rounded bg-rule-2 px-1 text-[10px] text-muted">
                                  {clip.transition.type}
                                </span>
                              )}
                              <span className="num text-[10px] font-semibold text-accent">
                                {clip.duration.toFixed(1)}s
                              </span>
                            </div>
                          </div>

                          <div className="pointer-events-none z-10 mb-0.5 flex items-center justify-between gap-2 text-[10px] text-faint">
                            <span className="truncate">{clip.text || clip.sourceAsset || clip.type}</span>
                            <span className="num shrink-0">{clip.start.toFixed(1)}s</span>
                          </div>

                          <div
                            data-handle="right"
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              setDragState({
                                clipId: clip.id,
                                mode: "trim-right",
                                initialMouseX: e.clientX,
                                initialStart: clip.start,
                                initialDuration: clip.duration,
                                trackIndex: track.index,
                              });
                            }}
                            className="absolute bottom-0 right-0 top-0 z-20 w-2 cursor-ew-resize rounded-r bg-rule-2 transition-colors hover:bg-accent"
                            title="Drag to trim end"
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
