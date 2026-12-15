"use client";

import { authFetch } from "@/lib/auth-fetch";
import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  Search,
  Plus,
  Cpu,
  Home as HomeIcon,
  Palette,
  Folder,
  Layers,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Pencil,
  Check,
  CheckCircle2,
  AlertCircle,
  Play,
  Pause,
  Repeat,
  Volume2,
  VolumeX,
  Maximize2,
  Minimize2,
  Terminal,
  Film,
  Sparkles,
  ArrowUp,
  MessageSquare,
  Share2,
  Upload,
  Video,
  FileText,
  Type,
  Move,
  History,
  ShieldCheck,
  RefreshCw,
  Sliders,
  Settings,
  HelpCircle,
  Archive,
  BookOpen,
  Scissors,
  Trash2,
  Copy,
  Eye,
  EyeOff,
  Square,
  Circle,
  X,
  Key,
  Download,
  AlignLeft,
  AlignCenter,
  AlignRight,
  RotateCw,
  RotateCcw,
  ZoomIn,
  Music,
  ExternalLink,
  Code,
  FileArchive,
} from "lucide-react";
import JSZip from "jszip";
import { serializeTimelineToHtml } from "@/lib/html-serializer";
import {
  Project,
  CutDecision,
  EditVersion,
  GraphState,
  CreatorPreference,
  formatSMPTE,
  TimelineProjectState,
  TimelineClip,
  LocalAssetRecord,
} from "@/types";
import { BrandLogo, FrameyMascot } from "../BrandLogo";
import { StudioTimeline } from "../StudioTimeline";
import { CheckpointHistoryModal } from "../CheckpointHistoryModal";
import { HyperFramesLintModal } from "../HyperFramesLintModal";
import { BrandKitsDrawer } from "../BrandKitsDrawer";
import { SettingsDoctorModal } from "../SettingsDoctorModal";
import { API_BASE, backendMediaUrl, getApiBase } from "@/utils/media";
import {
  getTimeline,
  saveTimeline,
  undoTimelineRemote,
  redoTimelineRemote,
  fetchChatMessagesRemote,
  checkBackendAvailability,
  listAssets,
  saveAsset,
  deleteAsset,
  getFile,
  saveFile,
  resolveMediaUrl,
} from "@/lib/storage-adapter";
import { ingestLocalMediaFile, createStarterComposition } from "@/lib/media-engine";
import {
  renderTimelineInBrowser,
  triggerFileDownload,
  ExportProgress,
} from "@/lib/browser-exporter";
import {
  executeAiDirective,
  getByokSettings,
  saveByokSettings,
  testApiKey,
  discoverGeminiModels,
  GEMINI_MODEL_CASCADE,
  ByokSettings,
} from "@/lib/ai-director";
import {
  fetchSkillDoctor,
  runSkillPipelineStream,
  cancelSkillJob,
  generateVisualLook,
  saveBackendSettings,
  applyVerifiedAssetToTimeline,
  ingestUrlStream,
  generateAmbientBedApi,
  QuickSkillPreset,
  SkillDoctorReport,
  SkillLogEvent,
} from "@/lib/ffmpeg-skills";
import { AgenticSkillsPanel } from "@/components/AgenticSkillsPanel";
import { HairlineFigure } from "@/components/HairlineFigure";
import { AgentSelectorDropdown } from "@/components/AgentSelectorDropdown";
import { useAgentStore, getEngineDisplayBadge } from "@/lib/agent-store";
import { TranscriptEditorPanel } from "@/components/TranscriptEditorPanel";
import { CommandPalette, CommandAction } from "@/components/ui/CommandPalette";
import { Modal } from "@/components/ui/Modal";
import { useStudioStore } from "@/store/useStudioStore";

interface StudioViewProps {
  activeProject: Project | null;
  activePreviewUrl: string;
  versions: EditVersion[];
  decisions: CutDecision[];
  selectedDecision: CutDecision | null;
  graphState: GraphState | null;
  preferences: CreatorPreference[];
  directorBriefing: string | null;
  isRevising: boolean;
  isUploadingFootage: boolean;
  uploadStatusText: string;
  isSubmittingFeedback: boolean;
  isLoadingProject?: boolean;
  /** Bumped when the CLI bridge reports `workspace_updated` so the timeline reloads from disk. */
  workspaceRevision?: number;
  onSelectDecision: (d: CutDecision) => void;
  onSendRevision: (prompt: string) => Promise<void>;
  onRefreshGraph: () => void;
  onSubmitFeedback: (decision: CutDecision, action: "keep" | "replace" | "reject", reason?: string) => Promise<void>;
  onUploadFootageFiles: (files: FileList | File[]) => Promise<void>;
  onGoHome?: () => void;
  onOpenTerminal?: () => void;
  onUpdateProjectTitle?: (newTitle: string) => Promise<void>;
}

interface AgentLogMessage {
  id: string;
  sender: "user" | "agent" | "system";
  text?: string;
  badge?: string;
  durationText?: string;
  steps?: string[];
  recoveryOptions?: string[];
  actionsTaken?: Array<{ type: string; description: string }>;
  previousTimeline?: TimelineProjectState;
  isError?: boolean;
  suggestedAction?: string;
  commitHash?: string;
  needsAsset?: {
    asset_type: string;
    title: string;
    message: string;
    options: string[];
  };
}

export const StudioView: React.FC<StudioViewProps> = ({
  activeProject,
  activePreviewUrl,
  versions,
  decisions,
  selectedDecision,
  graphState,
  preferences,
  directorBriefing,
  isRevising,
  isUploadingFootage,
  uploadStatusText,
  isSubmittingFeedback,
  isLoadingProject = false,
  workspaceRevision = 0,
  onSelectDecision,
  onSendRevision,
  onRefreshGraph,
  onSubmitFeedback,
  onUploadFootageFiles,
  onGoHome,
  onOpenTerminal,
  onUpdateProjectTitle,
}) => {
  // ── Unified Reactive Timeline & Clip State (Zustand Studio Store) ──
  const timelineState = useStudioStore((s) => s.timeline);
  const selectedClipId = useStudioStore((s) => s.playback.selectedClipId);

  // Undo / Redo Stacks (Unified History)
  const undoStack = useStudioStore((s) => s.history.past);
  const redoStack = useStudioStore((s) => s.history.future);

  // Playback & Stage State (Zustand Store)
  const currentTime = useStudioStore((s) => s.playback.currentTime);
  const isPlaying = useStudioStore((s) => s.playback.isPlaying);
  const isLooping = useStudioStore((s) => s.playback.loop);
  const playbackSpeed = useStudioStore((s) => s.playback.playbackRate);
  const isMuted = useStudioStore((s) => s.playback.muted);
  const [stageZoom, setStageZoom] = useState<"fit" | "50%" | "100%" | "125%">("fit");

  // View & Island Layout State
  const [isLeftCollapsed, setIsLeftCollapsed] = useState<boolean>(false);
  const [isRightCollapsed, setIsRightCollapsed] = useState<boolean>(false);
  const [centerTab, setCenterTab] = useState<"main" | "storyboard">("main");
  const [builderTab, setBuilderTab] = useState<"media" | "text" | "effects" | "canvas" | "transcript">("media");
  const [isTimelineExpanded, setIsTimelineExpanded] = useState<boolean>(true);
  const [isCommandOpen, setIsCommandOpen] = useState<boolean>(false);

  // Project Title Inline Editing
  const [isEditingTitle, setIsEditingTitle] = useState<boolean>(false);
  const [titleInput, setTitleInput] = useState<string>(activeProject?.title || "Untitled");

  // Drag & Drop Highlight State
  const [isDragOverStage, setIsDragOverStage] = useState<boolean>(false);
  const [notice, setNotice] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const [pendingAssetDelete, setPendingAssetDelete] = useState<LocalAssetRecord | null>(null);

  // AI Director & BYOK State
  const [selectedAgent, setSelectedAgent] = useState<string>("gemini");
  const [agentInput, setAgentInput] = useState<string>("");
  const [isAgentBusy, setIsAgentBusy] = useState<boolean>(false);
  const [byokSettings, setByokState] = useState<ByokSettings>({ provider: "gemini", apiKey: "" });
  const [isByokModalOpen, setIsByokModalOpen] = useState<boolean>(false);
  const [byokStatusText, setByokStatusText] = useState<string>("");
  const [isTestingKey, setIsTestingKey] = useState<boolean>(false);

  // Universal Video Export Modal State
  const [isExportModalOpen, setIsExportModalOpen] = useState<boolean>(false);

  const notify = useCallback((tone: "error" | "success", text: string) => {
    setNotice({ tone, text });
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const [exportMode, setExportMode] = useState<"browser" | "local_cli">("browser");
  const [exportResolution, setExportResolution] = useState<"1080p" | "720p">("1080p");
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [previewMode, setPreviewMode] = useState<"nle" | "hyperframes">("nle");
  const [previewRevision, setPreviewRevision] = useState<number>(0);

  // Stage Interactive Drag & Transform State
  const [isDraggingClip, setIsDraggingClip] = useState<boolean>(false);
  const [dragStartPos, setDragStartPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [initialTransform, setInitialTransform] = useState<{ x: number; y: number } | null>(null);
  const [inlineEditingTextId, setInlineEditingTextId] = useState<string | null>(null);

  // Modals & Storage State
  const [isCheckpointModalOpen, setIsCheckpointModalOpen] = useState<boolean>(false);
  const [isLintModalOpen, setIsLintModalOpen] = useState<boolean>(false);
  const [isBrandKitOpen, setIsBrandKitOpen] = useState<boolean>(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [isBackendOnline, setIsBackendOnline] = useState<boolean>(false);

  // Storyboard Markdown & Multi-Tab State (Module 5)
  const [storyboardContent, setStoryboardContent] = useState<string>("");
  const [isSavingStoryboard, setIsSavingStoryboard] = useState<boolean>(false);
  const [storyboardSubTab, setStoryboardSubTab] = useState<"beats" | "brand" | "dom">("beats");
  const [frameContent, setFrameContent] = useState<string>("# BRAND KIT & DESIGN TOKENS\n\n--primary: #E9A23B (Amber Glow)\n--accent: #E9A23B (Amber Serif)\n--bg-canvas: #090B0E\n--font-display: 'Playfair Display', serif\n--font-body: Inter, sans-serif\n--shadow: 0 0 24px rgba(251, 191, 36, 0.5)\n");
  const [isSavingFrame, setIsSavingFrame] = useState<boolean>(false);
  const [copiedHtml, setCopiedHtml] = useState<boolean>(false);

  // Dual Export Modal State (Module 5)
  const [exportTab, setExportTab] = useState<"video" | "zip">("video");

  // Custom Model Toggle in BYOK Modal
  const [isCustomModel, setIsCustomModel] = useState<boolean>(false);

  // Local Media Assets Bin & URL Ingest
  const [assetsList, setAssetsList] = useState<LocalAssetRecord[]>([]);
  const [isUploadingLocalMedia, setIsUploadingLocalMedia] = useState<boolean>(false);
  const [ingestUrlInput, setIngestUrlInput] = useState<string>("");
  const [ingestAudioOnly, setIngestAudioOnly] = useState<boolean>(false);
  const [isIngestingUrl, setIsIngestingUrl] = useState<boolean>(false);
  const [ingestStatusText, setIngestStatusText] = useState<string>("");

  // Agent Chat Messages
  const [agentMessages, setAgentMessages] = useState<AgentLogMessage[]>([
    {
      id: "msg-1",
      sender: "system",
      text: "KINO Studio Engine Ready. Drag & drop videos, edit clips directly on stage, or prompt the AI Director.",
    },
  ]);

  // Refs for Media Elements & Dragging
  const t1VideoRef = useRef<HTMLVideoElement | null>(null);
  const t2VideoRef = useRef<HTMLVideoElement | null>(null);
  const t3AudioRef = useRef<HTMLAudioElement | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const fileUploadInputRef = useRef<HTMLInputElement | null>(null);
  const stageViewportRef = useRef<HTMLDivElement | null>(null);
  const stageFullscreenRef = useRef<HTMLDivElement | null>(null);
  // True for one store update after loading a timeline from backend/disk, so
  // the persist effect does not immediately overwrite a CLI-authored index.html.
  const skipPersistOnceRef = useRef<boolean>(false);

  // Unified Store Actions (Zustand)
  const storeSetTimeline = useStudioStore((s) => s.setTimeline);
  const storeSelectClip = useStudioStore((s) => s.selectClip);
  const storeUndo = useStudioStore((s) => s.history.undo);
  const storeRedo = useStudioStore((s) => s.history.redo);
  const storeSetCurrentTime = useStudioStore((s) => s.setCurrentTime);
  const storeSetPlaying = useStudioStore((s) => s.setPlaying);
  const storeSetLoop = useStudioStore((s) => s.setLoop);
  const storeSetPlaybackRate = useStudioStore((s) => s.setPlaybackRate);
  const storeSetMuted = useStudioStore((s) => s.setMuted);
  const storeSetAssets = useStudioStore((s) => s.setAssets);
  const storeAssets = useStudioStore((s) => s.assets);

  const totalDuration = timelineState?.duration || activeProject?.target_duration || 12.0;

  // Unified Agent Store (shared with CliTerminalDrawer)
  const selectedEngine = useAgentStore((s) => s.selectedEngine);
  const cliAgents = useAgentStore((s) => s.cliAgents);
  const setSelectedEngine = useAgentStore((s) => s.setSelectedEngine);
  const loadCliAgents = useAgentStore((s) => s.loadCliAgents);
  const [stageRevisionKey, setStageRevisionKey] = useState<number>(0);
  const [syncToast, setSyncToast] = useState<{ text: string; prevTimeline?: TimelineProjectState } | null>(null);
  const [isGeneratingAmbient, setIsGeneratingAmbient] = useState<boolean>(false);
  const selectedClip = timelineState?.clips.find((c) => c.id === selectedClipId) || null;

  // FFmpeg-Skill Engine State
  const [leftPanelTab, setLeftPanelTab] = useState<"chat" | "skills">("chat");
  const [showQuickDirectives, setShowQuickDirectives] = useState<boolean>(true);
  const [doctorReport, setDoctorReport] = useState<SkillDoctorReport | null>(null);
  const [isCheckingDoctor, setIsCheckingDoctor] = useState<boolean>(false);
  const [skillLogs, setSkillLogs] = useState<SkillLogEvent[]>([]);
  const [isRunningSkill, setIsRunningSkill] = useState<boolean>(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [lookSheetUrl, setLookSheetUrl] = useState<string | null>(null);
  const [isGeneratingLook, setIsGeneratingLook] = useState<boolean>(false);

  const handleRetryDoctor = useCallback(async () => {
    setIsCheckingDoctor(true);
    try {
      const checkWithTimeout = Promise.race([
        (async () => {
          const online = await checkBackendAvailability(true);
          setIsBackendOnline(online);
          if (online) {
            return await fetchSkillDoctor(true);
          }
          return { ok: false, error: "Local Worker Offline" } as SkillDoctorReport;
        })(),
        new Promise<SkillDoctorReport>((resolve) =>
          setTimeout(() => resolve({ ok: false, error: "Local Worker Offline" }), 4000)
        ),
      ]);
      const rep = await checkWithTimeout;
      setIsBackendOnline(Boolean(rep.ok));
      setDoctorReport(rep);
    } finally {
      setIsCheckingDoctor(false);
    }
  }, []);

  // ── 1. Initial Load & Sync ──
  useEffect(() => {
    let active = true;
    setIsCheckingDoctor(true);
    const timeoutId = setTimeout(() => {
      if (active) {
        setIsBackendOnline(false);
        setDoctorReport((prev) => prev || { ok: false, error: "Local Worker Offline" });
        setIsCheckingDoctor(false);
      }
    }, 4000);

    checkBackendAvailability().then((online) => {
      if (!active) return;
      setIsBackendOnline(online);
      if (online) {
        fetchSkillDoctor()
          .then((rep) => {
            if (active) setDoctorReport(rep);
          })
          .finally(() => {
            clearTimeout(timeoutId);
            if (active) setIsCheckingDoctor(false);
          });
      } else {
        clearTimeout(timeoutId);
        setDoctorReport({ ok: false, error: "Local Worker Offline" });
        setIsCheckingDoctor(false);
      }
    });

    const savedByok = getByokSettings();
    setByokState(savedByok);
    loadCliAgents(Boolean(savedByok.apiKey));
    return () => {
      active = false;
      clearTimeout(timeoutId);
    };
  }, []);

  useEffect(() => {
    if (activeProject) {
      setTitleInput(activeProject.title);
      loadProjectTimeline(activeProject.id, workspaceRevision > 0);
      loadAssetsList();
      loadStoryboardFile();
      fetchChatMessagesRemote(activeProject.id).then((msgs) => {
        if (msgs.length > 0) {
          setAgentMessages(
            msgs.map((m: any) => ({
              id: `db-${m.id}`,
              sender: m.role === "user" ? "user" : "agent",
              text: m.content,
            }))
          );
        }
      });
    }
  }, [activeProject?.id, workspaceRevision]);

  const loadProjectTimeline = async (projectId: string, preferDisk = false) => {
    try {
      const state = preferDisk
        ? await getTimeline(projectId, { preferDisk: true })
        : await getTimeline(projectId);
      if (state && (!state.clips || state.clips.length === 0)) {
        // First-visit / fresh project: seed the playable starter composition.
        storeSetTimeline(createStarterComposition());
        return;
      }
      // Keep the CLI-authored index.html intact until the next real edit.
      skipPersistOnceRef.current = true;
      storeSetTimeline(state);
      if (state.clips && state.clips.length > 0 && !selectedClipId) {
        storeSelectClip(state.clips[0].id);
      }
    } catch (e) {
      console.warn("Could not load timeline state:", e);
    }
  };

  const loadAssetsList = async () => {
    if (!activeProject) return;
    try {
      const list = await listAssets(activeProject.id);
      setAssetsList(list);
      storeSetAssets(list);

      // Auto-heal clips on timeline: resolve sourceUrl from fresh live assets
      const curTimeline = useStudioStore.getState().timeline;
      if (curTimeline && curTimeline.clips && curTimeline.clips.length > 0) {
        let hasChanges = false;
        const healedClips = curTimeline.clips.map((clip) => {
          const matchingUrl = resolveMediaUrl(clip, list);
          if (matchingUrl && clip.sourceUrl !== matchingUrl) {
            hasChanges = true;
            return { ...clip, sourceUrl: matchingUrl };
          }
          return clip;
        });
        if (hasChanges) {
          storeSetTimeline({ ...curTimeline, clips: healedClips }, { recordUndo: false });
        }
      }
    } catch (e) {
      console.warn("Could not load assets:", e);
    }
  };

  const loadStoryboardFile = async () => {
    if (!activeProject) return;
    try {
      const content = await getFile(activeProject.id, "STORYBOARD.md");
      setStoryboardContent(content || "# Storyboard\n\n## Scene 1\nIntro beat...\n");
    } catch (e) {
      console.warn("Could not load STORYBOARD.md:", e);
    }
  };

  // ── 2. Reactive Timeline State Updates & Persistence (via Unified Store) ──
  const handleUpdateTimeline = useCallback(
    (nextTimeline: TimelineProjectState, recordUndo = true) => {
      storeSetTimeline(nextTimeline, { recordUndo });
    },
    [storeSetTimeline]
  );

  // Persist unified timeline state (IndexedDB + backend mirror fallback)
  useEffect(() => {
    if (timelineState && activeProject) {
      if (skipPersistOnceRef.current) {
        // This update came from loading a CLI/authored index.html; do not
        // rewrite the file until the user actually edits the timeline.
        skipPersistOnceRef.current = false;
        return;
      }
      saveTimeline(activeProject.id, timelineState).catch((e) => {
        console.warn("Unified timeline persist failed:", e);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelineState, activeProject?.id]);

  const handleUndo = useCallback(async () => {
    if (isBackendOnline && activeProject) {
      const res = await undoTimelineRemote(activeProject.id);
      if (res.changed && res.timeline) {
        storeSetTimeline(res.timeline, { recordUndo: false });
        return;
      }
    }
    storeUndo();
  }, [storeUndo, isBackendOnline, activeProject, storeSetTimeline]);

  const handleRedo = useCallback(async () => {
    if (isBackendOnline && activeProject) {
      const res = await redoTimelineRemote(activeProject.id);
      if (res.changed && res.timeline) {
        storeSetTimeline(res.timeline, { recordUndo: false });
        return;
      }
    }
    storeRedo();
  }, [storeRedo, isBackendOnline, activeProject, storeSetTimeline]);

  const handleUpdateSelectedClip = (updates: Partial<TimelineClip>) => {
    const { timeline, playback } = useStudioStore.getState();
    const clipId = playback.selectedClipId || selectedClipId;
    if (!timeline || !clipId) return;
    const nextClips = (timeline.clips || []).map((c) => (c.id === clipId ? { ...c, ...updates } : c));
    storeSetTimeline({ ...timeline, clips: nextClips });
  };

  const handleUpdateClipTransform = (updates: Partial<TimelineClip["transform"]>) => {
    if (!selectedClip) return;
    handleUpdateSelectedClip({
      transform: { ...selectedClip.transform, ...updates },
    });
  };  const handleUpdateClipStyle = (updates: Partial<NonNullable<TimelineClip["style"]>>) => {
    if (!selectedClip) return;
    handleUpdateSelectedClip({
      style: { ...(selectedClip.style || {}), ...updates },
    });
  };

  const handleUpdateClipFilters = (
    filter: TimelineClip["filter"],
    adjustments?: TimelineClip["filterAdjustments"]
  ) => {
    if (!selectedClip) return;
    handleUpdateSelectedClip({
      filter,
      filterAdjustments: adjustments ? { ...(selectedClip.filterAdjustments || {}), ...adjustments } : selectedClip.filterAdjustments,
    });
  };

  // ── 3. File Upload & Ingestion (Phase 1) ──
  const handleFilesUpload = async (files: FileList | File[]) => {
    if (!activeProject || !timelineState) return;
    setIsUploadingLocalMedia(true);

    try {
      const fileArray = Array.from(files);
      const newAssets: LocalAssetRecord[] = [];

      for (const file of fileArray) {
        const saved = await saveAsset(activeProject.id, file);
        newAssets.push(saved);
      }

      await loadAssetsList();

      // Step E (Auto-Place on First Upload): If T1 is empty and we have a video
      const t1Clips = timelineState.clips.filter((c) => c.type === "video" && c.trackIndex === 1);
      const firstVideo = newAssets.find((a) => a.has_video !== false);
      const firstAudio = newAssets.find((a) => a.has_video === false && a.has_audio);

      if (t1Clips.length === 0 && firstVideo) {
        const videoClip: TimelineClip = {
          id: `clip-video-${Date.now()}`,
          name: firstVideo.filename,
          type: "video",
          start: 0.0,
          duration: firstVideo.duration || 5.0,
          trimStart: 0,
          trimEnd: 0,
          trackIndex: 1,
          sourceAsset: firstVideo.filename,
          sourceUrl: firstVideo.url,
          transform: { x: 0, y: 0, width: 100, height: 100, scale: 1, rotation: 0, opacity: 1 },
          audio: { volume: 100, muted: false, fadeIn: 0, fadeOut: 0, speed: 1 },
        };

        const updatedTimeline: TimelineProjectState = {
          ...timelineState,
          duration: Math.max(timelineState.duration, firstVideo.duration || 5.0),
          clips: [...timelineState.clips, videoClip],
        };

        await handleUpdateTimeline(updatedTimeline);
        storeSelectClip(videoClip.id);
        storeSetCurrentTime(0.0);
      } else if (firstAudio && !timelineState.clips.some((c) => c.trackIndex === 3)) {
        const audioClip: TimelineClip = {
          id: `clip-audio-${Date.now()}`,
          name: firstAudio.filename,
          type: "audio",
          start: 0.0,
          duration: firstAudio.duration || 10.0,
          trimStart: 0,
          trimEnd: 0,
          trackIndex: 3,
          sourceAsset: firstAudio.filename,
          sourceUrl: firstAudio.url,
          transform: { x: 0, y: 0, width: 100, height: 100, scale: 1, rotation: 0, opacity: 1 },
          audio: { volume: 100, muted: false, fadeIn: 0, fadeOut: 0, speed: 1 },
        };
        const updatedTimeline: TimelineProjectState = {
          ...timelineState,
          duration: Math.max(timelineState.duration, firstAudio.duration || 10.0),
          clips: [...timelineState.clips, audioClip],
        };
        await handleUpdateTimeline(updatedTimeline);
      }
    } catch (e: any) {
      console.error("Upload error:", e);
      notify("error", `Media upload failed: ${e.message}`);
    } finally {
      setIsUploadingLocalMedia(false);
    }
  };

  // ── 4. Drag & Drop Handlers for Center Stage & Workspace ──
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOverStage(true);
  };

  const handleDragLeave = () => {
    setIsDragOverStage(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOverStage(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFilesUpload(e.dataTransfer.files);
    }
  };

  // ── 5. Real-Time Compositor Transport & Playback Loop (Phase 2) ──
  useEffect(() => {
    if (!isPlaying) {
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
      if (t1VideoRef.current && !t1VideoRef.current.paused) t1VideoRef.current.pause();
      if (t2VideoRef.current && !t2VideoRef.current.paused) t2VideoRef.current.pause();
      if (t3AudioRef.current && !t3AudioRef.current.paused) t3AudioRef.current.pause();
      return;
    }

    let lastTime = performance.now();

    const loop = (now: number) => {
      const delta = ((now - lastTime) / 1000) * playbackSpeed;
      lastTime = now;

      storeSetCurrentTime((prev) => {
        const next = prev + delta;
        if (next >= totalDuration) {
          if (isLooping) return 0;
          storeSetPlaying(false);
          return totalDuration;
        }
        return next;
      });

      animationFrameRef.current = requestAnimationFrame(loop);
    };

    animationFrameRef.current = requestAnimationFrame(loop);

    return () => {
      if (animationFrameRef.current) cancelAnimationFrame(animationFrameRef.current);
    };
  }, [isPlaying, isLooping, totalDuration, playbackSpeed]);

  // Synchronize Media Elements with Playhead
  useEffect(() => {
    if (!timelineState) return;

    // Track 1 Video Sync
    const activeT1Clip = timelineState.clips.find(
      (c) => c.trackIndex === 1 && currentTime >= c.start && currentTime < c.start + c.duration
    );
    if (t1VideoRef.current && activeT1Clip && activeT1Clip.type === "video") {
      const clipLocalTime = (currentTime - activeT1Clip.start) * (activeT1Clip.audio?.speed || 1) + (activeT1Clip.trimStart || 0);
      const threshold = isPlaying ? 0.15 : 0.005;
      if (Math.abs(t1VideoRef.current.currentTime - clipLocalTime) > threshold) {
        t1VideoRef.current.currentTime = clipLocalTime;
      }
      if (isPlaying && t1VideoRef.current.paused) {
        t1VideoRef.current.play().catch(() => {});
      } else if (!isPlaying && !t1VideoRef.current.paused) {
        t1VideoRef.current.pause();
      }
    }

    // Track 2 B-Roll Video Sync
    const activeT2Clip = timelineState.clips.find(
      (c) => c.trackIndex === 2 && currentTime >= c.start && currentTime < c.start + c.duration
    );
    if (t2VideoRef.current && activeT2Clip && activeT2Clip.type === "video") {
      const clipLocalTime = (currentTime - activeT2Clip.start) * (activeT2Clip.audio?.speed || 1) + (activeT2Clip.trimStart || 0);
      const threshold = isPlaying ? 0.15 : 0.005;
      if (Math.abs(t2VideoRef.current.currentTime - clipLocalTime) > threshold) {
        t2VideoRef.current.currentTime = clipLocalTime;
      }
      if (isPlaying && t2VideoRef.current.paused) {
        t2VideoRef.current.play().catch(() => {});
      } else if (!isPlaying && !t2VideoRef.current.paused) {
        t2VideoRef.current.pause();
      }
    }

    // Track 3 Audio Sync
    const activeT3Clip = timelineState.clips.find(
      (c) => c.trackIndex === 3 && currentTime >= c.start && currentTime < c.start + c.duration
    );
    if (t3AudioRef.current && activeT3Clip) {
      const clipLocalTime = currentTime - activeT3Clip.start + (activeT3Clip.trimStart || 0);
      const threshold = isPlaying ? 0.18 : 0.01;
      if (Math.abs(t3AudioRef.current.currentTime - clipLocalTime) > threshold) {
        t3AudioRef.current.currentTime = clipLocalTime;
      }
      if (isPlaying && t3AudioRef.current.paused) {
        t3AudioRef.current.play().catch(() => {});
      } else if (!isPlaying && !t3AudioRef.current.paused) {
        t3AudioRef.current.pause();
      }
    }
  }, [currentTime, isPlaying, timelineState]);

  const handleSeek = (time: number) => {
    const clamped = Math.max(0, Math.min(totalDuration, time));
    storeSetCurrentTime(clamped);
  };

  const handleTogglePlay = () => {
    storeSetPlaying(!isPlaying);
  };

  const handleToggleFullscreen = () => {
    const el = stageFullscreenRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  };

  // Keyboard Spacebar Shortcut & Clipboard Media Paste for Studio
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsCommandOpen((open) => !open);
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const isTyping =
        active?.tagName === "INPUT" ||
        active?.tagName === "TEXTAREA" ||
        active?.tagName === "SELECT" ||
        active?.isContentEditable;
      if (isTyping) return;

      if (e.code === "Space") {
        if (active?.tagName === "BUTTON" || active?.tagName === "A") return;
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === "z" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        storeSetCurrentTime((t) => Math.max(0, (t || 0) - 1 / 30));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        storeSetCurrentTime((t) => Math.min(totalDuration, (t || 0) + 1 / 30));
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (
        document.activeElement?.tagName === "INPUT" ||
        document.activeElement?.tagName === "TEXTAREA" ||
        (document.activeElement as HTMLElement)?.isContentEditable
      ) {
        return;
      }
      if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
        e.preventDefault();
        handleFilesUpload(e.clipboardData.files);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("paste", onPaste);
    };
  }, [handleTogglePlay, handleUndo, handleRedo, totalDuration]);

  // ── 6. Stage Drag-to-Position for Layers ──
  useEffect(() => {
    if (!isDraggingClip || !selectedClip || !initialTransform) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!stageViewportRef.current) return;
      const rect = stageViewportRef.current.getBoundingClientRect();
      const deltaXPercent = ((e.clientX - dragStartPos.x) / rect.width) * 100;
      const deltaYPercent = ((e.clientY - dragStartPos.y) / rect.height) * 100;

      let newX = Math.round(initialTransform.x + deltaXPercent);
      let newY = Math.round(initialTransform.y + deltaYPercent);

      // Snap to canvas center
      if (Math.abs(newX) < 2) newX = 0;
      if (Math.abs(newY) < 2) newY = 0;

      handleUpdateClipTransform({ x: newX, y: newY });
    };

    const handleMouseUp = () => {
      setIsDraggingClip(false);
      setInitialTransform(null);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isDraggingClip, selectedClip, initialTransform, dragStartPos]);

  // ── 7. AI Director Execution & Disk <-> Stage Sync ──
  const syncWorkspaceFromDisk = useCallback(
    async (commitHash?: string, prevTl?: TimelineProjectState) => {
      if (!activeProject) return;
      try {
        const base = getApiBase();
        const [compRes] = await Promise.all([
          authFetch(`${base}/api/hyperframes/projects/${activeProject.id}/composition`),
          loadAssetsList(),
        ]);
        if (compRes.ok) {
          const compData = await compRes.json();
          if (compData.timeline && Array.isArray(compData.timeline.clips) && compData.timeline.clips.length > 0) {
            await handleUpdateTimeline(compData.timeline, false);
          }
        }
        setStageRevisionKey((k) => k + 1);
        const shortHash = commitHash ? ` · Commit ${commitHash.slice(0, 7)}` : "";
        setSyncToast({ text: `Synced from workspace${shortHash}`, prevTimeline: prevTl });
        setTimeout(() => setSyncToast(null), 6000);
      } catch (e) {
        console.warn("Workspace sync warning:", e);
      }
    },
    [activeProject]
  );

  const handleGenerateAmbientBed = async () => {
    if (!activeProject || isGeneratingAmbient) return;
    setIsGeneratingAmbient(true);
    try {
      const res = await generateAmbientBedApi(activeProject.id, totalDuration || 12.0);
      await loadAssetsList();
      if (res.timeline) {
        await handleUpdateTimeline(res.timeline, false);
      }
      setStageRevisionKey((k) => k + 1);
      setAgentMessages((prev) => [
        ...prev,
        {
          id: `ambient-${Date.now()}`,
          sender: "agent",
          durationText: "Ambient Synth Bed Ready",
          text: `Generated '${res.asset?.filename}' via FFmpeg and mounted it onto T3 Master Audio.`,
        },
      ]);
    } catch (err) {
      setAgentMessages((prev) => [
        ...prev,
        {
          id: `ambient-err-${Date.now()}`,
          sender: "agent",
          isError: true,
          durationText: "Audio Generation Failed",
          text: err instanceof Error ? err.message : "Could not generate ambient synth bed.",
        },
      ]);
    } finally {
      setIsGeneratingAmbient(false);
    }
  };

  const handleAgentSubmit = async (customPrompt?: string) => {
    const prompt = (customPrompt || agentInput).trim();
    if (!prompt || isAgentBusy || !activeProject || !timelineState) return;

    if (!customPrompt) setAgentInput("");
    setIsAgentBusy(true);

    const userMsg: AgentLogMessage = {
      id: `msg-${Date.now()}`,
      sender: "user",
      text: prompt,
    };
    setAgentMessages((prev) => [...prev, userMsg]);

    try {
      const prevTimeline = timelineState;
      const result = await executeAiDirective(
        activeProject.id,
        prompt,
        timelineState,
        (evt) => {
          if (evt.job_id) setActiveJobId(evt.job_id);
          setSkillLogs((prev) => [...prev, evt]);
          if (evt.event === "workspace_updated") {
            syncWorkspaceFromDisk(evt.commit_hash, prevTimeline);
          }
        },
        selectedClipId,
        selectedEngine
      );

      if (result.source === "needs_asset" && result.needsAsset) {
        setAgentMessages((prev) => [
          ...prev,
          {
            id: `needs-${Date.now()}`,
            sender: "agent",
            durationText: "Media Needed",
            text: result.needsAsset!.message,
            needsAsset: result.needsAsset,
          },
        ]);
        return;
      }

      if (result.source === "error") {
        setAgentMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            sender: "agent",
            isError: true,
            durationText: "Agent Error",
            text: result.errorDetail || result.logMessage,
            suggestedAction: result.suggestedAction,
          },
        ]);
        return;
      }

      await handleUpdateTimeline(result.updatedTimeline, result.source !== "unified_agent" && result.source !== "local_cli");
      if (result.verifiedAsset) {
        await loadAssetsList();
      }
      if (result.commitHash || result.source === "local_cli") {
        setStageRevisionKey((k) => k + 1);
      }
      if (result.contactSheetUrl) {
        const fullSheet = result.contactSheetUrl.startsWith("http")
          ? result.contactSheetUrl
          : `${getApiBase()}${result.contactSheetUrl}`;
        setLookSheetUrl(`${fullSheet}?t=${Date.now()}`);
      }

      const agentReply: AgentLogMessage = {
        id: `reply-${Date.now()}`,
        sender: "agent",
        durationText:
          result.source === "builtin_rule"
            ? "Offline Rule Applied"
            : result.source === "local_cli"
            ? "CLI Agent Applied"
            : "AI Execution Success",
        text: result.logMessage,
        actionsTaken: result.actionsTaken,
        previousTimeline: prevTimeline,
        commitHash: result.commitHash,
      };

      setAgentMessages((prev) => [...prev, agentReply]);
    } catch (e: unknown) {
      console.error("AI Director error:", e);
      const errorMsg: AgentLogMessage = {
        id: `err-${Date.now()}`,
        sender: "agent",
        isError: true,
        durationText: "Execution Error",
        text: e instanceof Error ? e.message : "Failed to execute directive.",
      };
      setAgentMessages((prev) => [...prev, errorMsg]);
    } finally {
      setIsAgentBusy(false);
    }
  };

  // ── 7b. Direct Quick-Action FFmpeg-Skill Pipeline Runner ──
  const handleRunQuickSkill = async (preset: QuickSkillPreset) => {
    if (!activeProject || !timelineState || isRunningSkill) return;
    const targetClip =
      (selectedClip && (selectedClip.type === "video" || selectedClip.type === "audio") && selectedClip.sourceAsset
        ? selectedClip
        : timelineState.clips.find((c) => (c.type === "video" || c.type === "audio") && c.sourceAsset)) || null;

    if (!targetClip?.sourceAsset) return;

    setIsRunningSkill(true);
    setActiveJobId(null);
    setSkillLogs([]);
    const prevTimeline = timelineState;

    try {
      const finalEvt = await runSkillPipelineStream(
        activeProject.id,
        preset.steps,
        targetClip.sourceAsset,
        preset.verifyPlatform,
        (evt) => {
          if (evt.job_id) setActiveJobId(evt.job_id);
          setSkillLogs((prev) => [...prev, evt]);
        }
      );

      if (finalEvt?.event === "pipeline_complete" && finalEvt.output_asset) {
        const nextTimeline = applyVerifiedAssetToTimeline(
          timelineState,
          finalEvt.output_asset,
          targetClip.id,
          preset.label
        );
        await handleUpdateTimeline(nextTimeline);
        await loadAssetsList();

        setAgentMessages((prev) => [
          ...prev,
          {
            id: `skill-${Date.now()}`,
            sender: "agent",
            durationText: "FFmpeg-Skill Verified",
            text: `${preset.label}: ${finalEvt.message}`,
            actionsTaken: [
              {
                type: preset.id,
                description: `Verified output: ${finalEvt.output_file}`,
              },
            ],
            previousTimeline: prevTimeline,
          },
        ]);
      }
    } catch (e: any) {
      setSkillLogs((prev) => [
        ...prev,
        { event: "pipeline_error", error: e?.message || "Skill pipeline failed" },
      ]);
    } finally {
      setIsRunningSkill(false);
      setActiveJobId(null);
    }
  };

  const handleCancelSkill = async () => {
    if (!activeJobId) return;
    await cancelSkillJob(activeJobId);
  };

  const handleGenerateLook = async () => {
    if (!activeProject || !timelineState || isGeneratingLook) return;
    const targetClip =
      (selectedClip && selectedClip.type === "video" && selectedClip.sourceAsset
        ? selectedClip
        : timelineState.clips.find((c) => c.type === "video" && c.sourceAsset)) || null;
    if (!targetClip?.sourceAsset) return;

    setIsGeneratingLook(true);
    try {
      const safe = timelineState.aspectRatio === "9:16" ? "reels" : undefined;
      const res = await generateVisualLook(activeProject.id, targetClip.sourceAsset, "3x2", safe);
      const url = res.sheet_url.startsWith("http") ? res.sheet_url : `${API_BASE}${res.sheet_url}`;
      setLookSheetUrl(`${url}?t=${Date.now()}`);
    } catch (e: any) {
      setSkillLogs((prev) => [
        ...prev,
        { event: "step_error", phase: "verify", tool: "look", error: e?.message || "Contact sheet failed" },
      ]);
    } finally {
      setIsGeneratingLook(false);
    }
  };

  // Test & Save API Key Helper with Dynamic Discovery
  const handleTestAndSaveKey = async () => {
    setIsTestingKey(true);
    setByokStatusText("Testing connection & discovering available models...");
    try {
      const res = await testApiKey(byokSettings);
      setByokStatusText(res.message);
      if (res.ok) {
        const updated: ByokSettings = {
          ...byokSettings,
          model: res.workingModel || byokSettings.model,
          discoveredModels: res.discoveredModels || byokSettings.discoveredModels,
        };
        setByokState(updated);
        saveByokSettings(updated);
        saveBackendSettings({
          [`${updated.provider}_api_key`]: updated.apiKey,
          active_provider: updated.provider,
          active_model: updated.model || "gemini-3.8-flash",
        });
        setTimeout(() => {
          setIsByokModalOpen(false);
          setByokStatusText("");
        }, 1500);
      }
    } catch (e: any) {
      setByokStatusText(`Validation failed: ${e.message}`);
    } finally {
      setIsTestingKey(false);
    }
  };

  // ── 8. Universal Video Export (Phase 6) ──
  const handleStartExport = async () => {
    if (!activeProject || !timelineState) return;
    setIsExporting(true);
    setExportProgress({
      progressPercent: 0,
      currentFrame: 0,
      totalFrames: 0,
      statusText: "Initializing offscreen renderer...",
    });

    try {
      if (exportMode === "browser") {
        const result = await renderTimelineInBrowser(timelineState, {
          resolution: exportResolution,
          onProgress: (p) => setExportProgress(p),
        });

        triggerFileDownload(result.url, `${activeProject.title || "kino-export"}.${result.filename.split(".").pop()}`);
        setExportProgress({
          progressPercent: 100,
          currentFrame: 360,
          totalFrames: 360,
          statusText: "Export Complete! Video downloaded to your computer.",
        });
        setTimeout(() => {
          setIsExportModalOpen(false);
          setIsExporting(false);
        }, 1200);
      } else {
        const renderRes = await authFetch(`${API_BASE}/api/projects/${activeProject.id}/render`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            format: "mp4",
            fps: timelineState.fps || 30,
            quality: exportResolution === "720p" ? "draft" : "standard",
          }),
        });
        if (!renderRes.ok) {
          const errText = await renderRes.text();
          notify("error", errText || "Failed to start HyperFrames render.");
          setIsExporting(false);
          return;
        }
        const renderData = await renderRes.json();
        const jobId = renderData.jobId || renderData.id;
        if (!jobId) {
          notify("error", "Render job ID missing from server response.");
          setIsExporting(false);
          return;
        }

        const progressRes = await authFetch(`${API_BASE}/api/render/${encodeURIComponent(jobId)}/progress`);
        const reader = progressRes.body?.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let completed = false;

        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const chunks = buffer.split("\n\n");
            buffer = chunks.pop() || "";
            for (const chunk of chunks) {
              const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
              if (!dataLine) continue;
              try {
                const evt = JSON.parse(dataLine.slice(5).trim());
                const pct = Number(evt.progress || 0);
                setExportProgress({
                  progressPercent: pct,
                  currentFrame: Math.round(pct * 3),
                  totalFrames: 300,
                  statusText: evt.stage || (evt.status === "complete" ? "Render Complete!" : "Rendering MP4..."),
                });
                if (evt.status === "complete") {
                  completed = true;
                } else if (evt.status === "failed" || evt.status === "cancelled") {
                  throw new Error(evt.error || `Render ${evt.status}`);
                }
              } catch (parseErr: any) {
                if (parseErr?.message?.startsWith("Render ")) throw parseErr;
              }
            }
          }
        }

        if (completed) {
          triggerFileDownload(
            `${API_BASE}/api/render/${encodeURIComponent(jobId)}/download`,
            `${activeProject.title || "kino-export"}.mp4`
          );
          notify("success", "HyperFrames MP4 render complete.");
          setIsExportModalOpen(false);
        }
        setIsExporting(false);
      }
    } catch (e: any) {
      console.error("Export error:", e);
      notify("error", `Export failed: ${e.message}`);
      setIsExporting(false);
    }
  };

  // ── HyperFrames Project Bundle Export (.zip) (Module 5) ──
  const handleExportZipBundle = async () => {
    if (!activeProject || !timelineState) return;
    setIsExporting(true);
    try {
      const zip = new JSZip();
      const indexHtml = serializeTimelineToHtml(timelineState, activeProject.title);
      zip.file("index.html", indexHtml);
      zip.file(
        "meta.json",
        JSON.stringify(
          {
            id: activeProject.id,
            title: activeProject.title,
            target_duration: timelineState.duration,
            duration: timelineState.duration,
            aspect_ratio: timelineState.aspectRatio,
            fps: timelineState.fps,
            width: timelineState.width,
            height: timelineState.height,
          },
          null,
          2
        )
      );
      zip.file("STORYBOARD.md", storyboardContent || "# STORYBOARD\nAuto-generated scene beats.");
      zip.file("SCRIPT.md", "# SCRIPT & TIMED VOICEOVER\n");
      zip.file("frame.md", frameContent || "# BRAND KIT & DESIGN TOKENS\n--primary: #E9A23B\n--font: Inter, 'Playfair Display'");
      zip.file(
        "render.sh",
        `#!/usr/bin/env bash\necho "🎬 Rendering HyperFrames composition locally..."\nnpx hyperframes check --json\nnpx hyperframes render\n`
      );

      const blob = await zip.generateAsync({ type: "blob" });
      triggerFileDownload(URL.createObjectURL(blob), `${activeProject.id}-hyperframes.zip`);
      setIsExportModalOpen(false);
    } catch (err: any) {
      notify("error", `ZIP export failed: ${err.message}`);
    } finally {
      setIsExporting(false);
    }
  };


  // ── 9. Quick Add Presets Helpers (Phase 3) ──
  const handleAddTextPreset = (type: "heading" | "amber" | "subtitle" | "lower_third" | "cta") => {
    if (!timelineState) return;
    const clipId = `text-${Date.now()}`;

    let newClip: TimelineClip;
    if (type === "heading") {
      newClip = {
        id: clipId,
        name: "Main Heading",
        type: "text",
        start: currentTime,
        duration: 3.5,
        trackIndex: 0,
        text: "BRING YOUR STORY TO LIFE",
        transform: { x: 0, y: 0, width: 90, height: 24, scale: 1, rotation: 0, opacity: 1 },
        style: { fontSize: 44, color: "#FFFFFF", fontWeight: 800, fontFamily: "Inter, sans-serif", textAlign: "center" },
        animation: { in: "pop", out: "fade", duration: 0.4 },
      };
    } else if (type === "amber") {
      newClip = {
        id: clipId,
        name: "Amber Serif Caption",
        type: "text",
        start: currentTime,
        duration: 4.0,
        trackIndex: 0,
        text: "Luxury Amber Serif Caption",
        transform: { x: 0, y: 34, width: 85, height: 16, scale: 1, rotation: 0, opacity: 1 },
        style: { fontSize: 32, color: "#E9A23B", fontWeight: 700, fontFamily: "'Playfair Display', serif", textAlign: "center", shadow: "0 0 20px rgba(251, 191, 36, 0.5)" },
        animation: { in: "word-reveal", out: "fade", duration: 0.5 },
      };
    } else if (type === "subtitle") {
      newClip = {
        id: clipId,
        name: "Kinetic Subtitle",
        type: "text",
        start: currentTime,
        duration: 3.5,
        trackIndex: 0,
        text: "Punchy modern subtitle narration",
        transform: { x: 0, y: 36, width: 80, height: 14, scale: 1, rotation: 0, opacity: 1 },
        style: { fontSize: 26, color: "#FFFFFF", backgroundColor: "rgba(0,0,0,0.75)", fontWeight: 600, fontFamily: "Inter, sans-serif", textAlign: "center" },
        animation: { in: "slide-up", out: "fade", duration: 0.3 },
      };
    } else if (type === "lower_third") {
      newClip = {
        id: clipId,
        name: "Lower Third",
        type: "text",
        start: currentTime,
        duration: 4.0,
        trackIndex: 0,
        text: "KINO DIRECTOR — Studio Mode",
        transform: { x: -25, y: 36, width: 45, height: 12, scale: 1, rotation: 0, opacity: 1 },
        style: { fontSize: 20, color: "#E9A23B", backgroundColor: "#161B22", fontWeight: 600, fontFamily: "Inter, sans-serif", textAlign: "left" },
        animation: { in: "slide-up", out: "fade", duration: 0.4 },
      };
    } else {
      newClip = {
        id: clipId,
        name: "CTA Pill",
        type: "text",
        start: currentTime,
        duration: 3.0,
        trackIndex: 0,
        text: "100% FREE · NO KEY NEEDED",
        transform: { x: 0, y: -38, width: 40, height: 10, scale: 1, rotation: 0, opacity: 1 },
        style: { fontSize: 18, color: "#000000", backgroundColor: "#E9A23B", fontWeight: 800, fontFamily: "Inter, sans-serif", textAlign: "center" },
        animation: { in: "pop", out: "fade", duration: 0.3 },
      };
    }

    const nextClips = [...timelineState.clips, newClip];
    handleUpdateTimeline({ ...timelineState, clips: nextClips });
    storeSelectClip(clipId);
  };

  const handleInsertAssetToTimeline = (asset: LocalAssetRecord) => {
    if (!timelineState) return;
    const clipId = `media-${Date.now()}`;
    const isVideo = asset.has_video !== false;

    // Determine target track: T1 if T1 is empty, otherwise T2 for video/image, T3 for audio
    const t1HasClips = timelineState.clips.some((c) => c.trackIndex === 1);
    const targetTrack = !isVideo ? 3 : !t1HasClips ? 1 : 2;

    const newClip: TimelineClip = {
      id: clipId,
      name: asset.filename,
      type: isVideo ? "video" : "audio",
      start: currentTime,
      duration: asset.duration || 4.0,
      trimStart: 0,
      trimEnd: 0,
      trackIndex: targetTrack,
      sourceAsset: asset.filename,
      sourceUrl: asset.url,
      transform: {
        x: targetTrack === 2 ? 20 : 0,
        y: targetTrack === 2 ? -20 : 0,
        width: targetTrack === 2 ? 35 : 100,
        height: targetTrack === 2 ? 35 : 100,
        scale: 1,
        rotation: 0,
        opacity: 1,
      },
      audio: { volume: 100, muted: false, fadeIn: 0, fadeOut: 0, speed: 1 },
    };

    const nextClips = [...timelineState.clips, newClip];
    const newDuration = Math.max(timelineState.duration, currentTime + (asset.duration || 4.0));
    handleUpdateTimeline({ ...timelineState, duration: newDuration, clips: nextClips });
    storeSelectClip(clipId);
    handleSeek(newClip.start);
  };

  const handleDeleteAsset = async (assetIdOrFilename: string) => {
    if (!activeProject) return;
    try {
      await deleteAsset(activeProject.id, assetIdOrFilename);
      await loadAssetsList();
      notify("success", "Asset deleted from the project.");
    } catch (e: any) {
      notify("error", `Could not delete the asset: ${e?.message || "unknown error"}`);
    }
  };

  // Active Clips at current playhead for the Center Stage Compositor
  const activeT1Clip = timelineState?.clips.find(
    (c) => c.trackIndex === 1 && currentTime >= c.start && currentTime < c.start + c.duration
  );
  const activeT2Clips = timelineState?.clips.filter(
    (c) => c.trackIndex === 2 && currentTime >= c.start && currentTime < c.start + c.duration
  ) || [];
  const activeT0Clips = timelineState?.clips.filter(
    (c) => c.trackIndex === 0 && currentTime >= c.start && currentTime < c.start + c.duration
  ) || [];
  const activeT3Clip = timelineState?.clips.find(
    (c) => c.trackIndex === 3 && currentTime >= c.start && currentTime < c.start + c.duration
  );

  // Track lock & visibility status helpers
  const getTrack = (idx: number) => timelineState?.tracks?.find((t) => t.index === idx);
  const t0Hidden = getTrack(0)?.hidden;
  const t1Hidden = getTrack(1)?.hidden;
  const t2Hidden = getTrack(2)?.hidden;
  const t3Muted = getTrack(3)?.muted;

  // Aspect ratio helper
  const aspectRatio = timelineState?.aspectRatio || "16:9";
  const isVertical = aspectRatio === "9:16";
  const isSquare = aspectRatio === "1:1";

  if (isLoadingProject) {
    return (
      <div className="flex h-screen w-full flex-col overflow-hidden bg-paper text-ink">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-rule bg-paper-2 px-3">
          <button onClick={onGoHome} className="ui-icon-btn -ml-1" aria-label="Back to productions">
            <ChevronLeft size={16} />
          </button>
          <BrandLogo compact />
          <div className="ui-skeleton h-3 w-40" />
        </header>
        <div className="flex min-h-0 flex-1 gap-3 overflow-hidden px-3 pt-3">
          <div className="ui-skeleton w-11 shrink-0 rounded-lg" />
          <div className="ui-skeleton hidden w-[clamp(260px,24vw,332px)] shrink-0 rounded-lg md:block" />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="ui-skeleton min-h-0 flex-1 rounded-lg" />
            <div className="ui-skeleton h-24 shrink-0 rounded-lg" />
          </div>
          <div className="ui-skeleton hidden w-[clamp(272px,23vw,320px)] shrink-0 rounded-lg xl:block" />
        </div>
        <div className="px-3 pb-3 pt-2">
          <div className="ui-skeleton h-[clamp(240px,34vh,360px)] rounded-lg" />
        </div>
      </div>
    );
  }

  if (!activeProject) {
    return (
      <div className="flex h-screen w-full flex-col overflow-hidden bg-paper text-ink">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-rule bg-paper-2 px-3">
          <button onClick={onGoHome} className="ui-icon-btn -ml-1" aria-label="Back to productions">
            <ChevronLeft size={16} />
          </button>
          <BrandLogo compact />
        </header>
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <div className="ui-empty max-w-md">
            <HairlineFigure kind="riffle" label="No production selected" showCaption={false} />
            <div>
              <h1 className="ui-empty-title">No production open</h1>
              <p className="ui-empty-copy mt-1">
                Choose a production from the dashboard, or create a new one to open the editing stage.
              </p>
            </div>
            {onGoHome && (
              <button type="button" onClick={onGoHome} className="btn-primary">
                <HomeIcon size={13} />
                Back to productions
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const commandActions: CommandAction[] = [
    {
      id: "export",
      label: "Export production",
      group: "Deliver",
      hint: "⇧E",
      icon: <Upload size={14} />,
      keywords: "render download video zip",
      run: () => setIsExportModalOpen(true),
    },
    {
      id: "timeline",
      label: isTimelineExpanded ? "Hide multitrack timeline" : "Show multitrack timeline",
      group: "View",
      icon: <Sliders size={14} />,
      keywords: "tracks editor bottom",
      run: () => setIsTimelineExpanded((open) => !open),
    },
    {
      id: "ai-panel",
      label: isLeftCollapsed ? "Show AI director" : "Hide AI director",
      group: "View",
      icon: <Sparkles size={14} />,
      keywords: "assistant chat panel",
      run: () => setIsLeftCollapsed((open) => !open),
    },
    {
      id: "inspector",
      label: isRightCollapsed ? "Show inspector" : "Hide inspector",
      group: "View",
      icon: <Sliders size={14} />,
      keywords: "properties builder right",
      run: () => setIsRightCollapsed((open) => !open),
    },
    {
      id: "keys",
      label: "AI provider keys",
      group: "Configure",
      icon: <Key size={14} />,
      keywords: "byok gemini openai anthropic api",
      run: () => setIsByokModalOpen(true),
    },
    {
      id: "checkpoints",
      label: "Project checkpoints",
      group: "Configure",
      icon: <History size={14} />,
      keywords: "history snapshot restore version",
      run: () => setIsCheckpointModalOpen(true),
    },
    {
      id: "brand",
      label: "Brand kit",
      group: "Configure",
      icon: <Palette size={14} />,
      keywords: "colors type frame tokens",
      run: () => setIsBrandKitOpen(true),
    },
    {
      id: "doctor",
      label: "System doctor",
      group: "Configure",
      icon: <Cpu size={14} />,
      keywords: "engine toolchain ffmpeg node agents",
      run: () => setIsSettingsOpen(true),
    },
    {
      id: "lint",
      label: "Run contract check",
      group: "Configure",
      icon: <ShieldCheck size={14} />,
      keywords: "hyperframes lint validate errors",
      run: () => setIsLintModalOpen(true),
    },
    ...(onOpenTerminal
      ? [
          {
            id: "terminal",
            label: "Open host CLI",
            group: "Configure",
            icon: <Terminal size={14} />,
            keywords: "terminal shell agent plans",
            run: onOpenTerminal,
          },
        ]
      : []),
    {
      id: "undo",
      label: "Undo last edit",
      group: "Edit",
      hint: "⌘Z",
      icon: <RotateCcw size={14} />,
      keywords: "history revert",
      run: handleUndo,
    },
    {
      id: "redo",
      label: "Redo edit",
      group: "Edit",
      hint: "⇧⌘Z",
      icon: <RotateCw size={14} />,
      keywords: "history forward",
      run: handleRedo,
    },
    ...(onGoHome
      ? [
          {
            id: "home",
            label: "Back to productions",
            group: "Navigate",
            icon: <HomeIcon size={14} />,
            keywords: "home projects dashboard",
            run: onGoHome,
          },
        ]
      : []),
  ];

  return (
    <div
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`flex h-screen w-full select-none flex-col overflow-hidden bg-paper text-ink ${
        isDragOverStage ? "ring-2 ring-inset ring-accent" : ""
      }`}
    >
      {/* Hidden Universal File Upload Input */}
      <input
        ref={fileUploadInputRef}
        type="file"
        multiple
        accept="video/*,audio/*,image/*,.mp4,.mov,.webm,.mp3,.wav,.png,.jpg,.jpeg"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleFilesUpload(e.target.files);
          }
        }}
      />

      {/* ── Top bar: identity, project, deliver ── */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-rule bg-paper-2 px-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            onClick={onGoHome}
            className="ui-icon-btn -ml-1 shrink-0"
            aria-label="Back to productions"
            title="Back to productions"
          >
            <ChevronLeft size={16} />
          </button>

          <span className="hidden shrink-0 sm:block">
            <BrandLogo compact />
          </span>

          <span className="hidden h-4 w-px shrink-0 bg-rule sm:block" />

          {isEditingTitle ? (
            <input
              type="text"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              onBlur={async () => {
                setIsEditingTitle(false);
                if (onUpdateProjectTitle && titleInput.trim() && titleInput !== activeProject?.title) {
                  await onUpdateProjectTitle(titleInput.trim());
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  (e.target as HTMLInputElement).blur();
                }
                if (e.key === "Escape") {
                  setTitleInput(activeProject?.title || "Untitled");
                  setIsEditingTitle(false);
                }
              }}
              autoFocus
              aria-label="Production title"
              className="ui-input h-7 w-[min(36vw,320px)] px-2 text-[12px] font-semibold"
            />
          ) : (
            <button
              type="button"
              onClick={() => setIsEditingTitle(true)}
              className="group flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-paper-3"
              title="Rename production"
            >
              <span className="max-w-[min(38vw,360px)] truncate text-[13px] font-semibold tracking-[-0.01em] text-ink">
                {titleInput || "Untitled"}
              </span>
              <Pencil size={11} className="shrink-0 text-faint transition-colors group-hover:text-muted" />
            </button>
          )}

          <span className="ui-chip hidden shrink-0 tabular-nums md:inline-flex">
            {aspectRatio} · 30 FPS
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span
            className={`ui-status hidden 2xl:inline-flex ${
              isBackendOnline ? "text-success" : "text-muted"
            }`}
            title={isBackendOnline ? "Local CLI engine connected" : "Running on browser rules"}
          >
            <span className={`ui-status-dot ${isBackendOnline ? "is-live" : ""}`} />
            {isBackendOnline ? "Engine online" : "Browser mode"}
          </span>

          {onOpenTerminal && (
            <button
              onClick={onOpenTerminal}
              className="btn-secondary px-2.5"
              title="Open host CLI and autonomous plans"
            >
              <Terminal size={13} />
              <span className="hidden xl:inline">Host CLI</span>
            </button>
          )}

          <button
            onClick={() => setIsByokModalOpen(true)}
            className="btn-secondary px-2.5"
            title="Configure AI provider keys"
          >
            <Key size={13} />
            <span className="hidden xl:inline">{byokSettings.apiKey ? "Keys active" : "AI keys"}</span>
          </button>

          <button
            onClick={() => setIsCheckpointModalOpen(true)}
            className="btn-secondary hidden px-2.5 md:inline-flex"
            title="Project checkpoints"
          >
            <History size={13} />
            <span className="hidden xl:inline">Checkpoints</span>
          </button>

          <button
            onClick={() => setIsExportModalOpen(true)}
            className="btn-primary ml-0.5"
            title="Export production"
          >
            <Upload size={13} />
            <span className="hidden sm:inline">Export</span>
          </button>
        </div>
      </header>

      {/* ── Main workspace: rail + three panels ── */}
      <div className="flex min-h-0 flex-1 gap-3 overflow-hidden px-3 pt-3">
        {/* Slim navigation rail */}
        <aside className="flex w-11 shrink-0 flex-col items-center justify-between rounded-lg border border-rule bg-paper-2 py-2">
          <div className="flex flex-col items-center gap-1">
            <button
              onClick={() => onGoHome && onGoHome()}
              className="ui-icon-btn"
              title="Productions"
              aria-label="Productions"
            >
              <HomeIcon size={15} />
            </button>
            <button
              onClick={() => setIsLeftCollapsed(!isLeftCollapsed)}
              className={`ui-icon-btn hidden md:inline-flex ${!isLeftCollapsed ? "is-active" : ""}`}
              title={isLeftCollapsed ? "Show AI director" : "Hide AI director"}
              aria-label={isLeftCollapsed ? "Show AI director" : "Hide AI director"}
              aria-pressed={!isLeftCollapsed}
            >
              <Sparkles size={15} />
            </button>
            {onOpenTerminal && (
              <button
                onClick={onOpenTerminal}
                className="ui-icon-btn"
                title="Host terminal"
                aria-label="Host terminal"
              >
                <Terminal size={15} />
              </button>
            )}
          </div>

          <div className="flex flex-col items-center gap-1">
            <button
              onClick={() => setIsBrandKitOpen(true)}
              className="ui-icon-btn"
              title="Brand kit"
              aria-label="Brand kit"
            >
              <Palette size={15} />
            </button>
            <button
              onClick={() => setIsSettingsOpen(true)}
              className="ui-icon-btn"
              title="System doctor"
              aria-label="System doctor"
            >
              <Settings size={15} />
            </button>
          </div>
        </aside>

        {/* ── Workspace: AI director · stage · inspector ── */}
        <div className="flex min-w-0 flex-1 gap-3 overflow-hidden">
          {/* A. AI director panel */}
          {!isLeftCollapsed && (
            <div className="hidden w-[clamp(260px,24vw,332px)] shrink-0 flex-col justify-between overflow-hidden rounded-lg border border-rule bg-paper-2 md:flex">
              {/* Header: agent selector + tabs */}
              <div className="shrink-0 space-y-2 border-b border-rule bg-paper-2 px-2.5 pb-2 pt-2.5">
                <div className="flex items-center justify-between gap-2">
                  <AgentSelectorDropdown
                    selectedEngine={selectedEngine}
                    cliAgents={cliAgents}
                    hasApiKey={Boolean(byokSettings.apiKey)}
                    onSelectEngine={(eng) => {
                      setSelectedEngine(eng);
                      if (eng.startsWith("api:")) {
                        setSelectedAgent(eng.slice(4));
                      } else if (eng === "rules") {
                        setSelectedAgent("rules");
                      } else if (eng.startsWith("cli:")) {
                        setSelectedAgent("local_cli");
                      }
                    }}
                    onOpenSettings={() => setIsByokModalOpen(true)}
                  />

                  <button
                    onClick={() => setIsLeftCollapsed(true)}
                    className="ui-icon-btn h-7 w-7 shrink-0"
                    title="Hide AI panel"
                    aria-label="Hide AI panel"
                  >
                    <ChevronLeft size={14} />
                  </button>
                </div>

                <div className="ui-seg flex w-full" role="tablist" aria-label="Director panel">
                  <button
                    role="tab"
                    aria-selected={leftPanelTab === "chat"}
                    onClick={() => setLeftPanelTab("chat")}
                    className="ui-seg-item flex flex-1 items-center justify-center gap-1.5"
                  >
                    <Sparkles size={11} />
                    Director
                  </button>
                  <button
                    role="tab"
                    aria-selected={leftPanelTab === "skills"}
                    onClick={() => setLeftPanelTab("skills")}
                    className="ui-seg-item flex flex-1 items-center justify-center gap-1.5"
                  >
                    <Cpu size={11} />
                    Skills
                  </button>
                </div>
              </div>

              {leftPanelTab === "skills" ? (
                <div className="flex-1 p-3 overflow-y-auto">
                  <AgenticSkillsPanel
                    isBackendOnline={isBackendOnline}
                    doctorReport={doctorReport}
                    isCheckingDoctor={isCheckingDoctor}
                    isRunningSkill={isRunningSkill}
                    activeJobId={activeJobId}
                    skillLogs={skillLogs}
                    hasSourceAsset={Boolean(
                      timelineState?.clips.some((c) => (c.type === "video" || c.type === "audio") && c.sourceAsset)
                    )}
                    lookSheetUrl={lookSheetUrl}
                    isGeneratingLook={isGeneratingLook}
                    onRunQuickSkill={handleRunQuickSkill}
                    onGenerateLook={handleGenerateLook}
                    onRetryDoctor={handleRetryDoctor}
                    onCancelSkill={handleCancelSkill}
                    onClearLogs={() => setSkillLogs([])}
                  />
                </div>
              ) : (
                <>
                  {/* Tab 1: Full-Height Chat Log + Collapsible 4-Chip Quick Actions */}
                  <div className="flex-1 p-3 overflow-y-auto space-y-2.5">
                    <div className="bg-paper-3 border border-rule rounded-md p-2 space-y-1.5">
                      <button
                        type="button"
                        onClick={() => setShowQuickDirectives((v) => !v)}
                        className="w-full flex items-center justify-between text-[10px] font-mono text-muted hover:text-ink font-medium px-1"
                      >
                        <span>Quick Actions</span>
                        <ChevronDown
                          size={12}
                          className={`transition-transform ${showQuickDirectives ? "rotate-180" : ""}`}
                        />
                      </button>
                      {showQuickDirectives && (
                        <div className="grid grid-cols-2 gap-1.5 pt-1">
                          <button
                            onClick={() => handleAgentSubmit("Split video into 2.5s pacing cuts with dynamic rhythm.")}
                            className="text-left text-[11px] px-2 py-1.5 rounded-lg bg-paper-3 hover:bg-paper-4 text-ink border border-rule transition-colors"
                          >
                            Auto-Split 2.5s
                          </button>
                          <button
                            onClick={() => handleAgentSubmit("Add Amber Serif Glow Captions across the reel.")}
                            className="text-left text-[11px] px-2 py-1.5 rounded-lg bg-paper-3 hover:bg-paper-4 text-ink border border-rule transition-colors"
                          >
                            Amber Captions
                          </button>
                          <button
                            onClick={() => handleAgentSubmit("Snap video cuts to musical audio beat transients.")}
                            className="text-left text-[11px] px-2 py-1.5 rounded-lg bg-paper-3 hover:bg-paper-4 text-ink border border-rule transition-colors"
                          >
                            Snap to Beats
                          </button>
                          <button
                            onClick={() => handleAgentSubmit("Format composition to 9:16 vertical TikTok/Reels.")}
                            className="text-left text-[11px] px-2 py-1.5 rounded-lg bg-paper-3 hover:bg-paper-4 text-ink border border-rule transition-colors"
                          >
                            9:16 Vertical
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Message log */}
                    {agentMessages.map((msg) => (
                      <div key={msg.id} className="space-y-1.5">
                        {msg.sender === "system" && (
                          <div className="px-1 py-1 text-center text-[10px] text-faint">
                            {msg.text}
                          </div>
                        )}
                        {msg.sender === "agent" && (
                          <div
                            className={`space-y-2 rounded-md border p-2.5 ${
                              msg.isError
                                ? "border-red-500/40 bg-red-500/10"
                                : "border-rule bg-paper-3"
                            }`}
                          >
                            <div className={`text-[10px] font-medium ${msg.isError ? "text-red-400" : "text-accent"}`}>
                              {msg.durationText || "Director"}
                            </div>
                            <p className="text-[11.5px] leading-5 text-ink-2">{msg.text}</p>

                            {msg.needsAsset && (
                              <div className="flex flex-col gap-1.5 pt-1 border-t border-rule">
                                <button
                                  type="button"
                                  onClick={() => fileUploadInputRef.current?.click()}
                                  className="w-full text-left text-[11px] px-2.5 py-1.5 rounded bg-[#101318] hover:bg-[#1C222B] border border-rule text-ink transition-colors"
                                >
                                  Import Audio File
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBuilderTab("media");
                                    setIsRightCollapsed(false);
                                  }}
                                  className="w-full text-left text-[11px] px-2.5 py-1.5 rounded bg-[#101318] hover:bg-[#1C222B] border border-rule text-ink transition-colors"
                                >
                                  Import Audio from URL (yt-dlp)
                                </button>
                                <button
                                  type="button"
                                  disabled={isGeneratingAmbient}
                                  onClick={handleGenerateAmbientBed}
                                  className="w-full text-left text-[11px] px-2.5 py-1.5 rounded bg-[#10B981]/15 hover:bg-[#10B981]/25 border border-[#10B981]/40 text-[#10B981] font-medium transition-colors disabled:opacity-50"
                                >
                                  {isGeneratingAmbient ? "Generating Ambient Synth Bed..." : "Generate Clean Ambient Synth Bed (FFmpeg)"}
                                </button>
                              </div>
                            )}

                            {msg.isError && (
                              <div className="flex items-center gap-1.5 pt-1 border-t border-red-500/20">
                                {msg.suggestedAction === "open_settings" ? (
                                  <button
                                    type="button"
                                    onClick={() => setIsByokModalOpen(true)}
                                    className="text-[10px] px-2 py-1 rounded bg-[#101318] border border-rule text-ink hover:border-rule-2"
                                  >
                                    Open AI Keys
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setLeftPanelTab("skills")}
                                    className="text-[10px] px-2 py-1 rounded bg-[#101318] border border-rule text-ink hover:border-rule-2"
                                  >
                                    Check Skills / Switch Agent
                                  </button>
                                )}
                              </div>
                            )}

                            {msg.actionsTaken && msg.actionsTaken.length > 0 && (
                              <div className="space-y-1 border-t border-rule pt-1.5">
                                {msg.actionsTaken.map((act, idx) => (
                                  <div key={idx} className="flex items-start gap-1.5 text-[10px] leading-4 text-muted">
                                    <Check size={10} className="mt-0.5 shrink-0 text-success" />
                                    <span className="min-w-0 break-words">{act.description}</span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {msg.previousTimeline && (
                              <button
                                onClick={() => handleUpdateTimeline(msg.previousTimeline!)}
                                className="btn-ghost h-6 gap-1 px-1.5 text-[10px]"
                                title="Revert the timeline to its state before this edit"
                              >
                                <RotateCcw size={10} />
                                Revert edit
                              </button>
                            )}
                          </div>
                        )}
                        {msg.sender === "user" && (
                          <div className="ml-4 rounded-md border border-accent-line bg-accent-soft px-2.5 py-2 text-[11px] leading-5 text-ink-2">
                            {msg.text}
                          </div>
                        )}
                      </div>
                    ))}

                    {isAgentBusy && (
                      <div className="flex items-center gap-2 rounded-md border border-rule bg-paper-3 px-2.5 py-2 text-[11px] text-muted">
                        <RefreshCw size={12} className="animate-spin text-accent" />
                        Applying changes…
                      </div>
                    )}
                  </div>

                  {/* Composer */}
                  <div className="shrink-0 border-t border-rule bg-paper-2 p-2.5">
                    <div className="space-y-1.5 rounded-md border border-rule bg-paper-3 p-2 transition-colors focus-within:border-accent-line">
                      <textarea
                        value={agentInput}
                        onChange={(e) => setAgentInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            handleAgentSubmit();
                          }
                        }}
                        aria-label="Message the AI director"
                        placeholder="Ask the director to cut, restyle, or retitle…"
                        rows={2}
                        className="w-full resize-none bg-transparent text-[11.5px] leading-5 text-ink outline-none placeholder:text-faint"
                      />
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            onClick={() => fileUploadInputRef.current?.click()}
                            className="ui-icon-btn h-6 w-6"
                            title="Upload local media"
                            aria-label="Upload local media"
                          >
                            <Plus size={12} />
                          </button>
                          <button
                            onClick={() => setIsByokModalOpen(true)}
                            className="ui-chip h-6 transition-colors hover:border-rule-2 hover:text-ink"
                            title="Configure AI provider keys"
                          >
                            <Key size={9} />
                            {getEngineDisplayBadge(selectedEngine, cliAgents, Boolean(byokSettings.apiKey)).label}
                          </button>
                        </div>

                        <button
                          onClick={() => handleAgentSubmit()}
                          disabled={isAgentBusy || !agentInput.trim()}
                          aria-label="Send message"
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent text-accent-ink transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-30"
                        >
                          <ArrowUp size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
              </>
              )}
            </div>
          )}

          {/* B. Center panel: stage and transport */}
          <div className="relative flex min-w-0 flex-1 flex-col justify-between overflow-hidden rounded-lg border border-rule bg-paper-2">
            {syncToast && (
              <div className="absolute right-3 top-11 z-40 flex items-center gap-2 rounded-md border border-[#10B981]/40 bg-[#101318]/95 px-2.5 py-1.5 text-[11px] text-[#F3F4F6] shadow-xl">
                <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                <span>{syncToast.text}</span>
                {syncToast.prevTimeline && (
                  <button
                    type="button"
                    onClick={() => {
                      handleUpdateTimeline(syncToast.prevTimeline!, false);
                      setSyncToast(null);
                    }}
                    className="ml-1 rounded border border-white/[0.12] px-1.5 py-0.5 text-[10px] text-[#9CA3AF] hover:text-[#F3F4F6]"
                  >
                    Revert
                  </button>
                )}
              </div>
            )}
            {/* Stage toolbar */}
            <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rule bg-paper-2 px-2.5 py-1.5">
              <div className="flex min-w-0 items-center gap-1.5">
                {isLeftCollapsed && (
                  <button
                    onClick={() => setIsLeftCollapsed(false)}
                    className="btn-secondary hidden px-2 md:inline-flex"
                    title="Show AI director"
                  >
                    <Sparkles size={12} />
                    <span className="hidden lg:inline">Director</span>
                  </button>
                )}

                <div className="flex items-center gap-0.5">
                  <button
                    onClick={handleUndo}
                    disabled={undoStack.length === 0}
                    className="ui-icon-btn h-7 w-7"
                    title="Undo (⌘Z)"
                    aria-label="Undo"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    onClick={handleRedo}
                    disabled={redoStack.length === 0}
                    className="ui-icon-btn h-7 w-7"
                    title="Redo (⇧⌘Z)"
                    aria-label="Redo"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>

                <div className="ui-seg ml-1" role="tablist" aria-label="Center panel">
                  <button
                    onClick={() => setCenterTab("main")}
                    aria-selected={centerTab === "main"}
                    role="tab"
                    className="ui-seg-item"
                  >
                    Stage
                  </button>
                  <button
                    onClick={() => setCenterTab("storyboard")}
                    aria-selected={centerTab === "storyboard"}
                    role="tab"
                    className="ui-seg-item"
                  >
                    Storyboard
                  </button>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <div className="flex items-center gap-1 rounded-md border border-rule bg-paper-3 px-2 py-0.5 text-ink-2">
                  <ZoomIn size={12} className="text-faint" />
                  <select
                    value={stageZoom}
                    onChange={(e) => setStageZoom(e.target.value as any)}
                    aria-label="Stage zoom"
                    className="cursor-pointer bg-transparent text-[11px] outline-none"
                  >
                    <option value="fit" className="bg-paper-2">Fit</option>
                    <option value="50%" className="bg-paper-2">50%</option>
                    <option value="100%" className="bg-paper-2">100%</option>
                    <option value="125%" className="bg-paper-2">125%</option>
                  </select>
                </div>

                {isBackendOnline && (
                  <div className="hidden md:flex items-center rounded border border-rule-1 bg-paper-2 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setPreviewMode("nle")}
                      className={`rounded px-2 py-0.5 transition-colors ${
                        previewMode === "nle" ? "bg-paper-3 text-ink-0" : "text-ink-2 hover:text-ink-0"
                      }`}
                    >
                      NLE
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewRevision((r) => r + 1);
                        setPreviewMode("hyperframes");
                      }}
                      className={`rounded px-2 py-0.5 transition-colors ${
                        previewMode === "hyperframes" ? "bg-paper-3 text-ink-0" : "text-ink-2 hover:text-ink-0"
                      }`}
                    >
                      HyperFrames
                    </button>
                  </div>
                )}

                <button
                  onClick={() => setIsRightCollapsed(!isRightCollapsed)}
                  className="ui-icon-btn h-7 w-7"
                  title={isRightCollapsed ? "Show inspector" : "Hide inspector"}
                  aria-label={isRightCollapsed ? "Show inspector" : "Hide inspector"}
                  aria-pressed={!isRightCollapsed}
                >
                  <ChevronRight size={14} className={isRightCollapsed ? "rotate-180" : ""} />
                </button>
              </div>
            </div>

            {/* ── Real-Time Multi-Layer Stage Viewport ── */}
            <div
              ref={(el) => {
                stageViewportRef.current = el;
                stageFullscreenRef.current = el;
              }}
              className="stage-grid relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3"
            >
              {centerTab === "main" ? (
                <div
                  style={{
                    aspectRatio: isVertical ? "9/16" : isSquare ? "1/1" : "16/9",
                    height: isVertical ? (stageZoom === "fit" ? "100%" : stageZoom) : "auto",
                    width: isVertical ? "auto" : (stageZoom === "fit" ? "100%" : stageZoom),
                    maxHeight: "100%",
                    maxWidth: "100%",
                    background:
                      timelineState?.background?.type === "gradient"
                        ? timelineState.background.value
                        : timelineState?.background?.value || "#000000",
                  }}
                  className="relative rounded-md overflow-hidden border border-rule-2 bg-black shadow-[0_18px_40px_-24px_rgba(0,0,0,0.9)] flex items-center justify-center select-none"
                  onClick={() => storeSelectClip(null)}
                >
                  {/* Phone Notch indicator for 9:16 Vertical format */}
                  {isVertical && (
                    <div className="absolute top-2 left-1/2 -translate-x-1/2 w-12 h-1 bg-rule-3 rounded-full z-40 pointer-events-none" />
                  )}

                  {previewMode === "hyperframes" && isBackendOnline && activeProject ? (
                    <iframe
                      key={`${activeProject.id}-${previewRevision}`}
                      src={`${API_BASE}/api/projects/${encodeURIComponent(activeProject.id)}/preview/index.html?rev=${previewRevision}`}
                      title="HyperFrames Live Preview"
                      className="w-full h-full border-0 bg-black"
                      sandbox="allow-scripts allow-same-origin"
                    />
                  ) : (
                  <>
                  {/* ── LAYER 1: TRACK 1 (PRIMARY VIDEO / A-ROLL) ── */}
                  {!t1Hidden && activeT1Clip && (activeT1Clip.sourceUrl || resolveMediaUrl(activeT1Clip, assetsList)) && (
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        transform: `translate(${activeT1Clip.transform.x}%, ${activeT1Clip.transform.y}%) scale(${activeT1Clip.transform.scale}) rotate(${activeT1Clip.transform.rotation}deg)`,
                        opacity: activeT1Clip.transform.opacity,
                        filter: `${
                          activeT1Clip.filter === "bw"
                            ? "grayscale(100%)"
                            : activeT1Clip.filter === "vintage"
                            ? "sepia(45%) contrast(110%)"
                            : activeT1Clip.filter === "glow"
                            ? "drop-shadow(0 0 20px rgba(233,162,59,0.55))"
                            : activeT1Clip.filter === "contrast"
                            ? "contrast(140%)"
                            : activeT1Clip.filter === "teal"
                            ? "hue-rotate(150deg)"
                            : activeT1Clip.filter === "cinematic"
                            ? "contrast(115%) saturate(110%) brightness(102%)"
                            : activeT1Clip.filter === "warm"
                            ? "sepia(28%) saturate(135%) contrast(105%) brightness(98%)"
                            : "none"
                        } brightness(${activeT1Clip.filterAdjustments?.brightness ?? 100}%) contrast(${
                          activeT1Clip.filterAdjustments?.contrast ?? 100
                        }%) saturate(${activeT1Clip.filterAdjustments?.saturation ?? 100}%) blur(${
                          activeT1Clip.filterAdjustments?.blur ?? 0
                        }px)`,
                      }}
                      className="w-full h-full flex items-center justify-center overflow-hidden z-10"
                      onClick={(e) => {
                        e.stopPropagation();
                        storeSelectClip(activeT1Clip.id);
                      }}
                    >
                      {activeT1Clip.type === "video" ? (
                        <video
                          ref={t1VideoRef}
                          src={resolveMediaUrl(activeT1Clip, assetsList)}
                          playsInline
                          muted={isMuted || t1Hidden || activeT1Clip.audio?.muted}
                          className="w-full h-full object-cover block"
                        />
                      ) : (
                        <img
                          src={resolveMediaUrl(activeT1Clip, assetsList)}
                          alt={activeT1Clip.name}
                          className="w-full h-full object-cover block"
                        />
                      )}
                    </div>
                  )}

                  {/* ── LAYER 2: TRACK 2 (B-ROLL & PIP OVERLAYS) ── */}
                  {!t2Hidden &&
                    activeT2Clips.map((clip) => {
                      const clipUrl = resolveMediaUrl(clip, assetsList);
                      if (!clipUrl) return null;
                      return (
                        <div
                          key={clip.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            storeSelectClip(clip.id);
                          }}
                          style={{
                            position: "absolute",
                            left: `${50 + clip.transform.x}%`,
                            top: `${50 + clip.transform.y}%`,
                            width: `${clip.transform.width}%`,
                            height: `${clip.transform.height}%`,
                            transform: `translate(-50%, -50%) scale(${clip.transform.scale}) rotate(${clip.transform.rotation}deg)`,
                            opacity: clip.transform.opacity,
                          }}
                          className="rounded-md overflow-hidden shadow-[0_18px_40px_-24px_rgba(0,0,0,0.9)] z-20 cursor-move border border-rule-2"
                        >
                          {clip.type === "video" ? (
                            <video
                              ref={t2VideoRef}
                              src={clipUrl}
                              playsInline
                              muted={isMuted || t2Hidden || clip.audio?.muted}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <img
                              src={clipUrl}
                              alt={clip.name}
                              className="w-full h-full object-cover"
                            />
                          )}
                        </div>
                      );
                    })}

                  {/* ── LAYER 0: TRACK 0 (OVERLAYS, TEXT & CAPTIONS) ── */}
                  {!t0Hidden &&
                    activeT0Clips.map((clip) => {
                      const isSelected = selectedClipId === clip.id;
                      return (
                        <div
                          key={clip.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            storeSelectClip(clip.id);
                          }}
                          onMouseDown={(e) => {
                            if (isSelected) {
                              setIsDraggingClip(true);
                              setDragStartPos({ x: e.clientX, y: e.clientY });
                              setInitialTransform({ x: clip.transform.x, y: clip.transform.y });
                            }
                          }}
                          style={{
                            position: "absolute",
                            left: `${50 + clip.transform.x}%`,
                            top: `${50 + clip.transform.y}%`,
                            width: `${clip.transform.width}%`,
                            transform: `translate(-50%, -50%) scale(${clip.transform.scale}) rotate(${clip.transform.rotation}deg)`,
                            opacity: clip.transform.opacity,
                          }}
                          className={`z-30 p-2 rounded-md transition-colors cursor-move flex items-center justify-center ${
                            isSelected
                              ? "border-2 border-accent "
                              : "hover:border border-rule-2"
                          }`}
                        >
                          {/* Selected Bounding Box Rotation & Resize Handles */}
                          {isSelected && (
                            <>
                              <div
                                onMouseDown={(e) => {
                                  e.stopPropagation();
                                  const initialRot = clip.transform.rotation;
                                  const startX = e.clientX;
                                  const onMove = (me: MouseEvent) => {
                                    const delta = (me.clientX - startX) * 0.5;
                                    handleUpdateClipTransform({ rotation: Math.round(initialRot + delta) });
                                  };
                                  const onUp = () => {
                                    window.removeEventListener("mousemove", onMove);
                                    window.removeEventListener("mouseup", onUp);
                                  };
                                  window.addEventListener("mousemove", onMove);
                                  window.addEventListener("mouseup", onUp);
                                }}
                                className="absolute -top-7 left-1/2 -translate-x-1/2 w-4 h-4 rounded-full bg-accent border-2 border-black cursor-grab active:cursor-grabbing flex items-center justify-center shadow-md"
                                title="Rotate"
                              >
                                <RotateCw size={8} className="text-accent-ink" />
                              </div>
                              <div className="absolute -top-3 left-1/2 -translate-x-1/2 w-0.5 h-3 bg-accent" />
                              <div className="absolute -left-1.5 -top-1.5 h-2.5 w-2.5 rounded-[3px] border border-paper bg-accent" />
                              <div className="absolute -right-1.5 -top-1.5 h-2.5 w-2.5 rounded-[3px] border border-paper bg-accent" />
                              <div className="absolute -bottom-1.5 -left-1.5 h-2.5 w-2.5 rounded-[3px] border border-paper bg-accent" />
                              <div className="absolute -bottom-1.5 -right-1.5 h-2.5 w-2.5 rounded-[3px] border border-paper bg-accent" />
                            </>
                          )}

                          {/* Render Text Content */}
                          {inlineEditingTextId === clip.id ? (
                            <input
                              type="text"
                              value={clip.text || ""}
                              onChange={(e) => handleUpdateSelectedClip({ text: e.target.value })}
                              onBlur={() => setInlineEditingTextId(null)}
                              onKeyDown={(e) => e.key === "Enter" && setInlineEditingTextId(null)}
                              autoFocus
                              className="w-full rounded-md border border-accent bg-paper-3 px-2 py-1 text-center text-[12px] font-semibold text-ink outline-none"
                            />
                          ) : (
                            <div
                              onDoubleClick={() => setInlineEditingTextId(clip.id)}
                              style={{
                                fontFamily: clip.style?.fontFamily || "Inter, sans-serif",
                                fontSize: `${(clip.style?.fontSize || 32) * (isVertical ? 0.35 : 0.45)}px`,
                                color: clip.style?.color || "#FFFFFF",
                                fontWeight: clip.style?.fontWeight || 700,
                                backgroundColor: clip.style?.backgroundColor || "transparent",
                                textShadow: clip.style?.shadow || "none",
                                textAlign: clip.style?.textAlign || "center",
                                padding: clip.style?.backgroundColor ? "4px 12px" : "0",
                                borderRadius: clip.style?.backgroundColor ? "9999px" : "0",
                              }}
                              className="w-full text-center leading-tight drop-shadow-md select-none"
                            >
                              {clip.text}
                            </div>
                          )}
                        </div>
                      );
                    })}

                  {/* ── LAYER 3: TRACK 3 (MASTER AUDIO BED) ── */}
                  {!t3Muted && activeT3Clip && (activeT3Clip.sourceUrl || resolveMediaUrl(activeT3Clip, assetsList)) && (
                    <audio
                      ref={t3AudioRef}
                      src={resolveMediaUrl(activeT3Clip, assetsList)}
                      muted={isMuted || t3Muted || activeT3Clip.audio?.muted}
                    />
                  )}

                  {/* Empty Stage Placeholder Guide with Interactive Hairline Figure */}
                  {!activeT1Clip && activeT2Clips.length === 0 && activeT0Clips.length === 0 && (
                    <div className="text-center p-6 text-muted space-y-3 z-20 flex flex-col items-center">
                      <HairlineFigure kind="exploded" label="Drop video or add from Media Bin" showCaption={false} />
                      <div>
                        <p className="text-[12px] font-medium text-ink">No active media at this timestamp</p>
                        <p className="text-[11px] mt-1 text-muted">
                          {assetsList.length > 0
                            ? "Add an asset from your project bin or drag a file here."
                            : "Drop video or click + Upload Media."}
                        </p>
                      </div>
                      {assetsList.length > 0 ? (
                        <button
                          type="button"
                          onClick={() => handleInsertAssetToTimeline(assetsList[0])}
                          className="btn-primary"
                        >
                          <Plus size={13} />
                          <span>Add Asset to Timeline</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => fileUploadInputRef.current?.click()}
                          className="btn-secondary"
                        >
                          <Plus size={13} className="text-accent" />
                          <span>Upload Media</span>
                        </button>
                      )}
                    </div>
                  )}
                  </>
                  )}
                </div>
              ) : (
                /* Storyboard Multi-Tab Inspector (Module 5) */
                <div className="w-full h-full p-4 overflow-y-auto space-y-3 flex flex-col">
                  {/* Sub-tab Navigation */}
                  <div className="flex items-center justify-between shrink-0 border-b border-rule pb-2">
                    <div className="ui-seg" role="tablist" aria-label="Storyboard sections">
                      {[
                        { id: "beats", label: "Beats", icon: Film },
                        { id: "brand", label: "Brand", icon: Palette },
                        { id: "dom", label: "DOM", icon: Code },
                      ].map((tab) => (
                        <button
                          key={tab.id}
                          onClick={() => setStoryboardSubTab(tab.id as any)}
                          role="tab"
                          aria-selected={storyboardSubTab === tab.id}
                          className="ui-seg-item flex items-center gap-1.5"
                        >
                          <tab.icon size={11} />
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    {/* Sub-tab Action Button */}
                    {storyboardSubTab === "beats" && (
                      <button
                        onClick={async () => {
                          if (!activeProject) return;
                          setIsSavingStoryboard(true);
                          await saveFile(activeProject.id, "STORYBOARD.md", storyboardContent);
                          setIsSavingStoryboard(false);
                        }}
                        disabled={isSavingStoryboard}
                        className="btn-primary h-7 gap-1.5 px-2.5 text-[10px]"
                      >
                        {isSavingStoryboard ? <RefreshCw size={11} className="animate-spin" /> : <Check size={11} />}
                        <span>{isSavingStoryboard ? "Saving…" : "Save Storyboard"}</span>
                      </button>
                    )}

                    {storyboardSubTab === "brand" && (
                      <button
                        onClick={async () => {
                          if (!activeProject) return;
                          setIsSavingFrame(true);
                          await saveFile(activeProject.id, "frame.md", frameContent);
                          setIsSavingFrame(false);
                        }}
                        disabled={isSavingFrame}
                        className="btn-primary h-7 gap-1.5 px-2.5 text-[10px]"
                      >
                        {isSavingFrame ? <RefreshCw size={11} className="animate-spin" /> : <Check size={11} />}
                        <span>{isSavingFrame ? "Saving…" : "Save Brand Kit"}</span>
                      </button>
                    )}

                    {storyboardSubTab === "dom" && (
                      <button
                        onClick={() => {
                          if (timelineState) {
                            navigator.clipboard.writeText(serializeTimelineToHtml(timelineState, activeProject?.title));
                            setCopiedHtml(true);
                            setTimeout(() => setCopiedHtml(false), 2000);
                          }
                        }}
                        className="btn-primary h-7 gap-1.5 px-2.5 text-[10px]"
                      >
                        {copiedHtml ? <CheckCircle2 size={11} className="text-accent-ink" /> : <Copy size={11} />}
                        <span>{copiedHtml ? "Copied!" : "Copy HTML"}</span>
                      </button>
                    )}
                  </div>

                  {/* Sub-tab 1: Scene Beats */}
                  {storyboardSubTab === "beats" && (
                    <div className="flex-1 flex flex-col space-y-3 min-h-0">
                      {/* Visual Timeline Scene Beats Table */}
                      <div className="bg-paper-3 border border-rule rounded-md p-3 max-h-48 overflow-y-auto shrink-0 space-y-1.5">
                        <div className="text-[10px] text-faint flex justify-between">
                          <span>Live Timeline Beats ({timelineState?.clips.length || 0})</span>
                          <span>Duration: {timelineState?.duration.toFixed(1)}s</span>
                        </div>
                        {(!timelineState || timelineState.clips.length === 0) ? (
                          <div className="py-3 text-center text-[11px] text-muted">
                            No scene clips yet. Upload video or add text from the right panel.
                          </div>
                        ) : (
                          timelineState.clips
                            .slice()
                            .sort((a, b) => a.start - b.start)
                            .map((clip, idx) => (
                              <div
                                key={clip.id}
                                onClick={() => {
                                  storeSelectClip(clip.id);
                                  handleSeek(clip.start);
                                }}
                                className={`flex items-center justify-between gap-2 rounded-md p-2 text-[11px] transition-colors ${
                                  selectedClipId === clip.id
                                    ? "border border-accent-line bg-accent-soft text-ink"
                                    : "border border-transparent bg-paper-3 text-ink-2 hover:border-rule-2"
                                }`}
                              >
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="num w-4 shrink-0 text-[10px] text-faint">{idx + 1}</span>
                                  <span className="ui-chip h-5 shrink-0 uppercase">
                                    T{clip.trackIndex} {clip.type}
                                  </span>
                                  <span className="truncate text-[11px] font-medium">{clip.text || clip.name}</span>
                                </div>
                                <div className="num ml-2 shrink-0 text-[10px] text-faint">
                                  {clip.start.toFixed(1)}–{(clip.start + clip.duration).toFixed(1)}s
                                </div>
                              </div>
                            ))
                        )}
                      </div>

                      {/* STORYBOARD.md Editor */}
                      <div className="flex-1 flex flex-col min-h-0">
                        <label className="ui-label" htmlFor="storyboard-md">
                          Storyboard directives
                        </label>
                        <textarea
                          id="storyboard-md"
                          value={storyboardContent}
                          onChange={(e) => setStoryboardContent(e.target.value)}
                          className="ui-textarea min-h-[160px] flex-1 font-mono text-[11px] leading-6"
                          placeholder="# Storyboard Narrative Beats...&#10;- Beat 1 (0.0s - 3.5s): Hook & speaker introduction&#10;- Beat 2 (3.5s - 7.0s): Amber serif quote reveal&#10;- Beat 3 (7.0s - 12.0s): Call to action"
                        />
                      </div>
                    </div>
                  )}

                  {/* Sub-tab 2: Brand Kit (frame.md) */}
                  {storyboardSubTab === "brand" && (
                    <div className="flex-1 flex flex-col space-y-3 min-h-0">
                      {/* Brand tokens */}
                      <div className="grid shrink-0 grid-cols-2 gap-1.5 sm:grid-cols-4">
                        {[
                          { name: "Accent", value: "#E9A23B", swatch: "bg-accent" },
                          { name: "Canvas", value: "#090B0E", swatch: "bg-paper border border-rule-2" },
                          { name: "Ink", value: "#F3F4F6", swatch: "bg-ink" },
                          { name: "Type", value: "Playfair / Inter", swatch: null },
                        ].map((token) => (
                          <div key={token.name} className="rounded-md border border-rule bg-paper-3 p-2">
                            <div className="flex items-center gap-1.5">
                              {token.swatch && <span className={`h-3 w-3 shrink-0 rounded-full ${token.swatch}`} />}
                              <span className="truncate text-[10.5px] font-medium text-ink">{token.name}</span>
                            </div>
                            <span className="num mt-0.5 block truncate text-[10px] text-faint">{token.value}</span>
                          </div>
                        ))}
                      </div>

                      {/* frame.md Editor */}
                      <div className="flex-1 flex flex-col min-h-0">
                        <label className="ui-label" htmlFor="frame-md">
                          Design tokens &amp; styles
                        </label>
                        <textarea
                          id="frame-md"
                          value={frameContent}
                          onChange={(e) => setFrameContent(e.target.value)}
                          className="ui-textarea min-h-[160px] flex-1 font-mono text-[11px] leading-6"
                          placeholder="# BRAND KIT & DESIGN TOKENS..."
                        />
                      </div>
                    </div>
                  )}

                  {/* Sub-tab 3: HyperFrames DOM (index.html) */}
                  {storyboardSubTab === "dom" && (
                    <div className="flex-1 flex flex-col min-h-0 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[10px] text-faint">
                        <span className="truncate">index.html</span>
                        <span className="shrink-0">Deterministic DOM</span>
                      </div>
                      <pre className="flex-1 min-h-[220px] select-all overflow-auto rounded-md border border-rule bg-paper p-3 font-mono text-[10.5px] leading-5 text-ink-2">
                        <code>{timelineState ? serializeTimelineToHtml(timelineState, activeProject?.title) : "<!-- No timeline loaded -->"}</code>
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* ── Transport ── */}
            <div className="shrink-0 space-y-1.5 border-t border-rule bg-paper-2 px-3 py-2">
              <div
                role="slider"
                aria-label="Playhead"
                aria-valuemin={0}
                aria-valuemax={Math.round(totalDuration * 30)}
                aria-valuenow={Math.round((currentTime || 0) * 30)}
                tabIndex={0}
                className="group flex h-3 w-full cursor-pointer touch-none select-none items-center py-1"
                onPointerDown={(e) => {
                  const target = e.currentTarget;
                  target.setPointerCapture(e.pointerId);
                  const update = (clientX: number) => {
                    const rect = target.getBoundingClientRect();
                    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                    handleSeek(pct * totalDuration);
                  };
                  update(e.clientX);
                  const onPointerMove = (pe: PointerEvent) => update(pe.clientX);
                  const onPointerUp = (pe: PointerEvent) => {
                    target.releasePointerCapture(pe.pointerId);
                    target.removeEventListener("pointermove", onPointerMove);
                    target.removeEventListener("pointerup", onPointerUp);
                  };
                  target.addEventListener("pointermove", onPointerMove);
                  target.addEventListener("pointerup", onPointerUp);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                    e.preventDefault();
                    e.stopPropagation();
                    const delta = (e.key === "ArrowLeft" ? -1 : 1) / 30;
                    storeSetCurrentTime((t) => Math.max(0, Math.min(totalDuration, (t || 0) + delta)));
                  } else if (e.key === "Home" || e.key === "End") {
                    e.preventDefault();
                    e.stopPropagation();
                    storeSetCurrentTime(e.key === "Home" ? 0 : totalDuration);
                  }
                }}
              >
                <div className="relative h-1 w-full overflow-visible rounded-full bg-rule-2">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, (currentTime / totalDuration) * 100))}%` }}
                    className="relative h-full rounded-full bg-accent"
                  >
                    <span className="absolute right-0 top-1/2 h-3 w-3 -translate-y-1/2 translate-x-1/2 rounded-full border-2 border-paper-2 bg-accent shadow-sm transition-transform group-hover:scale-110" />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="ui-chip tabular-nums">{aspectRatio}</span>
                  <span className="hidden font-mono text-[10px] text-faint tabular-nums sm:inline">
                    {timelineState?.clips.length || 0} clips
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => storeSetCurrentTime((t) => Math.max(0, (t || 0) - 1 / 30))}
                    className="ui-icon-btn hidden h-7 w-7 border border-rule bg-paper-3 xl:inline-flex"
                    title="Previous frame (←)"
                    aria-label="Previous frame"
                  >
                    <ChevronLeft size={13} />
                  </button>
                  <button
                    onClick={handleTogglePlay}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-ink transition-colors hover:bg-accent-hover"
                    aria-label={isPlaying ? "Pause" : "Play"}
                    title={isPlaying ? "Pause (Space)" : "Play (Space)"}
                  >
                    {isPlaying ? <Pause size={14} /> : <Play size={14} className="ml-0.5 fill-current" />}
                  </button>
                  <button
                    onClick={() => storeSetCurrentTime((t) => Math.min(totalDuration, (t || 0) + 1 / 30))}
                    className="ui-icon-btn hidden h-7 w-7 border border-rule bg-paper-3 xl:inline-flex"
                    title="Next frame (→)"
                    aria-label="Next frame"
                  >
                    <ChevronRight size={13} />
                  </button>
                  <div className="num ml-1 text-[11px]">
                    <span className="font-medium text-accent">{formatSMPTE(currentTime)}</span>
                    <span className="mx-1 text-faint">/</span>
                    <span className="text-muted">{formatSMPTE(totalDuration)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    onClick={handleToggleFullscreen}
                    className="ui-icon-btn hidden h-7 w-7 sm:inline-flex"
                    title="Fullscreen stage"
                    aria-label="Fullscreen stage"
                  >
                    <Maximize2 size={13} />
                  </button>
                  <button
                    onClick={() => storeSetMuted(!isMuted)}
                    className="ui-icon-btn h-7 w-7"
                    title={isMuted ? "Unmute" : "Mute"}
                    aria-label={isMuted ? "Unmute" : "Mute"}
                  >
                    {isMuted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                  </button>
                  <button
                    onClick={() => {
                      const speeds = [0.5, 1, 1.5, 2];
                      const next = speeds[(speeds.indexOf(playbackSpeed) + 1) % speeds.length];
                      storeSetPlaybackRate(next);
                    }}
                    className="ui-chip hidden h-7 cursor-pointer tabular-nums transition-colors hover:border-rule-2 hover:text-ink lg:inline-flex"
                    title="Playback speed"
                    aria-label={`Playback speed ${playbackSpeed}x`}
                  >
                    {playbackSpeed}x
                  </button>
                  <button
                    onClick={() => storeSetLoop(!isLooping)}
                    className={`ui-icon-btn hidden h-7 w-7 xl:inline-flex ${isLooping ? "is-active" : ""}`}
                    title="Loop playback"
                    aria-label="Loop playback"
                    aria-pressed={isLooping}
                  >
                    <Repeat size={13} />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* C. Right panel: inspector and builder */}
          {!isRightCollapsed && (
            <div className="hidden w-[clamp(272px,23vw,320px)] shrink-0 flex-col justify-between overflow-hidden rounded-lg border border-rule bg-paper-2 lg:flex">
              {/* MODE A: clip properties */}
              {selectedClip ? (
                <div className="flex h-full flex-1 flex-col overflow-hidden">
                  <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rule bg-paper-2 px-2.5 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[12px] font-semibold text-ink">{selectedClip.name}</span>
                      <span className="ui-chip shrink-0 uppercase">{selectedClip.type}</span>
                    </div>
                    <button
                      onClick={() => storeSelectClip(null)}
                      className="ui-icon-btn h-7 w-7 shrink-0"
                      title="Deselect clip"
                      aria-label="Deselect clip"
                    >
                      <X size={13} />
                    </button>
                  </div>

                  {/* Inspector Controls Scroll Area */}
                  <div className="flex-1 p-3.5 overflow-y-auto space-y-4">
                    {/* Transform Section */}
                    <div className="space-y-2">
                      <div className="text-[11px] font-semibold tracking-[-0.01em] text-ink-2">
                        Transform &amp; Position
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <label className="ui-label">X Position (%)</label>
                          <input
                            type="number"
                            value={selectedClip.transform.x}
                            onChange={(e) => handleUpdateClipTransform({ x: parseFloat(e.target.value) || 0 })}
                            className="ui-input num h-7"
                          />
                        </div>
                        <div>
                          <label className="ui-label">Y Position (%)</label>
                          <input
                            type="number"
                            value={selectedClip.transform.y}
                            onChange={(e) => handleUpdateClipTransform({ y: parseFloat(e.target.value) || 0 })}
                            className="ui-input num h-7"
                          />
                        </div>
                      </div>

                      {/* Scale & Rotation Sliders */}
                      <div className="space-y-1.5 text-xs">
                        <div className="flex justify-between text-[10px] text-faint">
                          <span>Scale ({selectedClip.transform.scale}x)</span>
                          <input
                            type="range"
                            min="0.2"
                            max="3.0"
                            step="0.1"
                            value={selectedClip.transform.scale}
                            onChange={(e) => handleUpdateClipTransform({ scale: parseFloat(e.target.value) })}
                            className="w-28 accent-[#E9A23B]"
                          />
                        </div>
                        <div className="flex justify-between text-[10px] text-faint">
                          <span>Rotation ({selectedClip.transform.rotation}°)</span>
                          <input
                            type="range"
                            min="-180"
                            max="180"
                            step="5"
                            value={selectedClip.transform.rotation}
                            onChange={(e) => handleUpdateClipTransform({ rotation: parseInt(e.target.value) })}
                            className="w-28 accent-[#E9A23B]"
                          />
                        </div>
                        <div className="flex justify-between text-[10px] text-faint">
                          <span>Opacity ({Math.round(selectedClip.transform.opacity * 100)}%)</span>
                          <input
                            type="range"
                            min="0"
                            max="1"
                            step="0.05"
                            value={selectedClip.transform.opacity}
                            onChange={(e) => handleUpdateClipTransform({ opacity: parseFloat(e.target.value) })}
                            className="w-28 accent-[#E9A23B]"
                          />
                        </div>
                      </div>

                      {/* 9-Point Alignment Grid */}
                      <div className="pt-1">
                        <label className="ui-label">Canvas Alignment</label>
                        <div className="grid grid-cols-3 gap-1 bg-paper-3 p-1.5 rounded-lg border border-rule w-28 mx-auto">
                          {[
                            { label: "TL", x: -30, y: -30 }, { label: "TC", x: 0, y: -30 }, { label: "TR", x: 30, y: -30 },
                            { label: "ML", x: -30, y: 0 }, { label: "C", x: 0, y: 0 }, { label: "MR", x: 30, y: 0 },
                            { label: "BL", x: -30, y: 30 }, { label: "BC", x: 0, y: 30 }, { label: "BR", x: 30, y: 30 },
                          ].map((pos) => (
                            <button
                              key={pos.label}
                              onClick={() => handleUpdateClipTransform({ x: pos.x, y: pos.y })}
                              className="flex h-5 w-7 items-center justify-center rounded-[3px] border border-rule bg-paper font-mono text-[10px] text-muted transition-colors hover:border-rule-2 hover:text-ink"
                            >
                              {pos.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Text Styling Section (If text clip) */}
                    {selectedClip.type === "text" && (
                      <div className="space-y-2.5 pt-2 border-t border-rule">
                        <div className="text-[11px] font-semibold tracking-[-0.01em] text-ink-2">
                          Typography &amp; Styling
                        </div>
                        <div>
                          <label className="ui-label">Text Content</label>
                          <textarea
                            value={selectedClip.text || ""}
                            onChange={(e) => handleUpdateSelectedClip({ text: e.target.value })}
                            rows={2}
                            className="ui-textarea text-[11.5px]"
                          />
                        </div>

                        <div>
                          <label className="ui-label">Font Family</label>
                          <select
                            value={selectedClip.style?.fontFamily || "Inter, sans-serif"}
                            onChange={(e) => handleUpdateClipStyle({ fontFamily: e.target.value })}
                            className="ui-input h-7"
                          >
                            <option value="Inter, sans-serif">Inter (Modern Clean)</option>
                            <option value="'Playfair Display', serif">Playfair Display (Luxury Serif)</option>
                            <option value="'Cinzel', serif">Cinzel (Cinematic Title)</option>
                            <option value="'Montserrat', sans-serif">Montserrat (Bold Impact)</option>
                            <option value="'JetBrains Mono', monospace">JetBrains Mono (Tech Code)</option>
                          </select>
                        </div>

                        <div>
                          <div className="flex justify-between text-[10px] text-faint mb-1">
                            <span>Font Size ({selectedClip.style?.fontSize || 32}px)</span>
                          </div>
                          <input
                            type="range"
                            min="16"
                            max="120"
                            value={selectedClip.style?.fontSize || 32}
                            onChange={(e) => handleUpdateClipStyle({ fontSize: parseInt(e.target.value) })}
                            className="w-full accent-[#E9A23B]"
                          />
                        </div>

                        {/* Color Swatches */}
                        <div>
                          <label className="ui-label">Text Color</label>
                          <div className="flex items-center gap-1.5">
                            {["#FFFFFF", "#E9A23B", "#54B882", "#38BDF8", "#F87171", "#A78BFA"].map((hex) => (
                              <button
                                key={hex}
                                onClick={() => handleUpdateClipStyle({ color: hex })}
                                style={{ backgroundColor: hex }}
                                className={`h-5 w-5 rounded-full border transition-colors ${
                                  selectedClip.style?.color === hex ? "border-accent ring-1 ring-accent" : "border-rule-2"
                                }`}
                              />
                            ))}
                          </div>
                        </div>

                        {/* Entrance Animation */}
                        <div>
                          <label className="ui-label">Entrance Animation</label>
                          <select
                            value={selectedClip.animation?.in || "pop"}
                            onChange={(e) =>
                              handleUpdateSelectedClip({
                                animation: { in: e.target.value as any, out: "fade", duration: 0.4 },
                              })
                            }
                            className="ui-input h-7"
                          >
                            <option value="pop">Pop In Scale</option>
                            <option value="fade">Smooth Fade In</option>
                            <option value="slide-up">Slide Up</option>
                            <option value="typewriter">Typewriter</option>
                            <option value="word-reveal">Word By Word Reveal</option>
                          </select>
                        </div>
                      </div>
                    )}

                    {/* Video Filters & Color Grading (If video clip) */}
                    {selectedClip.type === "video" && (
                      <div className="space-y-2.5 pt-2 border-t border-rule">
                        <div className="text-[11px] font-semibold tracking-[-0.01em] text-ink-2">
                          Color Grade &amp; Effects
                        </div>
                        <div className="grid grid-cols-3 gap-1">
                          {[
                            { id: "none", label: "None" },
                            { id: "bw", label: "Noir B&W" },
                            { id: "vintage", label: "Vintage" },
                            { id: "contrast", label: "Contrast" },
                            { id: "glow", label: "Glow" },
                            { id: "teal", label: "Cool Teal" },
                            { id: "cinematic", label: "Cinematic" },
                            { id: "warm", label: "Warm Film" },
                          ].map((f) => (
                            <button
                              key={f.id}
                              onClick={() => handleUpdateClipFilters(f.id as any)}
                              className={`py-1 text-[10px] rounded-md border font-mono transition-colors ${
                                (selectedClip.filter || "none") === f.id
                                  ? "border-accent-line bg-accent-soft text-accent"
                                  : "bg-paper-3 border-rule text-muted hover:text-ink"
                              }`}
                            >
                              {f.label}
                            </button>
                          ))}
                        </div>

                        {/* Brightness, Contrast, Saturation sliders */}
                        <div className="space-y-1.5 text-xs pt-1">
                          <div className="flex justify-between text-[10px] text-faint">
                            <span>Brightness ({selectedClip.filterAdjustments?.brightness ?? 100}%)</span>
                            <input
                              type="range"
                              min="50"
                              max="150"
                              value={selectedClip.filterAdjustments?.brightness ?? 100}
                              onChange={(e) =>
                                handleUpdateClipFilters(selectedClip.filter, { brightness: parseInt(e.target.value) })
                              }
                              className="w-24 accent-[#E9A23B]"
                            />
                          </div>
                          <div className="flex justify-between text-[10px] text-faint">
                            <span>Contrast ({selectedClip.filterAdjustments?.contrast ?? 100}%)</span>
                            <input
                              type="range"
                              min="50"
                              max="150"
                              value={selectedClip.filterAdjustments?.contrast ?? 100}
                              onChange={(e) =>
                                handleUpdateClipFilters(selectedClip.filter, { contrast: parseInt(e.target.value) })
                              }
                              className="w-24 accent-[#E9A23B]"
                            />
                          </div>
                          <div className="flex justify-between text-[10px] text-faint">
                            <span>Saturation ({selectedClip.filterAdjustments?.saturation ?? 100}%)</span>
                            <input
                              type="range"
                              min="0"
                              max="200"
                              value={selectedClip.filterAdjustments?.saturation ?? 100}
                              onChange={(e) =>
                                handleUpdateClipFilters(selectedClip.filter, { saturation: parseInt(e.target.value) })
                              }
                              className="w-24 accent-[#E9A23B]"
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Media Timing Section */}
                    <div className="space-y-2 pt-2 border-t border-rule">
                      <div className="text-[11px] font-semibold tracking-[-0.01em] text-ink-2">
                        Clip Timing &amp; Audio
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div>
                          <label className="ui-label">Start Time (s)</label>
                          <input
                            type="number"
                            step="0.1"
                            value={selectedClip.start}
                            onChange={(e) => handleUpdateSelectedClip({ start: Math.max(0, parseFloat(e.target.value) || 0) })}
                            className="ui-input num h-7"
                          />
                        </div>
                        <div>
                          <label className="ui-label">Duration (s)</label>
                          <input
                            type="number"
                            step="0.1"
                            value={selectedClip.duration}
                            onChange={(e) => handleUpdateSelectedClip({ duration: Math.max(0.2, parseFloat(e.target.value) || 0.2) })}
                            className="ui-input num h-7"
                          />
                        </div>
                      </div>

                      {/* Volume Slider */}
                      {(selectedClip.type === "video" || selectedClip.type === "audio") && (
                        <div className="pt-1">
                          <div className="flex justify-between text-[10px] text-faint mb-1">
                            <span>Audio Volume ({selectedClip.audio?.volume ?? 100}%)</span>
                          </div>
                          <input
                            type="range"
                            min="0"
                            max="200"
                            value={selectedClip.audio?.volume ?? 100}
                            onChange={(e) =>
                              handleUpdateSelectedClip({
                                audio: {
                                  volume: parseInt(e.target.value),
                                  muted: parseInt(e.target.value) === 0,
                                  fadeIn: 0.2,
                                  fadeOut: 0.2,
                                  speed: selectedClip.audio?.speed || 1,
                                },
                              })
                            }
                            className="w-full accent-[#E9A23B]"
                          />
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Inspector Footer Actions */}
                  <div className="p-3 border-t border-rule bg-paper-2 flex items-center justify-between shrink-0">
                    <button
                      onClick={() => {
                        const splitOffset = currentTime - selectedClip.start;
                        if (splitOffset <= 0.1 || selectedClip.duration - splitOffset <= 0.1) return;
                        const firstHalf: TimelineClip = { ...selectedClip, duration: Math.round(splitOffset * 100) / 100 };
                        const secondHalf: TimelineClip = {
                          ...selectedClip,
                          id: `${selectedClip.id}-split-${Date.now()}`,
                          start: Math.round(currentTime * 100) / 100,
                          duration: Math.round((selectedClip.duration - splitOffset) * 100) / 100,
                          trimStart: (selectedClip.trimStart || 0) + splitOffset,
                        };
                        const nextClips = timelineState!.clips.filter((c) => c.id !== selectedClip.id).concat([firstHalf, secondHalf]);
                        handleUpdateTimeline({ ...timelineState!, clips: nextClips });
                      }}
                      className="btn-secondary h-7 gap-1 px-2"
                      title="Split clip at playhead (S)"
                    >
                      <Scissors size={12} />
                      <span>Split</span>
                    </button>

                    <button
                      onClick={() => {
                        const copy: TimelineClip = {
                          ...selectedClip,
                          id: `clip-copy-${Date.now()}`,
                          name: `${selectedClip.name} (Copy)`,
                          start: Math.min(totalDuration - selectedClip.duration, selectedClip.start + selectedClip.duration),
                        };
                        handleUpdateTimeline({ ...timelineState!, clips: [...timelineState!.clips, copy] });
                        storeSelectClip(copy.id);
                      }}
                      className="btn-secondary h-7 gap-1 px-2"
                      title="Duplicate (Cmd+D)"
                    >
                      <Copy size={12} />
                      <span>Duplicate</span>
                    </button>

                    <button
                      onClick={() => {
                        const nextClips = timelineState!.clips.filter((c) => c.id !== selectedClip.id);
                        handleUpdateTimeline({ ...timelineState!, clips: nextClips });
                        storeSelectClip(null);
                      }}
                      className="btn-danger h-7 gap-1 px-2"
                      title="Delete (Delete / Backspace)"
                    >
                      <Trash2 size={12} />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              ) : (
                /* MODE B: builder when nothing is selected */
                <div className="flex h-full flex-1 flex-col overflow-hidden">
                  <div className="shrink-0 space-y-2 border-b border-rule bg-paper-2 px-2.5 pb-2 pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-ink">Studio builder</span>
                      <span className="font-mono text-[10px] text-faint">LOCAL · FREE</span>
                    </div>

                    <div className="ui-seg flex w-full" role="tablist" aria-label="Inspector sections">
                      {[
                        { id: "media", label: "Media", icon: Video },
                        { id: "text", label: "Text", icon: Type },
                        { id: "effects", label: "Styles", icon: Sparkles },
                        { id: "canvas", label: "Canvas", icon: Layers },
                        { id: "transcript", label: "Script", icon: FileText },
                      ].map((t) => (
                        <button
                          key={t.id}
                          onClick={() => setBuilderTab(t.id as any)}
                          role="tab"
                          aria-selected={builderTab === t.id}
                          aria-label={t.label}
                          title={t.label}
                          className="ui-seg-item flex flex-1 items-center justify-center gap-1 px-1 text-[9.5px]"
                        >
                          <t.icon size={10} />
                          <span className="hidden lg:inline">{t.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Builder Tab Content */}
                  <div className="flex-1 p-3.5 overflow-y-auto space-y-3">
                    {/* 1. Media Tab */}
                    {builderTab === "media" && (
                      <div className="space-y-3">
                        <div>
                          <button
                            onClick={() => fileUploadInputRef.current?.click()}
                            disabled={isUploadingLocalMedia}
                            className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-rule-2 bg-paper-3 px-3 py-3 text-[11px] font-medium text-ink-2 transition-colors hover:border-accent-line hover:bg-paper-4 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {isUploadingLocalMedia ? (
                              <>
                                <RefreshCw size={13} className="animate-spin text-accent" />
                                Importing…
                              </>
                            ) : (
                              <>
                                <Plus size={13} className="text-accent" />
                                Upload media
                              </>
                            )}
                          </button>
                        </div>

                        {/* Direct URL Ingest (yt-dlp) */}
                        <div className="bg-paper border border-rule rounded-md p-2.5 space-y-2">
                          <div className="flex items-center justify-between text-[10px] font-mono text-muted">
                            <span>Import from URL</span>
                            <label className="flex cursor-pointer items-center gap-1 text-ink-2">
                              <input
                                type="checkbox"
                                checked={ingestAudioOnly}
                                onChange={(e) => setIngestAudioOnly(e.target.checked)}
                                className="accent-[#E9A23B]"
                              />
                              <span>Audio only</span>
                            </label>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="url"
                              value={ingestUrlInput}
                              onChange={(e) => setIngestUrlInput(e.target.value)}
                              placeholder="https://youtube.com/watch?v=..."
                              disabled={isIngestingUrl}
                              aria-label="Video or audio URL"
                              className="ui-input num h-7 min-w-0 flex-1 text-[10px]"
                            />
                            <button
                              type="button"
                              disabled={isIngestingUrl || !ingestUrlInput.trim()}
                              onClick={async () => {
                                const url = ingestUrlInput.trim();
                                if (!url || !activeProject) return;
                                setIsIngestingUrl(true);
                                setIngestStatusText("Starting download...");
                                try {
                                  const finalEvt = await ingestUrlStream(
                                    activeProject.id,
                                    url,
                                    { audioOnly: ingestAudioOnly, autoAddToTimeline: true },
                                    (evt) => {
                                      if (evt.event === "download_progress") {
                                        const pct = evt.percent != null ? `${evt.percent}%` : "";
                                        const spd = evt.speed ? ` · ${evt.speed}` : "";
                                        setIngestStatusText(
                                          evt.status === "merging"
                                            ? "Merging with FFmpeg..."
                                            : `Downloading ${pct}${spd}`
                                        );
                                      } else if (evt.message) {
                                        setIngestStatusText(evt.message);
                                      }
                                    }
                                  );
                                  if (finalEvt?.event === "ingest_error") {
                                    throw new Error(finalEvt.error || "Ingest failed");
                                  }
                                  if (finalEvt?.asset) {
                                    const a = finalEvt.asset;
                                    const newRec: LocalAssetRecord = {
                                      id: a.id,
                                      filename: a.filename,
                                      url: backendMediaUrl(a.url),
                                      duration: a.duration || 8,
                                      width: a.width || 1920,
                                      height: a.height || 1080,
                                      fps: a.fps || 30,
                                      has_video: a.media_type !== "audio",
                                      has_audio: true,
                                      created_at: Date.now(),
                                    };
                                    setAssetsList((prev) => [newRec, ...prev]);
                                    handleInsertAssetToTimeline(newRec);
                                    setIngestUrlInput("");
                                    setIngestStatusText("Imported and added to timeline");
                                  }
                                } catch (err) {
                                  setIngestStatusText(
                                    err instanceof Error ? err.message : "URL import failed"
                                  );
                                } finally {
                                  setIsIngestingUrl(false);
                                }
                              }}
                              className="btn-primary h-7 shrink-0 px-2.5 text-[10px]"
                            >
                              {isIngestingUrl ? "Importing…" : "Import"}
                            </button>
                          </div>
                          {ingestStatusText && (
                            <p className="num break-words text-[10px] leading-4 text-muted">
                              {ingestStatusText}
                            </p>
                          )}
                        </div>

                        <div className="space-y-2">
                          <div className="text-[11px] font-semibold tracking-[-0.01em] text-ink-2">
                            Local Project Assets ({assetsList.length})
                          </div>
                          {assetsList.length === 0 ? (
                            <div className="text-center py-6 text-muted text-xs leading-relaxed">
                              No footage added yet. Drag and drop any video, image, or audio from your computer.
                            </div>
                          ) : (
                            assetsList.map((a) => (
                              <div
                                key={a.id || a.filename}
                                className="bg-paper-3 border border-rule hover:border-rule-2 p-2 rounded-md flex items-center justify-between transition-colors gap-2"
                              >
                                {/* Thumbnail Frame Preview */}
                                <div className="w-14 h-10 rounded-lg bg-paper/80 overflow-hidden shrink-0 flex items-center justify-center border border-rule">
                                  {a.thumbnailUrl ? (
                                    <img src={a.thumbnailUrl} alt={a.filename} className="w-full h-full object-cover" />
                                  ) : a.has_video !== false ? (
                                    <Video size={16} className="text-accent" />
                                  ) : (
                                    <Music size={16} className="text-accent" />
                                  )}
                                </div>

                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-semibold text-ink truncate">{a.filename}</div>
                                  <div className="mt-0.5 text-[10px] text-faint">
                                    {a.duration.toFixed(1)}s {a.width ? `${a.width}x${a.height}` : "Audio"}
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    onClick={() => handleInsertAssetToTimeline(a)}
                                    className="btn-secondary h-6 px-1.5 text-[10px]"
                                    title="Add to timeline at playhead"
                                  >
                                    <Plus size={10} />
                                    Add
                                  </button>
                                  <button
                                    onClick={() => setPendingAssetDelete(a)}
                                    className="ui-icon-btn h-6 w-6 hover:text-error"
                                    title="Delete asset"
                                    aria-label="Delete asset"
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    )}

                    {/* 2. Text Tab */}
                    {builderTab === "text" && (
                      <div className="space-y-2.5">
                        {/* One-click AI captions */}
                        <button
                          type="button"
                          onClick={() => handleAgentSubmit("Generate synchronized dynamic kinetic Amber captions for this reel with serif emphasis.")}
                          className="group w-full rounded-lg border border-accent-line bg-accent-soft p-2.5 text-left transition-colors hover:border-accent"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-semibold text-ink">
                              <Sparkles size={12} className="shrink-0 text-accent" />
                              Auto-captions
                            </span>
                            <span className="ui-chip ui-chip-accent h-5 shrink-0">1-click</span>
                          </div>
                          <p className="mt-1 text-[10.5px] leading-5 text-muted">
                            Place synced caption beats on Track 0 with serif emphasis.
                          </p>
                        </button>

                        <div className="pt-1 text-[10px] text-faint">
                          Text presets
                        </div>
                        {[
                          { id: "heading", title: "Add Heading", desc: "Bold cinematic title", type: "heading" as const },
                          { id: "amber", title: "Add Amber Serif Caption", desc: "Luxury gold subtitle reveal", type: "amber" as const },
                          { id: "subtitle", title: "Add Kinetic Subtitle", desc: "Punchy subtitle bar with box", type: "subtitle" as const },
                          { id: "lower_third", title: "Add Lower Third", desc: "Speaker name & badge", type: "lower_third" as const },
                          { id: "cta", title: "Add Call-to-Action Pill", desc: "Amber button badge", type: "cta" as const },
                        ].map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleAddTextPreset(item.type)}
                            className="group flex w-full items-center gap-2 rounded-md border border-rule bg-paper-3 px-2.5 py-2 text-left transition-colors hover:border-rule-2 hover:bg-paper-4"
                          >
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[11px] font-medium text-ink">
                                {item.title}
                              </span>
                              <span className="block truncate text-[10px] text-faint">{item.desc}</span>
                            </span>
                            <Plus size={11} className="shrink-0 text-faint transition-colors group-hover:text-accent" />
                          </button>
                        ))}
                      </div>
                    )}

                    {/* 3. Styles Tab */}
                    {builderTab === "effects" && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-semibold tracking-[-0.01em] text-ink-2">
                          Caption &amp; motion presets
                        </div>
                        {[
                          { title: "Amber Serif Glow", prompt: "Apply Amber Serif Glow typography with warm gold highlights." },
                          { title: "Bold Hormozi Pop", prompt: "Apply bold yellow and white text pop with high contrast outline." },
                          { title: "Clean Lower Third", prompt: "Insert minimal slide-in speaker lower-third badge." },
                          { title: "Typewriter Terminal", prompt: "Apply green monospace typewriter letter reveal." },
                          { title: "Neon Cyber", prompt: "Apply glowing amber outline card styles." },
                        ].map((eff) => (
                          <button
                            key={eff.title}
                            type="button"
                            onClick={() => handleAgentSubmit(eff.prompt)}
                            className="block w-full rounded-md border border-rule bg-paper-3 px-2.5 py-2 text-left transition-colors hover:border-rule-2 hover:bg-paper-4"
                          >
                            <span className="block text-[11px] font-medium text-ink">{eff.title}</span>
                            <span className="mt-0.5 block text-[10px] leading-4 text-faint">{eff.prompt}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {/* 4. Canvas Tab */}
                    {builderTab === "canvas" && (
                      <div className="space-y-3">
                        <div className="text-[11px] font-semibold tracking-[-0.01em] text-ink-2">
                          Canvas &amp; aspect
                        </div>

                        <div className="grid grid-cols-2 gap-1.5">
                          {[
                            { label: "16:9", sub: "Landscape", ratio: "16:9", w: 1920, h: 1080 },
                            { label: "9:16", sub: "Reel", ratio: "9:16", w: 1080, h: 1920 },
                            { label: "1:1", sub: "Feed", ratio: "1:1", w: 1080, h: 1080 },
                            { label: "4:5", sub: "Social", ratio: "4:5", w: 1080, h: 1350 },
                          ].map((ar) => (
                            <button
                              key={ar.ratio}
                              onClick={() => {
                                if (timelineState) {
                                  handleUpdateTimeline({
                                    ...timelineState,
                                    aspectRatio: ar.ratio,
                                    width: ar.w,
                                    height: ar.h,
                                  });
                                }
                              }}
                              aria-pressed={aspectRatio === ar.ratio}
                              className={`rounded-md border px-2 py-1.5 text-left transition-colors ${
                                aspectRatio === ar.ratio
                                  ? "border-accent-line bg-accent-soft"
                                  : "border-rule bg-paper-3 hover:border-rule-2"
                              }`}
                            >
                              <span className={`block text-[11px] font-medium ${aspectRatio === ar.ratio ? "text-accent" : "text-ink-2"}`}>
                                {ar.label} <span className="text-[10px] font-normal text-faint">{ar.sub}</span>
                              </span>
                              <span className="num block text-[10px] text-faint">
                                {ar.w}×{ar.h}
                              </span>
                            </button>
                          ))}
                        </div>

                        <div>
                          <span className="ui-label">Canvas background</span>
                          <div className="flex items-center gap-1.5">
                            {["#000000", "#090B0E", "#161B22", "#0A0A10", "#1E1B4B"].map((c) => (
                              <button
                                key={c}
                                onClick={() => {
                                  if (timelineState) {
                                    handleUpdateTimeline({
                                      ...timelineState,
                                      background: { type: "color", value: c },
                                    });
                                  }
                                }}
                                style={{ backgroundColor: c }}
                                aria-label={`Canvas background ${c}`}
                                className={`h-6 w-6 rounded-md border transition-colors hover:border-rule-3 ${
                                  timelineState?.background?.value === c ? "border-accent" : "border-rule-2"
                                }`}
                              />
                            ))}
                          </div>
                        </div>

                        <div className="border-t border-rule pt-2.5">
                          <label htmlFor="canvas-duration" className="ui-label">
                            Duration (seconds)
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              id="canvas-duration"
                              type="number"
                              step="0.5"
                              value={timelineState?.duration || 12.0}
                              onChange={(e) => {
                                if (timelineState) {
                                  handleUpdateTimeline({
                                    ...timelineState,
                                    duration: Math.max(1, parseFloat(e.target.value) || 12.0),
                                  });
                                }
                              }}
                              className="ui-input num w-24"
                            />
                            <button
                              onClick={() => {
                                if (!timelineState) return;
                                const maxEnd = Math.max(
                                  1.0,
                                  ...timelineState.clips.map((c) => c.start + c.duration)
                                );
                                handleUpdateTimeline({ ...timelineState, duration: Math.round(maxEnd * 10) / 10 });
                              }}
                              className="btn-secondary"
                            >
                              Fit to clips
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 5. Transcript-First Editor Tab */}
                    {builderTab === "transcript" && activeProject && (
                      <TranscriptEditorPanel
                        projectId={activeProject.id}
                        sourceAsset={
                          timelineState?.clips.find((c) => (c.type === "video" || c.type === "audio") && c.sourceAsset)
                            ?.sourceAsset || null
                        }
                        currentTime={currentTime}
                        isBackendOnline={isBackendOnline}
                        onSeekTo={(t) => handleSeek(t)}
                        onSkillEvent={(evt) => {
                          if (evt.job_id) setActiveJobId(evt.job_id);
                          setSkillLogs((prev) => [...prev, evt]);
                        }}
                        onApplyComplete={async (outputAsset) => {
                          if (!timelineState) return;
                          const targetClip =
                            timelineState.clips.find((c) => (c.type === "video" || c.type === "audio") && c.sourceAsset) ||
                            null;
                          const nextTimeline = applyVerifiedAssetToTimeline(
                            timelineState,
                            outputAsset,
                            targetClip?.id,
                            "Transcript Cut"
                          );
                          await handleUpdateTimeline(nextTimeline);
                          await loadAssetsList();
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Multitrack timeline ── */}
      <footer className="shrink-0 px-3 pb-3 pt-2">
        {!isTimelineExpanded ? (
          <div className="flex h-9 items-center justify-between rounded-lg border border-rule bg-paper-2 px-3">
            <span className="num truncate text-[10px] text-faint">
              {timelineState?.width || 1920}×{timelineState?.height || 1080} · 30 FPS · {timelineState?.clips.length || 0} clips
            </span>
            <button
              onClick={() => setIsTimelineExpanded(true)}
              className="btn-ghost h-7 px-2 text-[11px]"
            >
              <Sliders size={12} />
              Show timeline
            </button>
          </div>
        ) : (
          <div className="flex h-[clamp(240px,34vh,360px)] flex-col overflow-hidden rounded-lg border border-rule bg-paper-2">
            <div className="flex h-8 shrink-0 items-center justify-between border-b border-rule bg-paper-2 px-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-[11px] font-semibold text-ink">Timeline</span>
                <span className="ui-chip hidden tabular-nums sm:inline-flex">
                  {timelineState?.clips.length || 0} clips
                </span>
                <span className="font-mono text-[10px] text-faint tabular-nums">
                  v{versions.length > 0 ? versions[versions.length - 1].version_num : 1}
                </span>
              </div>
              <div className="flex items-center gap-1">
                {activeProject && (
                  <button
                    onClick={() => setIsLintModalOpen(true)}
                    className="btn-ghost h-6 px-2 text-[10px]"
                    title="Verify HyperFrames contract"
                  >
                    <ShieldCheck size={11} />
                    <span className="hidden md:inline">Contract check</span>
                  </button>
                )}
                <button
                  onClick={() => setIsTimelineExpanded(false)}
                  className="btn-ghost h-6 px-2 text-[10px]"
                >
                  Hide
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-hidden">
              <StudioTimeline
                timeline={timelineState || undefined}
                onUpdateTimeline={handleUpdateTimeline}
                selectedClipId={selectedClipId}
                onSelectClip={(id) => storeSelectClip(id)}
                decisions={decisions}
                selectedDecisionId={selectedDecision?.decision_id || null}
                onSelectDecision={onSelectDecision}
                currentTime={currentTime}
                totalDuration={totalDuration}
                onSeek={handleSeek}
                isPlaying={isPlaying}
                onTogglePlay={handleTogglePlay}
                activeVersionNum={versions.length > 0 ? versions[versions.length - 1].version_num : 1}
              />
            </div>
          </div>
        )}
      </footer>

      {/* ── Export modal ── */}
      <Modal
        open={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        title="Export production"
        description="Render a video here, or take the project into the HyperFrames CLI."
        icon={<Upload size={15} />}
        size="md"
        closeDisabled={isExporting}
      >
        <div className="space-y-4">
          <div className="ui-seg flex w-full" role="tablist" aria-label="Export format">
            <button
              onClick={() => setExportTab("video")}
              role="tab"
              aria-selected={exportTab === "video"}
              className="ui-seg-item flex flex-1 items-center justify-center gap-1.5"
            >
              <Film size={13} />
              Render video
            </button>
            <button
              onClick={() => setExportTab("zip")}
              role="tab"
              aria-selected={exportTab === "zip"}
              className="ui-seg-item flex flex-1 items-center justify-center gap-1.5"
            >
              <FileArchive size={13} />
              CLI project
            </button>
          </div>

            {exportTab === "video" ? (
              <>
                <div className="space-y-2">
                  <span className="ui-label">Render mode</span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setExportMode("browser")}
                      aria-pressed={exportMode === "browser"}
                      className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                        exportMode === "browser"
                          ? "border-accent-line bg-accent-soft"
                          : "border-rule bg-paper-3 hover:border-rule-2"
                      }`}
                    >
                      <span className="flex items-center gap-1.5 text-[11px] font-medium text-ink">
                        Browser
                        <span className="ui-chip ui-chip-accent h-4 px-1 text-[10px]">Free</span>
                      </span>
                      <span className="mt-0.5 block text-[10px] leading-4 text-faint">
                        Instant canvas render in this tab
                      </span>
                    </button>

                    <button
                      onClick={() => isBackendOnline && setExportMode("local_cli")}
                      disabled={!isBackendOnline}
                      aria-pressed={exportMode === "local_cli"}
                      className={`rounded-md border px-2.5 py-2 text-left transition-colors ${
                        !isBackendOnline
                          ? "cursor-not-allowed border-rule bg-paper-3 opacity-40"
                          : exportMode === "local_cli"
                            ? "border-accent-line bg-accent-soft"
                            : "border-rule bg-paper-3 hover:border-rule-2"
                      }`}
                    >
                      <span className="block text-[11px] font-medium text-ink">Local CLI</span>
                      <span className="mt-0.5 block text-[10px] leading-4 text-faint">
                        {isBackendOnline ? "HyperFrames + FFmpeg, headless" : "Needs the local engine"}
                      </span>
                    </button>
                  </div>
                </div>

                {exportMode === "browser" && (
                  <div className="space-y-1.5">
                    <span className="ui-label">Quality</span>
                    <div className="flex gap-2">
                      <button
                        onClick={() => setExportResolution("1080p")}
                        aria-pressed={exportResolution === "1080p"}
                        className={`num h-7 flex-1 rounded-md border text-[10px] transition-colors ${
                          exportResolution === "1080p"
                            ? "border-accent-line bg-accent-soft font-medium text-accent"
                            : "border-rule bg-paper-3 text-muted hover:text-ink"
                        }`}
                      >
                        1080p
                      </button>
                      <button
                        onClick={() => setExportResolution("720p")}
                        aria-pressed={exportResolution === "720p"}
                        className={`num h-7 flex-1 rounded-md border text-[10px] transition-colors ${
                          exportResolution === "720p"
                            ? "border-accent-line bg-accent-soft font-medium text-accent"
                            : "border-rule bg-paper-3 text-muted hover:text-ink"
                        }`}
                      >
                        720p
                      </button>
                    </div>
                  </div>
                )}

                {isExporting && exportProgress && (
                  <div className="space-y-2 bg-paper-3 p-3 rounded-md border border-rule">
                    <div className="flex justify-between text-xs font-mono">
                      <span className="text-accent">{exportProgress.statusText}</span>
                      <span className="font-semibold text-ink">{exportProgress.progressPercent}%</span>
                    </div>
                    <div className="w-full h-2 bg-rule-2 rounded-full overflow-hidden">
                      <div
                        style={{ width: `${exportProgress.progressPercent}%` }}
                        className="h-full bg-accent transition-colors duration-150"
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 border-t border-rule pt-3">
                  <button
                    onClick={() => setIsExportModalOpen(false)}
                    disabled={isExporting}
                    className="btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleStartExport}
                    disabled={isExporting}
                    className="btn-primary"
                  >
                    {isExporting ? (
                      <>
                        <RefreshCw size={13} className="animate-spin" />
                        Rendering…
                      </>
                    ) : (
                      <>
                        <Download size={13} />
                        Render video
                      </>
                    )}
                  </button>
                </div>
              </>
            ) : (
              <div className="space-y-3">
                <div className="space-y-2 rounded-lg border border-rule bg-paper-3 p-3.5 text-[11px] text-ink-2">
                  <p className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                    <FileArchive size={14} className="text-accent" />
                    HyperFrames CLI bundle
                  </p>
                  <p className="leading-relaxed text-muted">
                    A self-contained package you can render headlessly anywhere with the HyperFrames CLI.
                  </p>
                  <ul className="list-disc space-y-1 pl-4 font-mono text-[10px] text-muted">
                    <li><code className="text-accent">index.html</code> deterministic DOM layout</li>
                    <li><code className="text-accent">meta.json</code> aspect, FPS, duration</li>
                    <li><code className="text-accent">STORYBOARD.md</code> + <code className="text-accent">frame.md</code></li>
                    <li><code className="text-accent">render.sh</code> headless render script</li>
                  </ul>
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-rule pt-3">
                  <button
                    onClick={() => setIsExportModalOpen(false)}
                    disabled={isExporting}
                    className="btn-secondary"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleExportZipBundle}
                    disabled={isExporting}
                    className="btn-primary"
                  >
                    {isExporting ? (
                      <>
                        <RefreshCw size={13} className="animate-spin" />
                        Packaging…
                      </>
                    ) : (
                      <>
                        <Download size={13} />
                        Download .zip
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}
        </div>
      </Modal>

      {/* ── BYOK settings ── */}
      <Modal
        open={isByokModalOpen}
        onClose={() => setIsByokModalOpen(false)}
        title="AI director keys"
        description="Bring your own provider key. Keys stay in this browser."
        icon={<Key size={15} />}
        size="md"
      >
        <div className="space-y-4">

            <div className="space-y-1 rounded-md border border-rule bg-paper-3 p-3 text-[11px] leading-5 text-muted">
              <p className="font-medium text-ink">Free Gemini key</p>
              <p>Create a key in Google AI Studio in a few seconds.</p>
              <a
                href="https://aistudio.google.com/app/apikey"
                target="_blank"
                rel="noreferrer"
                className="text-accent hover:underline flex items-center gap-1 font-mono text-[11px] pt-1"
              >
                <span>Get Free Gemini Key (aistudio.google.com)</span>
                <ExternalLink size={11} />
              </a>
            </div>

            <div className="space-y-3">
              <div>
                <label className="ui-label" htmlFor="byok-provider">Provider</label>
                <select
                  id="byok-provider"
                  value={byokSettings.provider}
                  onChange={(e) => setByokState({ ...byokSettings, provider: e.target.value as any })}
                  className="ui-input"
                >
                  <option value="gemini">Google Gemini (Default: gemini-3.8-flash)</option>
                  <option value="openai">OpenAI (gpt-4o / gpt-4o-mini)</option>
                  <option value="anthropic">Anthropic (Claude 3.5 Sonnet)</option>
                  <option value="groq">Groq (Llama 3.3 70B / Ultra-Fast)</option>
                  <option value="openrouter">OpenRouter (Groq / Open Weights)</option>
                  <option value="local_cli">Local CLI Bridge (FastAPI @ localhost)</option>
                </select>
              </div>

              <div>
                <label className="ui-label" htmlFor="byok-key">API key</label>
                <input
                  id="byok-key"
                  type="password"
                  placeholder="AIzaSy… or sk-…"
                  value={byokSettings.apiKey}
                  onChange={(e) => setByokState({ ...byokSettings, apiKey: e.target.value })}
                  className="ui-input num font-mono text-[11px]"
                />
              </div>

              {/* Gemini Model Selector with Auto-Discovery & Fallback Cascade */}
              {byokSettings.provider === "gemini" && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="ui-label" htmlFor="byok-model">Gemini model</label>
                    <button
                      type="button"
                      onClick={() => setIsCustomModel(!isCustomModel)}
                      className="text-[10px] text-accent hover:underline font-mono"
                    >
                      {isCustomModel ? "Pick from verified" : "+ Custom Model ID"}
                    </button>
                  </div>

                  {isCustomModel ? (
                    <input
                      id="byok-model"
                      type="text"
                      placeholder="e.g. gemini-3.8-flash"
                      value={byokSettings.model || ""}
                      onChange={(e) => setByokState({ ...byokSettings, model: e.target.value })}
                      className="ui-input num font-mono text-[11px]"
                    />
                  ) : (
                    <select
                      id="byok-model"
                      value={byokSettings.model || "gemini-3.8-flash"}
                      onChange={(e) => setByokState({ ...byokSettings, model: e.target.value })}
                      className="ui-input num font-mono text-[11px]"
                    >
                      {(byokSettings.discoveredModels && byokSettings.discoveredModels.length > 0
                        ? byokSettings.discoveredModels
                        : GEMINI_MODEL_CASCADE
                      ).map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  )}
                  <p className="text-[10px] text-faint mt-1">
                    Auto-fallback cascade enabled: tries modern flash models first with x-goog-api-key header.
                  </p>
                </div>
              )}

              {byokStatusText && (
                <div className="num break-words rounded-md border border-rule bg-paper-3 px-2.5 py-2 font-mono text-[10.5px] leading-5 text-ink-2">
                  {byokStatusText}
                </div>
              )}
            </div>

            <div className="flex flex-col-reverse items-stretch justify-between gap-2 border-t border-rule pt-3 sm:flex-row sm:items-center">
              <button
                onClick={() => {
                  setByokState({ provider: "gemini", apiKey: "" });
                  saveByokSettings({ provider: "gemini", apiKey: "" });
                  setByokStatusText("Cleared. Running on free rules.");
                }}
                className="btn-danger justify-center"
              >
                Clear key
              </button>
              <button
                onClick={handleTestAndSaveKey}
                disabled={isTestingKey}
                className="btn-primary"
              >
                {isTestingKey && <RefreshCw size={12} className="animate-spin" />}
                {byokSettings.provider === "gemini" ? "Verify key" : "Test and save"}
              </button>
            </div>
        </div>
      </Modal>

      {/* Checkpoints History & Snapshot Modal (Phase 6) */}
      <CheckpointHistoryModal
        isOpen={isCheckpointModalOpen}
        onClose={() => setIsCheckpointModalOpen(false)}
        activeProject={activeProject}
        currentTimeline={timelineState}
        onRestoreTimeline={(tl) => {
          storeSetTimeline(tl);
          storeSelectClip(tl.clips?.[0]?.id || null);
        }}
        onRestored={() => {
          if (activeProject) loadProjectTimeline(activeProject.id);
        }}
      />

      {/* Slide-over Brand Kits Drawer */}
      <BrandKitsDrawer
        isOpen={isBrandKitOpen}
        onClose={() => setIsBrandKitOpen(false)}
        activeProject={activeProject}
      />

      {/* Contract Verification Modal */}
      {activeProject && (
        <HyperFramesLintModal
          isOpen={isLintModalOpen}
          onClose={() => setIsLintModalOpen(false)}
          projectId={activeProject.id}
        />
      )}

      {/* Settings Doctor Modal */}
      <SettingsDoctorModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />

      <CommandPalette
        open={isCommandOpen}
        onClose={() => setIsCommandOpen(false)}
        actions={commandActions}
        placeholder="Search commands, panels, exports…"
      />

      {/* Delete asset confirmation */}
      <Modal
        open={Boolean(pendingAssetDelete)}
        onClose={() => setPendingAssetDelete(null)}
        title="Delete asset?"
        description={pendingAssetDelete?.filename}
        icon={<Trash2 size={15} />}
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setPendingAssetDelete(null)} className="btn-secondary">
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                const asset = pendingAssetDelete;
                setPendingAssetDelete(null);
                if (asset) await handleDeleteAsset(asset.id || asset.filename);
              }}
              className="btn-primary bg-error text-white hover:bg-error/90"
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-[11.5px] leading-5 text-muted">
          The file stays on disk, but any clips using it will need to be re-linked.
        </p>
      </Modal>

      {/* Local notice — replaces blocking alerts */}
      {notice && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-4 right-4 z-[500] flex max-w-[380px] items-start gap-2.5 rounded-lg border bg-paper-3 px-3 py-2.5 shadow-[0_20px_48px_-16px_rgba(0,0,0,0.9)] ${
            notice.tone === "error" ? "border-error/40" : "border-rule-2"
          }`}
        >
          {notice.tone === "error" ? (
            <AlertCircle size={14} className="mt-0.5 shrink-0 text-error" />
          ) : (
            <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-success" />
          )}
          <p className="min-w-0 flex-1 text-[11.5px] leading-5 text-ink-2">{notice.text}</p>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="ui-icon-btn -mr-1 -mt-1 h-6 w-6 shrink-0"
            aria-label="Dismiss message"
          >
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  );
};
