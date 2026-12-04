"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Search,
  Plus,
  Home as HomeIcon,
  Palette,
  Sparkles,
  Settings,
  ArrowRight,
  Video,
  FileText,
  Film,
  Trash2,
  RefreshCw,
  Check,
  Loader2,
  Cpu,
  X,
  ArrowUpRight,
} from "lucide-react";
import { Project } from "@/types";
import { BrandLogo } from "../BrandLogo";
import { HairlineFigure } from "../HairlineFigure";
import { Modal } from "../ui/Modal";
import { BrandKitsDrawer } from "../BrandKitsDrawer";
import { SettingsDoctorModal } from "../SettingsDoctorModal";
import { deleteProject, checkBackendAvailability } from "@/lib/storage-adapter";
import { ingestUrlStream } from "@/lib/ffmpeg-skills";
import { useStudioStore } from "@/store/useStudioStore";

interface HomeDashboardViewProps {
  projects: Project[];
  activeProject: Project | null;
  isLoadingProjects?: boolean;
  projectsError?: string | null;
  onSelectProject: (p: Project) => void;
  onOpenStudio: () => void;
  onCreateNewProject: (prompt: string, cuts: string[]) => Promise<void>;
  onRefreshProjects: () => void | Promise<void>;
}

const STORY_BEATS = ["Hook", "Proof", "Turn", "CTA"] as const;

const MODES = [
  { id: "make", label: "Make", icon: Sparkles, placeholder: "Describe the film. A product launch, a 30-second story, a scene in three beats…" },
  { id: "record", label: "Footage", icon: Video, placeholder: "Attach footage, then describe the cut. KINO will index clips, beats, and energy." },
  { id: "script", label: "Script", icon: FileText, placeholder: "Paste a script or voiceover. The director will shape it into timed scenes." },
] as const;

function monogram(title: string) {
  const clean = title.replace(/[^a-zA-Z0-9 ]/g, "").trim();
  return (clean[0] || "K").toUpperCase();
}

export const HomeDashboardView: React.FC<HomeDashboardViewProps> = ({
  projects,
  activeProject,
  isLoadingProjects = false,
  projectsError = null,
  onSelectProject,
  onOpenStudio,
  onCreateNewProject,
  onRefreshProjects,
}) => {
  const [promptText, setPromptText] = useState<string>("");
  const [selectedCuts, setSelectedCuts] = useState<string[]>(["Hook", "Proof", "Turn", "CTA"]);
  const [isBrandKitOpen, setIsBrandKitOpen] = useState<boolean>(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [isCreating, setIsCreating] = useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [pendingDelete, setPendingDelete] = useState<Project | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [starterMode, setStarterMode] = useState<"make" | "record" | "script">("make");
  const [isBackendOnline, setIsBackendOnline] = useState<boolean>(false);
  const [isDraggingOver, setIsDraggingOver] = useState<boolean>(false);

  const homeFileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const mobileSearchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    checkBackendAvailability().then(setIsBackendOnline);
  }, []);

  const focusComposer = useCallback(() => {
    composerRef.current?.focus();
    composerRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, []);

  const openSearch = useCallback(() => {
    if (window.matchMedia("(max-width: 1023px)").matches) {
      setIsSearchOpen(true);
    } else {
      searchRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (!isSearchOpen) return;
    const frame = requestAnimationFrame(() => mobileSearchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isSearchOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openSearch();
      }
      if (event.key === "Escape") {
        setIsSearchOpen(false);
        setSearchQuery("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openSearch]);

  const handleHomeFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const names = Array.from(files).map((f) => f.name).join(", ");
      setStarterMode("record");
      setPromptText((prev) =>
        prev ? `${prev} (Footage: ${names})` : `Cut a film from local footage: ${names}`
      );
    }
  };

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingOver(false);
    if (event.dataTransfer.files?.length) {
      const names = Array.from(event.dataTransfer.files).map((f) => f.name).join(", ");
      setStarterMode("record");
      setPromptText((prev) =>
        prev ? `${prev} (Footage: ${names})` : `Cut a film from local footage: ${names}`
      );
    }
  };

  const toggleCut = (cut: string) => {
    setSelectedCuts((prev) =>
      prev.includes(cut) ? prev.filter((item) => item !== cut) : [...prev, cut]
    );
  };

  const handleLetsGo = async () => {
    if (isCreating) return;
    setIsCreating(true);
    try {
      const trimmed = promptText.trim();
      const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
      await onCreateNewProject(
        isUrl ? "URL Media Import" : trimmed || "Untitled Production",
        selectedCuts
      );
      if (isUrl) {
        const latestProjId = useStudioStore.getState().timeline?.projectId || activeProject?.id;
        if (latestProjId) {
          await ingestUrlStream(latestProjId, trimmed, { autoAddToTimeline: true }, () => { });
        }
      }
      onOpenStudio();
    } catch (e) {
      console.error("Error creating project:", e);
    } finally {
      setIsCreating(false);
    }
  };

  const handleArchiveProject = async (projectId: string) => {
    try {
      await deleteProject(projectId);
    } catch (e) {
      console.warn("Failed to delete project:", e);
    }
    await onRefreshProjects();
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await onRefreshProjects();
    } finally {
      window.setTimeout(() => setIsRefreshing(false), 500);
    }
  };

  const filteredProjects = projects.filter((p) =>
    p.title.toLowerCase().includes(searchQuery.trim().toLowerCase())
  );

  const activeMode = MODES.find((mode) => mode.id === starterMode) || MODES[0];

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-paper text-ink">
      {/* Compact top bar */}
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-rule bg-paper-2 px-3 lg:hidden">
        <BrandLogo />
        <div className="flex items-center gap-1">
          <button type="button" onClick={openSearch} className="ui-icon-btn" aria-label="Search productions">
            <Search size={15} />
          </button>
          <button type="button" onClick={focusComposer} className="ui-icon-btn" aria-label="New production">
            <Plus size={16} />
          </button>
          <button type="button" onClick={() => setIsSettingsOpen(true)} className="ui-icon-btn" aria-label="Engine settings">
            <Settings size={15} />
          </button>
        </div>
      </header>

      {isSearchOpen && (
        <div className="flex shrink-0 items-center gap-2 border-b border-rule bg-paper-2 px-3 py-2 lg:hidden">
          <Search size={14} className="text-faint" />
          <input
            ref={mobileSearchRef}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search productions…"
            className="h-8 min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-faint"
          />
          <button
            type="button"
            onClick={() => {
              setIsSearchOpen(false);
              setSearchQuery("");
            }}
            className="ui-icon-btn h-7 w-7"
            aria-label="Close search"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* Sidebar */}
        <aside className="hidden w-[236px] shrink-0 flex-col border-r border-rule bg-paper-2 lg:flex">
          <div className="flex h-14 items-center justify-between border-b border-rule px-4">
            <BrandLogo />
            <span className="ui-chip">LOCAL</span>
          </div>

          <div className="p-3">
            <button type="button" onClick={focusComposer} className="btn-primary w-full">
              <Plus size={14} />
              New production
            </button>
          </div>

          <nav className="space-y-0.5 px-2">
            <button
              type="button"
              className="flex h-8 w-full items-center gap-2.5 rounded-md border border-transparent bg-paper-3 px-2.5 text-left text-[12px] font-medium text-ink"
            >
              <HomeIcon size={14} className="text-accent" />
              Home
            </button>
            <button
              type="button"
              onClick={() => setIsBrandKitOpen(true)}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[12px] text-muted transition-colors hover:bg-paper-3 hover:text-ink"
            >
              <Palette size={14} />
              Brand kits
            </button>
          </nav>

          <div className="mt-4 flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between px-4 pb-1.5">
              <span className="text-[10px] text-faint">Recent</span>
              <span className="font-mono text-[10px] tabular-nums text-faint">{filteredProjects.length}</span>
            </div>
            <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
              {filteredProjects.length === 0 ? (
                <p className="px-2.5 py-3 text-[11px] leading-5 text-faint">
                  No productions yet. Start one above.
                </p>
              ) : (
                filteredProjects.map((p) => {
                  const isActive = activeProject?.id === p.id;
                  return (
                    <div
                      key={p.id}
                      className={`group flex items-center gap-2 rounded-md border px-2 py-1.5 transition-colors ${isActive
                          ? "border-rule-2 bg-paper-3"
                          : "border-transparent hover:border-rule hover:bg-paper-3/60"
                        }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onSelectProject(p);
                          onOpenStudio();
                        }}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <span
                          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] border font-mono text-[10px] font-semibold ${isActive
                              ? "border-accent-line bg-accent-soft text-accent"
                              : "border-rule bg-paper text-muted"
                            }`}
                        >
                          {monogram(p.title)}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[11.5px] font-medium text-ink-2 group-hover:text-ink">
                            {p.title}
                          </span>
                          <span className="block font-mono text-[10px] tabular-nums text-faint">
                            {p.duration ? `${p.duration.toFixed(1)}s` : "12.0s"} · {p.aspect_ratio || "16:9"}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setPendingDelete(p);
                        }}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-faint opacity-0 transition-colors hover:bg-error/10 hover:text-error focus-visible:opacity-100 group-hover:opacity-100"
                        aria-label={`Delete ${p.title}`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="border-t border-rule p-2">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="btn-ghost h-8 w-full justify-start px-2.5"
            >
              <RefreshCw size={13} className={isRefreshing ? "animate-spin" : ""} />
              {isRefreshing ? "Refreshing…" : "Refresh projects"}
            </button>
            <button
              type="button"
              onClick={() => setIsSettingsOpen(true)}
              className="btn-ghost h-8 w-full justify-start px-2.5"
            >
              <Settings size={13} />
              Settings
            </button>
            <div className="mt-1 flex items-center justify-between rounded-md border border-rule bg-paper px-2.5 py-2">
              <span className="flex items-center gap-1.5 font-mono text-[10px] text-muted">
                <span className={`ui-status-dot ${isBackendOnline ? "is-live" : ""}`} />
                {isBackendOnline ? "Local engine" : "Browser storage"}
              </span>
              <span className="font-mono text-[10px] text-faint">30 FPS</span>
            </div>
          </div>
        </aside>

        {/* Main */}
        <main className="min-w-0 flex-1 overflow-y-auto overflow-x-clip">
          <div className="mx-auto w-full max-w-[1440px] px-4 py-5 lg:px-6 lg:py-6">
            {/* Page header */}
            <header className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="mb-1.5 flex items-center gap-2">
                  <span className="text-[10px] text-faint">
                    {isBackendOnline ? "Local engine" : "Browser storage"}
                  </span>
                  <span className="h-px w-6 bg-rule" />
                  <span className="text-[10px] text-faint">
                    {new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                  </span>
                </div>
                <h1 className="text-[26px] font-medium leading-8 tracking-[-0.02em] text-ink">
                  Productions
                </h1>
                <p className="mt-1 text-[12.5px] text-muted">
                  Write the brief, attach footage, and let the director cut.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative hidden sm:block">
                  <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
                  <input
                    ref={searchRef}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search productions"
                    className="ui-input h-8 w-[220px] pl-8 pr-14 text-[11.5px]"
                  />
                  <kbd className="ui-kbd absolute right-2 top-1/2 -translate-y-1/2">⌘K</kbd>
                </div>
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(true)}
                  className="ui-icon-btn border border-rule bg-paper-2"
                  aria-label="Open engine settings"
                >
                  <Settings size={14} />
                </button>
              </div>
            </header>

            {projectsError && (
              <div
                role="alert"
                className="mb-4 flex flex-col gap-2 rounded-lg border border-error/30 bg-error-soft px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex items-start gap-2">
                  <span className="mt-1.5 ui-status-dot is-error" />
                  <p className="text-[12px] leading-5 text-ink-2">{projectsError}</p>
                </div>
                <button type="button" onClick={handleRefresh} className="btn-secondary h-7 self-start px-2.5 sm:self-auto">
                  <RefreshCw size={12} />
                  Retry
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(340px,420px)_minmax(0,1fr)]">
              {/* Composer */}
              <section aria-labelledby="composer-title" className="min-w-0">
                <div className="ui-panel overflow-hidden">
                  <div className="flex items-center justify-between border-b border-rule px-4 py-3">
                    <div>
                      <h2 id="composer-title" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                        Start a production
                      </h2>
                      <p className="mt-0.5 text-[11px] text-muted">One brief. One cut. No timeline math.</p>
                    </div>
                    <span className="ui-chip">
                      <Cpu size={10} />
                      {isBackendOnline ? "Local engine" : "Browser storage"}
                    </span>
                  </div>

                  <div className="p-3">
                    <div className="ui-seg mb-3 flex w-full" role="group" aria-label="Production mode">
                      {MODES.map((mode) => {
                        const Icon = mode.icon;
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => setStarterMode(mode.id)}
                            aria-pressed={starterMode === mode.id}
                            className="ui-seg-item flex-1"
                          >
                            <Icon size={12} />
                            {mode.label}
                          </button>
                        );
                      })}
                    </div>

                    <div
                      onDragOver={(event) => {
                        event.preventDefault();
                        setIsDraggingOver(true);
                      }}
                      onDragLeave={() => setIsDraggingOver(false)}
                      onDrop={handleDrop}
                      className={`rounded-md border bg-paper-3 p-3 transition-colors ${isDraggingOver ? "border-accent" : "border-rule focus-within:border-rule-2"
                        }`}
                    >
                      <input
                        type="file"
                        ref={homeFileInputRef}
                        onChange={handleHomeFileSelect}
                        multiple
                        accept="video/*,audio/*,image/*"
                        className="hidden"
                      />
                      <textarea
                        ref={composerRef}
                        value={promptText}
                        onChange={(e) => setPromptText(e.target.value)}
                        onKeyDown={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                            event.preventDefault();
                            handleLetsGo();
                          }
                        }}
                        placeholder={activeMode.placeholder}
                        rows={5}
                        className="w-full resize-none bg-transparent text-[13px] leading-6 text-ink outline-none placeholder:text-faint"
                      />

                      <div className="flex items-center justify-between border-t border-rule pt-2.5">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => homeFileInputRef.current?.click()}
                            className="ui-icon-btn h-7 w-7 border border-rule bg-paper-2"
                            aria-label="Attach local media"
                            title="Attach local media"
                          >
                            <Plus size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsBrandKitOpen(true)}
                            className="flex h-7 items-center gap-1.5 rounded-md border border-rule bg-paper-2 px-2 text-[11px] text-muted transition-colors hover:border-rule-2 hover:text-ink"
                          >
                            <Palette size={11} />
                            Brand kit
                          </button>
                        </div>
                        <span className="hidden font-mono text-[10px] text-faint sm:inline">
                          {isDraggingOver ? "Drop to attach" : "⌘↵ to create"}
                        </span>
                      </div>
                    </div>

                    <div className="mt-4">
                      <div className="mb-2 flex items-center justify-between">
                        <span className="ui-label mb-0">Story structure</span>
                        <span className="font-mono text-[10px] text-faint">{selectedCuts.length}/4 beats</span>
                      </div>
                      <div className="grid grid-cols-4 gap-1.5">
                        {STORY_BEATS.map((cut) => {
                          const isSelected = selectedCuts.includes(cut);
                          return (
                            <button
                              key={cut}
                              type="button"
                              onClick={() => toggleCut(cut)}
                              aria-pressed={isSelected}
                              className={`flex h-8 items-center justify-center gap-1 rounded-md border text-[11px] font-medium transition-colors ${isSelected
                                  ? "border-accent-line bg-accent-soft text-accent"
                                  : "border-rule bg-paper text-muted hover:border-rule-2 hover:text-ink"
                                }`}
                            >
                              {isSelected && <Check size={10} />}
                              {cut}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handleLetsGo}
                      disabled={isCreating}
                      className="btn-primary mt-4 h-10 w-full text-[12.5px]"
                    >
                      {isCreating ? (
                        <>
                          <Loader2 size={14} className="animate-spin" />
                          Creating production…
                        </>
                      ) : (
                        <>
                          Create production
                          <ArrowRight size={14} />
                        </>
                      )}
                    </button>

                    <div className="mt-3 flex items-center justify-between px-0.5">
                      <span className="text-[11px] text-faint">Use your own Gemini or OpenAI key</span>
                      <button
                        type="button"
                        onClick={() => setIsSettingsOpen(true)}
                        className="text-[11px] font-medium text-ink-2 underline decoration-rule-2 underline-offset-2 transition-colors hover:text-accent"
                      >
                        Add key
                      </button>
                    </div>
                  </div>
                </div>

                <div className="mt-3 flex items-center justify-between rounded-md border border-rule bg-paper-2 px-3 py-2">
                  <span className="flex items-center gap-2 text-[11px] text-muted">
                    <Film size={12} className="text-faint" />
                    Deterministic HTML → FFmpeg
                  </span>
                  <span className="font-mono text-[10px] text-faint">NO CLOUD RENDER</span>
                </div>
              </section>

              {/* Productions */}
              <section aria-labelledby="productions-title" className="min-w-0">
                <div className="mb-3 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h2 id="productions-title" className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                      Recent productions
                    </h2>
                    <span className="ui-chip tabular-nums">{filteredProjects.length}</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={isRefreshing}
                    className="btn-ghost h-7 px-2 text-[11px]"
                  >
                    <RefreshCw size={12} className={isRefreshing ? "animate-spin" : ""} />
                    {isRefreshing ? "Refreshing" : "Refresh"}
                  </button>
                </div>

                {isLoadingProjects && projects.length === 0 ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                    {[0, 1, 2, 3].map((item) => (
                      <div key={item} className="ui-panel overflow-hidden">
                        <div className="ui-skeleton aspect-video rounded-none" />
                        <div className="space-y-2 p-3">
                          <div className="ui-skeleton h-3 w-3/4" />
                          <div className="ui-skeleton h-2.5 w-1/2" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : filteredProjects.length === 0 ? (
                  <div className="ui-empty min-h-[340px]">
                    <HairlineFigure kind="riffle" label="No productions yet" showCaption={false} />
                    <div>
                      <h3 className="ui-empty-title">
                        {searchQuery ? "No matching productions" : "The first cut is yours"}
                      </h3>
                      <p className="ui-empty-copy mt-1">
                        {searchQuery
                          ? "Try a different title, or clear the search to see everything."
                          : "Describe a film in the composer and KINO will build the first timeline."}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={searchQuery ? () => setSearchQuery("") : focusComposer}
                      className={searchQuery ? "btn-secondary" : "btn-primary"}
                    >
                      {searchQuery ? "Clear search" : <><Plus size={13} /> Start a production</>}
                    </button>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                    {filteredProjects.map((project) => (
                      <article
                        key={project.id}
                        tabIndex={0}
                        role="button"
                        aria-label={`Open ${project.title}`}
                        onClick={() => {
                          onSelectProject(project);
                          onOpenStudio();
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelectProject(project);
                            onOpenStudio();
                          }
                        }}
                        className="group relative flex cursor-pointer flex-col overflow-hidden rounded-lg border border-rule bg-paper-2 transition-colors hover:border-rule-2 focus-visible:border-accent"
                      >
                        <div className="film-strip relative flex aspect-video items-center justify-center overflow-hidden border-b border-rule bg-paper">
                          <span className="select-none text-[38px] font-medium leading-none tracking-[-0.04em] text-ink-3/30">
                            {monogram(project.title)}
                          </span>
                          <span className="absolute left-2 top-2 ui-chip">{project.aspect_ratio || "16:9"}</span>
                          <span className="absolute bottom-2 right-2 ui-chip tabular-nums">
                            {project.duration ? `${project.duration.toFixed(1)}s` : "12.0s"}
                          </span>
                          <span className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded border border-rule bg-paper-2 text-faint opacity-0 transition-opacity group-hover:opacity-100">
                            <ArrowUpRight size={12} />
                          </span>
                        </div>

                        <div className="flex items-start justify-between gap-2 p-3">
                          <div className="min-w-0">
                            <h3 className="truncate text-[12.5px] font-medium text-ink transition-colors group-hover:text-accent">
                              {project.title}
                            </h3>
                            <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-faint">
                              <span>{project.duration ? `${project.duration.toFixed(1)}s` : "12.0s"}</span>
                              <span className="h-0.5 w-0.5 rounded-full bg-faint" />
                              <span>{project.aspect_ratio || "16:9"}</span>
                              {project.version_count ? (
                                <>
                                  <span className="h-0.5 w-0.5 rounded-full bg-faint" />
                                  <span>v{project.version_count}</span>
                                </>
                              ) : null}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(event) => {
                              event.stopPropagation();
                              setPendingDelete(project);
                            }}
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-faint opacity-0 transition-colors hover:bg-error/10 hover:text-error focus-visible:opacity-100 group-hover:opacity-100"
                            aria-label={`Delete ${project.title}`}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </article>
                    ))}
                  </div>
                )}

                <div className="mt-4 flex items-center justify-between border-t border-rule pt-3">
                  <span className="text-[10px] text-faint">KINO Studio · local-first director</span>
                  <button
                    type="button"
                    onClick={() => setIsSettingsOpen(true)}
                    className="text-[10px] text-muted transition-colors hover:text-ink"
                  >
                    Engine settings
                  </button>
                </div>
              </section>
            </div>
          </div>
        </main>
      </div>

      <Modal
        open={Boolean(pendingDelete)}
        onClose={() => setPendingDelete(null)}
        title="Delete production?"
        description={
          pendingDelete
            ? `“${pendingDelete.title}” and its local project files will be removed.`
            : undefined
        }
        icon={<Trash2 size={15} />}
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setPendingDelete(null)} className="btn-secondary">
              Cancel
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!pendingDelete) return;
                const id = pendingDelete.id;
                setPendingDelete(null);
                await handleArchiveProject(id);
              }}
              className="btn-primary bg-error text-white hover:bg-error/90"
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-[11.5px] leading-5 text-muted">
          This cannot be undone. Export the project first if you want to keep a copy.
        </p>
      </Modal>

      <BrandKitsDrawer
        isOpen={isBrandKitOpen}
        onClose={() => setIsBrandKitOpen(false)}
        activeProject={activeProject || projects[0] || null}
        onBrandKitSaved={onRefreshProjects}
      />

      <SettingsDoctorModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
};
