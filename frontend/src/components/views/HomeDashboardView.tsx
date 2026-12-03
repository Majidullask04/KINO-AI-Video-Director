"use client";

import React, { useState, useRef } from "react";
import {
  Search,
  Plus,
  Home as HomeIcon,
  Palette,
  Download,
  Sparkles,
  Settings,
  ArrowUp,
  Video,
  List,
  Film,
  ChevronRight,
  MoreHorizontal,
} from "lucide-react";
import { Project } from "@/types";
import { BrandLogo, SearchingLogo } from "../BrandLogo";
import { BrandKitsDrawer } from "../BrandKitsDrawer";
import { SettingsDoctorModal } from "../SettingsDoctorModal";
import { deleteProject, checkBackendAvailability } from "@/lib/storage-adapter";

interface HomeDashboardViewProps {
  projects: Project[];
  activeProject: Project | null;
  onSelectProject: (p: Project) => void;
  onOpenStudio: () => void;
  onCreateNewProject: (prompt: string, cuts: string[]) => Promise<void>;
  onRefreshProjects: () => void;
}

export const HomeDashboardView: React.FC<HomeDashboardViewProps> = ({
  projects,
  activeProject,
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
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [starterMode, setStarterMode] = useState<"make" | "record" | "script">("make");
  const [isBackendOnline, setIsBackendOnline] = useState<boolean>(false);
  const homeFileInputRef = useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    checkBackendAvailability().then(setIsBackendOnline);
  }, []);

  const handleHomeFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      const names = Array.from(files).map((f) => f.name).join(", ");
      setPromptText((prev) => (prev ? `${prev} (Footage: ${names})` : `Direct production with local clips: ${names}`));
    }
  };

  const toggleCut = (cut: string) => {
    if (selectedCuts.includes(cut)) {
      setSelectedCuts(selectedCuts.filter((c) => c !== cut));
    } else {
      setSelectedCuts([...selectedCuts, cut]);
    }
  };

  const handleLetsGo = async () => {
    setIsCreating(true);
    try {
      await onCreateNewProject(promptText || "Untitled Production", selectedCuts);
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
    onRefreshProjects();
  };

  const filteredProjects = projects.filter((p) =>
    p.title.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <div className="w-full h-screen bg-paper p-3 flex gap-3 text-ink overflow-hidden select-none">
      {/* 1. Left Navigation Panel */}
      <aside className="w-[240px] bg-paper-2 border border-rule flex flex-col justify-between p-4 shrink-0 overflow-y-auto">
        <div className="space-y-5">
          {/* Logo & Quick Actions */}
          <div className="flex items-center justify-between pb-2 border-b border-rule">
            <BrandLogo />
            <div className="flex items-center gap-1 text-muted">
              <button
                onClick={() => setSearchQuery(searchQuery ? "" : " ")}
                className="w-7 h-7 hover:bg-paper-3 hover:text-ink flex items-center justify-center transition-colors rounded"
                title="Search projects"
              >
                <SearchingLogo size={15} active={searchQuery !== ""} />
              </button>
              <button
                onClick={handleLetsGo}
                className="w-7 h-7 hover:bg-paper-3 hover:text-ink flex items-center justify-center transition-colors"
                title="New project"
              >
                <Plus size={15} />
              </button>
            </div>
          </div>

          {/* Search Input when activated */}
          {searchQuery !== "" && (
            <div className="relative">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search projects..."
                autoFocus
                className="w-full bg-paper-3 border border-rule focus:border-accent px-3 py-1.5 text-xs text-ink placeholder-muted outline-none"
              />
            </div>
          )}

          {/* Primary Nav Links */}
          <nav className="space-y-1">
            <button className="w-full flex items-center justify-start gap-2.5 px-3 py-2 bg-paper-3 text-ink font-medium text-xs border border-rule">
              <HomeIcon size={14} className="text-accent" />
              <span>Home</span>
            </button>
            <button
              onClick={() => setIsBrandKitOpen(true)}
              className="w-full flex items-center justify-start gap-2.5 px-3 py-2 text-muted hover:text-ink hover:bg-paper-3/60 text-xs transition-colors"
            >
              <Palette size={14} />
              <span>Brand kits</span>
            </button>
          </nav>

          {/* Projects Folder & List */}
          <div className="pt-3 border-t border-rule">
            <div className="flex items-center justify-between px-2 text-xs font-medium text-muted mb-2">
              <span>Projects</span>
              <span className="text-xs tabular-nums text-muted">{filteredProjects.length}</span>
            </div>

            <div className="space-y-1">
              {filteredProjects.map((p) => {
                const isActive = activeProject?.id === p.id;
                return (
                  <button
                    key={p.id}
                    onClick={() => {
                      onSelectProject(p);
                      onOpenStudio();
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2 text-xs transition-colors ${
                      isActive
                        ? "bg-paper-3 text-ink font-medium border border-rule"
                        : "text-muted hover:text-ink hover:bg-paper-3/50"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-4 h-4 bg-paper border border-rule shrink-0 flex items-center justify-center">
                        <Video size={10} className={isActive ? "text-accent" : "text-muted"} />
                      </div>
                      <span className="truncate">{p.title}</span>
                    </div>
                    <span className="text-xs text-muted tabular-nums shrink-0">
                      {p.duration ? `${p.duration}s` : "12s"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Left Bottom Section Links */}
        <div className="space-y-1 pt-3 border-t border-rule text-muted">
          <button
            onClick={onRefreshProjects}
            className="w-full flex items-center justify-start gap-2 px-3 py-2 hover:bg-paper-3 hover:text-ink text-xs transition-colors"
          >
            <Download size={13} className="text-accent" />
            <span>Refresh projects</span>
          </button>

          <button
            onClick={() => setIsSettingsOpen(true)}
            className="w-full flex items-center justify-start gap-2 px-3 py-2 text-xs hover:text-ink hover:bg-paper-3 transition-colors"
          >
            <Settings size={13} />
            <span>Settings</span>
          </button>
        </div>
      </aside>

      {/* 2. Main Dashboard Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Header */}
        <header className="h-14 flex items-center justify-between px-4 shrink-0 border-b border-rule mb-3">
          <div className="flex items-center gap-3">
            <span className="text-xs px-2.5 py-1 border border-rule bg-paper-2 text-ink-2">
              {isBackendOnline ? "Local Engine Online" : "Browser Mode (Free)"}
            </span>
          </div>
          <h1 className="text-xl font-light tracking-tight text-ink">
            New production
          </h1>
          <button
            onClick={onOpenStudio}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-paper-2 hover:bg-paper-3 border border-rule hover:border-rule-2 text-xs font-medium text-ink transition-colors"
          >
            <span>Open Studio</span>
            <ChevronRight size={13} />
          </button>
        </header>

        {/* Content Area: Center Starter Card + Right Projects Grid */}
        <div className="flex-1 flex gap-3 min-h-0 overflow-hidden">
          {/* A. Center Starter Card */}
          <div className="w-[396px] bg-paper-2 border border-rule p-5 flex flex-col justify-between shrink-0 overflow-y-auto">
            <div className="space-y-4">
              {/* Top Mode Segmented Switch (Make / Clip / Script) */}
              <div className="grid grid-cols-3 gap-1 bg-paper p-1 border border-rule">
                <button
                  onClick={() => setStarterMode("make")}
                  className={`text-xs py-1.5 px-2.5 flex items-center justify-center gap-1.5 transition-colors font-medium ${
                    starterMode === "make"
                      ? "bg-accent text-accent-ink font-semibold"
                      : "text-muted hover:text-ink"
                  }`}
                  title="Prompt to Video"
                >
                  <Sparkles size={12} />
                  <span>Make</span>
                </button>
                <button
                  onClick={() => {
                    setStarterMode("record");
                    homeFileInputRef.current?.click();
                  }}
                  className={`py-1.5 px-2.5 text-xs transition-colors flex items-center justify-center gap-1.5 font-medium ${
                    starterMode === "record"
                      ? "bg-accent text-accent-ink font-semibold"
                      : "text-muted hover:text-ink"
                  }`}
                  title="Upload local video or audio clip"
                >
                  <Video size={12} />
                  <span>Clip</span>
                </button>
                <button
                  onClick={() => setStarterMode("script")}
                  className={`py-1.5 px-2.5 text-xs transition-colors flex items-center justify-center gap-1.5 font-medium ${
                    starterMode === "script"
                      ? "bg-accent text-accent-ink font-semibold"
                      : "text-muted hover:text-ink"
                  }`}
                  title="Script-First Direction"
                >
                  <List size={12} />
                  <span>Script</span>
                </button>
              </div>

              {/* Textarea Input Box */}
              <div className="bg-paper-3 border border-rule p-4 flex flex-col justify-between min-h-[184px] focus-within:border-accent transition-colors">
                <input
                  type="file"
                  ref={homeFileInputRef}
                  onChange={handleHomeFileSelect}
                  multiple
                  accept="video/*,audio/*,image/*"
                  className="hidden"
                />
                <textarea
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  placeholder={
                    starterMode === "make"
                      ? "Describe your video, paste a brief, or outline your scenes..."
                      : starterMode === "record"
                      ? "Drop local footage or click + to attach video/audio clips..."
                      : "Write your voiceover or dialogue script..."
                  }
                  rows={5}
                  className="w-full bg-transparent text-sm text-ink placeholder-muted resize-none outline-none leading-relaxed"
                />

                {/* Bottom Row Inside Box */}
                <div className="flex items-center justify-between pt-2 border-t border-rule">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => homeFileInputRef.current?.click()}
                      className="w-7 h-7 bg-paper-2 hover:bg-paper border border-rule text-muted hover:text-ink flex items-center justify-center transition-colors"
                      title="Upload local media into assets/"
                    >
                      <Plus size={13} />
                    </button>

                    <button
                      onClick={() => setIsBrandKitOpen(true)}
                      className="text-xs py-1 px-2.5 bg-paper-2 hover:bg-paper border border-rule flex items-center gap-1.5 text-muted hover:text-ink transition-colors"
                    >
                      <Palette size={11} className="text-accent" />
                      <span>Brand kit</span>
                    </button>
                  </div>

                  <button
                    onClick={handleLetsGo}
                    disabled={isCreating}
                    className="w-7 h-7 bg-accent hover:bg-accent-hover text-accent-ink flex items-center justify-center transition-colors"
                    title="Create project"
                  >
                    <ArrowUp size={14} />
                  </button>
                </div>
              </div>

              {/* Your cuts (optional) */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted">
                  <Film size={12} />
                  <span>Scene structure</span>
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {["Hook", "Proof", "Turn", "CTA"].map((cut) => {
                    const isSelected = selectedCuts.includes(cut);
                    return (
                      <button
                        key={cut}
                        onClick={() => toggleCut(cut)}
                        className={`py-2 text-xs font-medium border text-center transition-colors ${
                          isSelected
                            ? "bg-paper-3 border-accent text-accent"
                            : "bg-paper border-rule text-muted hover:text-ink"
                        }`}
                      >
                        {cut}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Bottom Primary Action */}
            <div className="pt-4 space-y-2.5">
              <button
                onClick={handleLetsGo}
                disabled={isCreating}
                className="w-full bg-accent hover:bg-accent-hover text-accent-ink font-semibold text-sm py-3 flex items-center justify-center gap-2 transition-colors"
              >
                {isCreating ? (
                  <span>Scaffolding KINO Project...</span>
                ) : (
                  <span>Create &amp; Open Studio</span>
                )}
              </button>

              <div className="flex items-center justify-between text-xs text-muted px-1">
                <span>Configure Gemini, OpenAI, or Groq keys</span>
                <button
                  onClick={() => setIsSettingsOpen(true)}
                  className="text-ink-2 hover:text-accent underline font-medium"
                >
                  Add key
                </button>
              </div>
            </div>
          </div>

          {/* B. Right Projects Grid */}
          <div className="flex-1 bg-paper-2 border border-rule p-5 flex flex-col justify-between overflow-y-auto min-w-0">
            <div className="space-y-4">
              {/* Projects Header */}
              <div className="flex items-center justify-between pb-2 border-b border-rule">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-sm font-medium text-ink">Your Video Productions</h2>
                  <span className="text-xs px-2 py-0.5 bg-paper-3 border border-rule text-muted tabular-nums">
                    {filteredProjects.length}
                  </span>
                </div>
              </div>

              {/* Visual Project Cards Grid */}
              {filteredProjects.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-12 text-center border border-rule bg-paper-3 space-y-3">
                  <div className="w-12 h-12 bg-paper border border-rule flex items-center justify-center text-muted">
                    <Film size={20} />
                  </div>
                  <div>
                    <h4 className="text-xs font-semibold text-ink">No video productions found</h4>
                    <p className="text-xs text-muted mt-1">
                      Enter a video description or click Create &amp; Open Studio to begin.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
                  {filteredProjects.map((p) => {
                    return (
                      <div
                        key={p.id}
                        onClick={() => {
                          onSelectProject(p);
                          onOpenStudio();
                        }}
                        className="group bg-paper-3 border border-rule hover:border-rule-2 overflow-hidden cursor-pointer transition-colors flex flex-col min-w-0"
                      >
                        {/* Aspect Ratio Video Preview Area */}
                        <div className="w-full aspect-video bg-paper relative overflow-hidden flex items-center justify-center border-b border-rule">
                          <div className="w-10 h-10 bg-paper-2 border border-rule group-hover:bg-accent group-hover:text-accent-ink group-hover:border-accent flex items-center justify-center transition-colors">
                            <Video size={16} />
                          </div>
                          <div className="absolute top-2 left-2">
                            <span className="text-xs tabular-nums text-ink bg-paper-2 border border-rule px-1.5 py-0.5">
                              {p.aspect_ratio || "16:9"}
                            </span>
                          </div>
                          <div className="absolute bottom-2 right-2">
                            <span className="text-xs tabular-nums text-muted bg-paper-2 border border-rule px-1.5 py-0.5">
                              {p.duration ? `${p.duration}s` : "12s"}
                            </span>
                          </div>
                        </div>

                        {/* Title & Metadata & Action */}
                        <div className="p-3 flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <h3 className="text-xs font-medium text-ink group-hover:text-accent transition-colors truncate">
                              {p.title}
                            </h3>
                            <div className="flex items-center gap-2 mt-1 text-xs text-muted tabular-nums">
                              <span>{p.duration ? `${p.duration}s` : "12s"}</span>
                              <span>{p.aspect_ratio || "16:9"}</span>
                            </div>
                          </div>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (window.confirm(`Delete project "${p.title}" from disk?`)) {
                                handleArchiveProject(p.id);
                              }
                            }}
                            className="w-6 h-6 hover:bg-paper text-muted hover:text-error flex items-center justify-center transition-colors shrink-0"
                            title="Delete project"
                          >
                            <MoreHorizontal size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Bottom App Status Bar */}
            <div className="flex items-center justify-between pt-4 border-t border-rule text-xs">
              <span className="text-xs text-muted">
                KINO Studio: Deterministic Local NLE
              </span>

              <button
                onClick={() => setIsSettingsOpen(true)}
                className="text-xs text-muted hover:text-ink px-2.5 py-1 hover:bg-paper-3 transition-colors"
              >
                Engine Settings
              </button>
            </div>
          </div>
        </div>
      </main>

      {/* Brand Kit Slide-Over Drawer */}
      <BrandKitsDrawer
        isOpen={isBrandKitOpen}
        onClose={() => setIsBrandKitOpen(false)}
        activeProject={activeProject || projects[0] || null}
        onBrandKitSaved={onRefreshProjects}
      />

      {/* Settings & Doctor Modal */}
      <SettingsDoctorModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
};
