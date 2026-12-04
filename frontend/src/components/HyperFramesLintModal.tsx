"use client";

import { authFetch } from "@/lib/auth-fetch";
import React, { useState, useEffect } from "react";
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ShieldCheck,
  Terminal,
  RefreshCw,
  Copy,
  Check,
  AlertCircle,
} from "lucide-react";
import { HyperFramesLintReport } from "@/types";
import { API_BASE } from "@/utils/media";
import { Modal } from "./ui/Modal";

interface HyperFramesLintModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
}

export const HyperFramesLintModal: React.FC<HyperFramesLintModalProps> = ({
  isOpen,
  onClose,
  projectId,
}) => {
  const [report, setReport] = useState<HyperFramesLintReport | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedCli, setCopiedCli] = useState<boolean>(false);

  const runLint = async () => {
    setIsLoading(true);
    setError(null);
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);

    try {
      const res = await authFetch(`${API_BASE}/api/hyperframes/projects/${projectId}/lint`, {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Engine returned ${res.status}`);
      const data = await res.json();
      if (data?.report) {
        setReport(data.report);
      } else {
        throw new Error("The engine returned an empty report.");
      }
    } catch (err) {
      setError(
        err instanceof DOMException && err.name === "AbortError"
          ? "The contract check timed out. Is the local engine running?"
          : err instanceof Error
          ? err.message
          : "Could not run the contract check."
      );
    } finally {
      window.clearTimeout(timeout);
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && projectId) {
      runLint();
    }
  }, [isOpen, projectId]);

  const handleCopyCommand = () => {
    navigator.clipboard.writeText("npx hyperframes check --json");
    setCopiedCli(true);
    window.setTimeout(() => setCopiedCli(false), 2000);
  };

  const passedCount = report
    ? report.checks_count - report.errors_count - report.warnings_count
    : 0;

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Contract check"
      description="Deterministic HyperFrames composition validation"
      icon={<ShieldCheck size={15} />}
      size="lg"
      footer={
        <>
          <div className="flex min-w-0 items-center gap-1.5">
            <Terminal size={12} className="shrink-0 text-faint" />
            <code className="truncate font-mono text-[10px] text-muted">npx hyperframes check</code>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={handleCopyCommand} className="btn-secondary h-7 px-2 text-[10px]">
              {copiedCli ? <Check size={11} className="text-success" /> : <Copy size={11} />}
              {copiedCli ? "Copied" : "Copy command"}
            </button>
            <button type="button" onClick={onClose} className="btn-primary h-7 px-3 text-[10px]">
              Done
            </button>
          </div>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="ui-chip">0 errors required</span>
          <button
            onClick={runLint}
            disabled={isLoading}
            className="btn-secondary h-7 px-2 text-[10px]"
          >
            <RefreshCw size={11} className={isLoading ? "animate-spin" : ""} />
            {isLoading ? "Checking…" : "Re-run"}
          </button>
        </div>

        {isLoading ? (
          <div className="space-y-2">
            <div className="ui-skeleton h-16" />
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="ui-skeleton h-12" />
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-start gap-3 rounded-lg border border-error/30 bg-error-soft p-4">
            <div className="flex items-start gap-2.5">
              <AlertCircle size={16} className="mt-0.5 shrink-0 text-error" />
              <div>
                <p className="text-[12px] font-medium text-ink">Check did not complete</p>
                <p className="mt-1 text-[11px] leading-5 text-muted">{error}</p>
              </div>
            </div>
            <button onClick={runLint} className="btn-secondary h-7 px-2.5 text-[10px]">
              <RefreshCw size={11} />
              Retry check
            </button>
          </div>
        ) : report ? (
          <>
            <div
              className={`flex flex-col gap-3 rounded-lg border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
                report.status === "passed"
                  ? "border-success/30 bg-success-soft"
                  : report.status === "warnings"
                  ? "border-warning/30 bg-warning/10"
                  : "border-error/30 bg-error-soft"
              }`}
            >
              <div className="flex min-w-0 items-start gap-2.5">
                {report.status === "passed" ? (
                  <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-success" />
                ) : report.status === "warnings" ? (
                  <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warning" />
                ) : (
                  <XCircle size={18} className="mt-0.5 shrink-0 text-error" />
                )}
                <div className="min-w-0">
                  <p className="text-[12.5px] font-semibold text-ink">
                    {report.status === "passed"
                      ? "Ready to render"
                      : report.status === "warnings"
                      ? "Passed with warnings"
                      : "Contract violations"}
                  </p>
                  <p className="mt-0.5 text-[11px] leading-5 text-muted">{report.summary}</p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-3 font-mono text-[10px] tabular-nums">
                <span className="text-success">{passedCount} passed</span>
                {report.warnings_count > 0 && <span className="text-warning">{report.warnings_count} warn</span>}
                {report.errors_count > 0 && <span className="text-error">{report.errors_count} errors</span>}
              </div>
            </div>

            <div className="space-y-1.5">
              <h3 className="font-mono text-[10px] uppercase tracking-[0.08em] text-faint">
                Checks · {report.checks.length}
              </h3>
              <div className="max-h-[46vh] space-y-1.5 overflow-y-auto pr-0.5">
                {report.checks.map((c) => (
                  <div key={c.id} className="rounded-md border border-rule bg-paper-3 px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {c.status === "passed" ? (
                          <CheckCircle2 size={13} className="shrink-0 text-success" />
                        ) : c.status === "warning" ? (
                          <AlertTriangle size={13} className="shrink-0 text-warning" />
                        ) : (
                          <XCircle size={13} className="shrink-0 text-error" />
                        )}
                        <span className="truncate text-[11.5px] font-medium text-ink">{c.name}</span>
                      </div>
                      <span
                        className={`ui-chip h-5 shrink-0 uppercase ${
                          c.status === "passed"
                            ? "ui-chip-success"
                            : c.status === "warning"
                            ? ""
                            : "ui-chip-error"
                        }`}
                      >
                        {c.status}
                      </span>
                    </div>

                    <p className="mt-1 pl-5 text-[10.5px] leading-5 text-muted">{c.description}</p>

                    {c.fix && (
                      <p className="mt-1.5 ml-5 rounded border border-rule bg-paper px-2 py-1.5 font-mono text-[10px] leading-5 text-warning">
                        Fix: {c.fix}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </>
        ) : (
          <div className="ui-empty">
            <ShieldCheck size={20} className="text-faint" />
            <p className="ui-empty-copy">No verification report yet. Re-run the check.</p>
            <button onClick={runLint} className="btn-secondary">
              <RefreshCw size={12} />
              Re-run check
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
};
