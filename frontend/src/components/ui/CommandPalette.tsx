"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";

export interface CommandAction {
  id: string;
  label: string;
  group: string;
  hint?: string;
  keywords?: string;
  icon?: React.ReactNode;
  run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandAction[];
  placeholder?: string;
}

export function CommandPalette({
  open,
  onClose,
  actions,
  placeholder = "Search commands…",
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [mounted, setMounted] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return actions;
    return actions.filter((action) =>
      `${action.label} ${action.group} ${action.keywords || ""}`.toLowerCase().includes(needle)
    );
  }, [actions, query]);

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const node = panelRef.current ?? null;
    if (!node) return;
    const getFocusable = () =>
      Array.from(
        node.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => !el.hasAttribute("disabled"));
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const focusable = getFocusable();
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    node.addEventListener("keydown", onKeyDown);
    return () => node.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-command-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (!mounted || !open) return null;

  const runAction = (action: CommandAction) => {
    onClose();
    action.run();
  };

  let lastGroup = "";

  return createPortal(
    <div
      className="fixed inset-0 z-[400] flex items-start justify-center bg-scrim px-4 pt-[12vh] backdrop-blur-[3px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-[560px] overflow-hidden rounded-[10px] border border-rule-2 bg-paper-2 shadow-[0_32px_80px_-24px_rgba(0,0,0,0.9)]"
      >
        <div className="flex h-12 items-center gap-2.5 border-b border-rule px-4">
          <Search size={15} className="shrink-0 text-faint" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((index) => Math.min(filtered.length - 1, index + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((index) => Math.max(0, index - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (filtered[activeIndex]) runAction(filtered[activeIndex]);
              }
            }}
            placeholder={placeholder}
            className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-faint"
            aria-controls="command-results"
            aria-activedescendant={filtered[activeIndex] ? `command-${filtered[activeIndex].id}` : undefined}
          />
          <kbd className="ui-kbd">Esc</kbd>
        </div>

        <div ref={listRef} id="command-results" role="listbox" className="max-h-[52vh] overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="px-3 py-8 text-center text-[12px] text-muted">
              No commands match “{query}”
            </div>
          ) : (
            filtered.map((action, index) => {
              const showGroup = action.group !== lastGroup;
              lastGroup = action.group;
              const isActive = index === activeIndex;
              return (
                <React.Fragment key={action.id}>
                  {showGroup && (
                    <div className="px-2 pb-1 pt-2 font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
                      {action.group}
                    </div>
                  )}
                  <button
                    type="button"
                    id={`command-${action.id}`}
                    role="option"
                    aria-selected={isActive}
                    data-command-index={index}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => runAction(action)}
                    className={`flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[12px] transition-colors ${isActive ? "bg-paper-3 text-ink" : "text-ink-2"
                      }`}
                  >
                    <span className={isActive ? "text-accent" : "text-faint"}>{action.icon}</span>
                    <span className="min-w-0 flex-1 truncate">{action.label}</span>
                    {action.hint && (
                      <span className="shrink-0 font-mono text-[10px] text-faint">{action.hint}</span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="flex h-9 items-center justify-between border-t border-rule px-4 text-[10px] text-faint">
          <span className="font-mono">KINO COMMANDS</span>
          <span className="flex items-center gap-3 font-mono">
            <span className="flex items-center gap-1"><kbd className="ui-kbd">↑</kbd><kbd className="ui-kbd">↓</kbd> navigate</span>
            <span className="flex items-center gap-1"><kbd className="ui-kbd">↵</kbd> run</span>
          </span>
        </div>
      </div>
    </div>,
    document.body
  );
}
