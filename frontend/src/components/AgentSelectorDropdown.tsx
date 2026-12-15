"use client";

import React, { useState, useRef, useEffect } from "react";
import { ChevronDown, Check, Terminal, Cpu, Sparkles, Sliders } from "lucide-react";
import {
  ALL_ENGINE_OPTIONS,
  AgentOptionMeta,
  CliAgentInfo,
  EngineId,
  getEngineDisplayBadge,
} from "@/lib/agent-store";

interface AgentSelectorDropdownProps {
  selectedEngine: EngineId;
  cliAgents: CliAgentInfo[];
  hasApiKey: boolean;
  onSelectEngine: (engine: EngineId) => void;
  onOpenSettings?: () => void;
}

const GROUPS: AgentOptionMeta["group"][] = [
  "Local CLI Agents",
  "Local LLM",
  "Cloud API (BYOK)",
  "Offline",
];

export const AgentSelectorDropdown: React.FC<AgentSelectorDropdownProps> = ({
  selectedEngine,
  cliAgents,
  hasApiKey,
  onSelectEngine,
}) => {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const currentOpt = ALL_ENGINE_OPTIONS.find((o) => o.id === selectedEngine) || ALL_ENGINE_OPTIONS[0];
  const currentBadge = getEngineDisplayBadge(selectedEngine, cliAgents, hasApiKey);

  const getOptionStatus = (opt: AgentOptionMeta): { dotClass: string; text: string } => {
    if (opt.isCli && opt.cliId) {
      const found = cliAgents.find((a) => a.id === opt.cliId);
      if (found?.available) {
        return { dotClass: "bg-[#10B981]", text: "Installed" };
      }
      return { dotClass: "bg-zinc-500", text: "Not found" };
    }
    if (opt.id === "ollama") {
      return { dotClass: "bg-[#10B981]", text: "127.0.0.1" };
    }
    if (opt.id === "rules") {
      return { dotClass: "bg-amber-400", text: "Offline" };
    }
    return hasApiKey
      ? { dotClass: "bg-[#10B981]", text: "Key ready" }
      : { dotClass: "bg-zinc-500", text: "Needs key" };
  };

  const renderGroupIcon = (group: AgentOptionMeta["group"]) => {
    switch (group) {
      case "Local CLI Agents":
        return <Terminal size={11} className="text-[#10B981]" />;
      case "Local LLM":
        return <Cpu size={11} className="text-[#9CA3AF]" />;
      case "Cloud API (BYOK)":
        return <Sparkles size={11} className="text-[#9CA3AF]" />;
      default:
        return <Sliders size={11} className="text-[#9CA3AF]" />;
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-2 bg-[#161B22] hover:bg-[#1C222B] border border-white/[0.08] hover:border-white/[0.16] rounded-md px-2.5 py-1 text-xs text-[#F3F4F6] transition-colors"
      >
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
            currentBadge.status === "ready"
              ? "bg-[#10B981]"
              : currentBadge.status === "offline"
              ? "bg-amber-400"
              : "bg-zinc-500"
          }`}
        />
        <span className="font-medium truncate max-w-[155px]">{currentOpt.label}</span>
        <ChevronDown size={12} className="text-[#9CA3AF] shrink-0" />
      </button>

      {open && (
        <div
          className="absolute left-0 top-full mt-1.5 w-[280px] rounded-lg bg-[#101318] border border-white/[0.12] shadow-2xl z-50 py-1.5 max-h-[380px] overflow-y-auto"
          role="listbox"
        >
          {GROUPS.map((group) => {
            const items = ALL_ENGINE_OPTIONS.filter((o) => o.group === group);
            return (
              <div key={group} className="px-1.5 py-1">
                <div className="px-2 py-1 flex items-center gap-1.5 text-[10px] font-medium text-[#9CA3AF]">
                  {renderGroupIcon(group)}
                  <span>{group}</span>
                </div>
                <div className="space-y-0.5">
                  {items.map((opt) => {
                    const isSelected = opt.id === selectedEngine;
                    const st = getOptionStatus(opt);
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onSelectEngine(opt.id);
                          setOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left transition-colors ${
                          isSelected
                            ? "bg-[#161B22] text-[#F3F4F6] border border-white/[0.12]"
                            : "text-[#D1D5DB] hover:bg-[#161B22]/70 border border-transparent"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 text-xs font-medium truncate">
                            {isSelected && <Check size={11} className="text-[#10B981] shrink-0" />}
                            <span className="truncate">{opt.label}</span>
                          </div>
                          <div className="text-[10px] text-[#9CA3AF] truncate">
                            {opt.subtitle}
                          </div>
                        </div>
                        <span className="flex items-center gap-1 text-[10px] text-[#9CA3AF] shrink-0">
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dotClass}`} />
                          <span>{st.text}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
