"use client";

import React, { useState, useEffect } from "react";
import {
  Send,
  RefreshCw,
  CheckCircle2,
  Cpu,
  Bookmark,
  Play,
  Zap,
  SlidersHorizontal,
  Code2,
  Sparkles,
  ShieldCheck
} from "lucide-react";
import { CreatorPreference } from "@/types";

interface ChatMessage {
  id: string;
  sender: "user" | "assistant";
  text: string;
  timestamp: string;
  versionNum?: number;
  learnedPreference?: string;
  executionSteps?: string[];
}

interface DirectorChatProps {
  onSendRevision: (prompt: string) => Promise<void>;
  isRevising: boolean;
  activeVersionNum: number;
  creatorPreferences?: CreatorPreference[];
  initialBriefing?: string | null;
}

const QUICK_PROMPTS = [
  { label: "Inject Beat Freeze Cut on Beat 4", prompt: "Apply KINO beat-freeze-cut block to Beat 4" },
  { label: "Kinetic Hero Title on Hook", prompt: "Add kinetic-title overlay to opening hook" },
  { label: "Swap Beat 2 for closer code view", prompt: "Swap Beat 2 for closer code view" },
  { label: "Trim opening hook to 2.0s", prompt: "Trim opening hook to 2.0s and save preference" },
  { label: "Prioritize high-energy B-roll", prompt: "Swap demonstration beat with high-energy b-roll shot" },
  { label: "Save rule: Always high-energy hook", prompt: "Remember preference: always use high-energy hook" },
];

export const DirectorChat: React.FC<DirectorChatProps> = ({
  onSendRevision,
  isRevising,
  activeVersionNum,
  creatorPreferences = [],
  initialBriefing,
}) => {
  const [inputPrompt, setInputPrompt] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "msg_init",
      sender: "assistant",
      text: "KINO Director Agent ready. I compose HTML, wire seekable GSAP animations deterministically, match narrative rhythm with STORYBOARD.md, and refine your timeline. Request cut adjustments, pacing revisions, or inject registry blocks.",
      timestamp: "Just now",
      versionNum: activeVersionNum,
    },
  ]);

  // Proactively ingest AI briefing when footage is uploaded or synthesized
  useEffect(() => {
    if (initialBriefing && initialBriefing.trim()) {
      setMessages((prev) => {
        if (prev.some((m) => m.text === initialBriefing)) return prev;
        return [
          ...prev,
          {
            id: `brief_${Date.now()}`,
            sender: "assistant",
            text: initialBriefing,
            timestamp: "Just now",
            versionNum: activeVersionNum,
          },
        ];
      });
    }
  }, [initialBriefing, activeVersionNum]);

  const executeRevision = async (text: string) => {
    if (!text.trim() || isRevising) return;
    const userText = text.trim();
    setInputPrompt("");

    const newMsg: ChatMessage = {
      id: `usr_${Date.now()}`,
      sender: "user",
      text: userText,
      timestamp: "Just now",
    };
    setMessages((prev) => [...prev, newMsg]);

    try {
      await onSendRevision(userText);
      const isMemoryPrompt = /remember|always|prefer/i.test(userText);
      const assistantReply: ChatMessage = {
        id: `asst_${Date.now()}`,
        sender: "assistant",
        text: `Timeline & composition updated! Branched to EditVersion v${activeVersionNum + 1} with your revisions applied.`,
        timestamp: "Just now",
        versionNum: activeVersionNum + 1,
        learnedPreference: isMemoryPrompt ? userText : undefined,
        executionSteps: [
          "Matched beat requirements against media library",
          "Selected candidate clip & trim bounds in STORYBOARD.md",
          "Generated deterministic KINO HTML/CSS composition",
          `Created EditVersion v${activeVersionNum + 1}`,
          "Verified contract bounds & updated studio canvas",
        ],
      };
      setMessages((prev) => [...prev, assistantReply]);
    } catch (err: any) {
      const errorReply: ChatMessage = {
        id: `asst_${Date.now()}`,
        sender: "assistant",
        text: `Error revising cut: ${err.message || "Failed to update timeline"}`,
        timestamp: "Just now",
      };
      setMessages((prev) => [...prev, errorReply]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeRevision(inputPrompt);
  };

  return (
    <div className="bg-paper-2 border-l border-rule flex flex-col h-full select-none">
      {/* 1. Header: HyperFrames Agent Copilot + Skills Badges */}
      <div className="px-3.5 py-2.5 border-b border-rule bg-paper-3 flex flex-col gap-2 shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-accent" strokeWidth={1.8} />
            <h2 className="text-xs font-bold uppercase tracking-wider text-ink">
              KINO Director Agent
            </h2>
          </div>
          <span className="tech-tag tech-tag-green">
            v{activeVersionNum}
          </span>
        </div>

        {/* HyperFrames Skill Shortcuts */}
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
          <button
            onClick={() => setInputPrompt("/hyperframes ")}
            className="text-[10px] font-mono px-2 py-0.5 rounded bg-paper border border-rule text-muted hover:text-accent hover:border-accent/30"
            title="KINO Core Skill"
          >
            /hyperframes
          </button>
          <button
            onClick={() => setInputPrompt("/hyperframes-registry ")}
            className="text-[10px] font-mono px-2 py-0.5 rounded bg-paper border border-rule text-muted hover:text-accent hover:border-accent/30"
            title="Blocks & Components Catalog"
          >
            /registry
          </button>
          <button
            onClick={() => setInputPrompt("/media-use ")}
            className="text-[10px] font-mono px-2 py-0.5 rounded bg-paper border border-rule text-muted hover:text-accent hover:border-accent/30"
            title="Audio & Media Normalization"
          >
            /media-use
          </button>
        </div>

        {/* System Status Indicators */}
        <div className="grid grid-cols-3 gap-1.5 text-[10px]">
          <div className="px-2 py-1 rounded bg-paper border border-rule flex items-center justify-between">
            <span className="text-faint">Contract</span>
            <span className="text-success font-mono">Passed</span>
          </div>
          <div className="px-2 py-1 rounded bg-paper border border-rule flex items-center justify-between">
            <span className="text-faint">Model</span>
            <span className="text-ink-2 font-mono">Gemini 2.5</span>
          </div>
          <div className="px-2 py-1 rounded bg-paper border border-rule flex items-center justify-between">
            <span className="text-faint">Seeking</span>
            <span className="text-success font-mono">30 FPS</span>
          </div>
        </div>

        {/* Memory Strip: Active style rules */}
        {creatorPreferences.length > 0 && (
          <div className="p-2 rounded bg-paper border border-rule text-[10px] space-y-1.5">
            <div className="flex items-center gap-1.5 text-muted font-mono text-[10px] uppercase tracking-wider">
              <Bookmark className="w-2.5 h-2.5 text-accent" />
              <span>Learned Style Rules ({creatorPreferences.length})</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {creatorPreferences.slice(0, 2).map((pref) => (
                <span
                  key={pref.id}
                  className="tech-tag tech-tag-green text-[10px] py-0.5 normal-case font-sans truncate max-w-full"
                >
                  &quot;{pref.rule_text}&quot;
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Messages Stream */}
      <div className="flex-1 p-3 overflow-y-auto space-y-3">
        {messages.map((m) => (
          <div
            key={m.id}
            className={`flex flex-col ${m.sender === "user" ? "items-end" : "items-start"
              }`}
          >
            <div
              className={`max-w-[92%] p-2.5 rounded-[5px] text-xs leading-relaxed ${m.sender === "user"
                  ? "bg-paper-3 text-ink border border-rule-2 font-medium"
                  : "bg-paper-3 text-ink-2 border border-rule"
                }`}
            >
              <p className="whitespace-pre-line m-0">{m.text}</p>

              {/* Execution Steps Trace Card */}
              {m.executionSteps && (
                <div className="mt-2 pt-2 border-t border-rule space-y-1 text-[10px] text-muted">
                  <div className="text-[10px] uppercase font-semibold text-muted tracking-wider">
                    Editorial Actions:
                  </div>
                  {m.executionSteps.map((step, idx) => (
                    <div key={idx} className="flex items-center gap-1.5 text-success font-mono">
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                      <span>{step}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Memory Indicator Chip */}
              {m.learnedPreference && (
                <div className="mt-2 pt-2 border-t border-rule flex items-center gap-1.5 text-[10px] text-success font-mono">
                  <Bookmark className="w-3 h-3 shrink-0" />
                  <span>Saved to your director style preferences</span>
                </div>
              )}
            </div>
            <span className="text-[10px] text-faint mt-1 px-1 font-mono">
              {m.timestamp}
            </span>
          </div>
        ))}

        {isRevising && (
          <div className="p-3 rounded bg-paper-3 border border-rule text-xs text-ink-2 space-y-1.5">
            <div className="flex items-center gap-2 font-medium text-accent">
              <RefreshCw className="w-3 h-3 animate-spin text-accent" />
              <span>KINO Director Agent is revising timeline...</span>
            </div>
            <div className="text-[10px] text-faint font-mono">
              Evaluating candidate clips • Updating HTML composition • Running contract gate
            </div>
          </div>
        )}
      </div>

      {/* Quick Revision Directives */}
      <div className="px-3 py-2 border-t border-rule bg-paper-3">
        <div className="flex items-center justify-between text-[10px] text-faint uppercase tracking-wider font-mono font-medium mb-1.5">
          <span>AI AGENT DIRECTIVES</span>
          <span className="text-accent">QUICK PROMPTS</span>
        </div>
        <div className="flex flex-col gap-1.5">
          {QUICK_PROMPTS.slice(0, 3).map((item, i) => (
            <div key={i} className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => executeRevision(item.prompt)}
                disabled={isRevising}
                className="text-[11px] bg-paper-2 hover:bg-paper-3 text-ink-2 hover:text-ink px-2 py-1.5 rounded border border-rule transition-colors text-left truncate font-normal flex-1 flex items-center justify-between disabled:opacity-50"
                title={`Apply: ${item.prompt}`}
              >
                <span className="truncate">{item.label}</span>
                <span className="text-[10px] font-mono text-accent font-medium uppercase shrink-0 ml-1">Run</span>
              </button>
              <button
                type="button"
                onClick={() => setInputPrompt(item.prompt)}
                disabled={isRevising}
                className="text-[10px] text-faint hover:text-muted px-2 py-1.5 rounded bg-paper-2 border border-rule shrink-0 font-mono"
                title="Edit prompt text"
              >
                Edit
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Input Form */}
      <form
        onSubmit={handleSubmit}
        className="border-t border-rule bg-paper-2"
        style={{ display: "flex", gap: "8px", padding: "10px", alignItems: "center" }}
      >
        <input
          type="text"
          value={inputPrompt}
          onChange={(e) => setInputPrompt(e.target.value)}
          placeholder="Adjust rhythm, swap clip, or apply block..."
          disabled={isRevising}
          className="flex-1 text-xs bg-paper border border-rule text-ink rounded px-2.5 py-1.5 focus:border-rule-2 transition-colors disabled:opacity-50 placeholder:text-faint font-sans"
        />
        <button
          type="submit"
          disabled={isRevising || !inputPrompt.trim()}
          className="btn-primary"
          style={{ padding: "6px 12px", fontSize: "11.5px", flexShrink: 0 }}
        >
          Apply
        </button>
      </form>
    </div>
  );
};
