"use client";

import React, { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import {
  isFirebaseConfigured,
  subscribeToAuth,
  signInWithGoogle,
  signInWithEmail,
  signUpWithEmail,
  signOutUser,
} from "@/lib/firebase";
import { LogOut, Mail, Lock, AlertCircle, Loader2, ArrowRight } from "lucide-react";
import { BrandLogo } from "./BrandLogo";

interface AuthGateProps {
  children: React.ReactNode;
}

export function UserAuthPill({ user }: { user: User }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-rule bg-paper-3 px-2 py-1">
      <div className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-accent-line bg-accent-soft text-[10px] font-semibold uppercase text-accent">
        {(user.displayName || user.email || "U")[0]}
      </div>
      <span className="max-w-[130px] truncate text-[11px] text-muted">
        {user.displayName || user.email}
      </span>
      <button
        onClick={() => signOutUser()}
        title="Sign out"
        aria-label="Sign out"
        className="ui-icon-btn h-6 w-6 shrink-0"
      >
        <LogOut className="h-3 w-3" />
      </button>
    </div>
  );
}

export function AuthGate({ children }: AuthGateProps) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const unsub = subscribeToAuth((u) => {
      setUser(u);
      setLoading(false);
    });
    return unsub;
  }, []);

  if (!isFirebaseConfigured) {
    return (
      <div className="flex min-h-screen items-center justify-center overflow-y-auto bg-paper p-6 text-ink">
        <div className="w-full max-w-md space-y-4 rounded-lg border border-rule bg-paper-2 p-6">
          <div className="flex items-center gap-2.5 text-warning">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <h1 className="text-[14px] font-semibold text-ink">Firebase keys are missing</h1>
          </div>
          <p className="text-[12px] leading-6 text-muted">
            Add your Firebase web app keys to{" "}
            <code className="rounded border border-rule bg-paper-3 px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
              frontend/.env.local
            </code>{" "}
            (see{" "}
            <code className="rounded border border-rule bg-paper-3 px-1.5 py-0.5 font-mono text-[11px] text-ink-2">
              frontend/.env.example
            </code>
            ) and restart the server.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center overflow-y-auto bg-paper text-ink">
        <div className="flex items-center gap-2.5 text-[12px] text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
          Connecting to the studio…
        </div>
      </div>
    );
  }

  if (!user) {
    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setError(null);
      setSubmitting(true);
      try {
        if (mode === "signin") {
          await signInWithEmail(email.trim(), password);
        } else {
          await signUpWithEmail(email.trim(), password);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Authentication failed");
      } finally {
        setSubmitting(false);
      }
    };

    const handleGoogle = async () => {
      setError(null);
      setSubmitting(true);
      try {
        await signInWithGoogle();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Google sign-in failed");
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <div className="flex min-h-screen overflow-y-auto bg-paper text-ink">
        {/* Brand column */}
        <aside className="hidden w-[46%] shrink-0 flex-col justify-between border-r border-rule bg-paper-2 p-10 lg:flex xl:w-[50%] xl:p-12">
          <BrandLogo />

          <div className="max-w-sm">
            <h1 className="text-[26px] font-medium leading-[1.2] tracking-[-0.02em] text-ink">
              Direct the cut,
              <br />
              not the timeline.
            </h1>
            <p className="mt-3 text-[12.5px] leading-6 text-muted">
              A deterministic non-linear studio for agents and editors. Storyboards, compositions,
              and renders live in one project folder.
            </p>

            <dl className="mt-8 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-rule pt-6">
              {[
                ["Engine", "HyperFrames"],
                ["Render", "Native FFmpeg"],
                ["Storage", "Local disk"],
                ["Sync", "Firestore"],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">{label}</dt>
                  <dd className="mt-0.5 text-[11.5px] text-ink-2">{value}</dd>
                </div>
              ))}
            </dl>
          </div>

          <p className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">
            Local first · Free by default
          </p>
        </aside>

        {/* Form column */}
        <main className="flex min-h-screen flex-1 items-center justify-center p-6 sm:p-10">
          <div className="w-full max-w-[360px]">
            <div className="lg:hidden">
              <BrandLogo />
            </div>

            <h2 className="mt-6 text-[18px] font-medium tracking-[-0.01em] text-ink lg:mt-0">
              {mode === "signin" ? "Sign in" : "Create your account"}
            </h2>
            <p className="mt-1 text-[11.5px] leading-5 text-muted">
              {mode === "signin"
                ? "Your projects and timelines stay synced to this account."
                : "Start a studio and keep your work in one place."}
            </p>

            <button
              type="button"
              onClick={handleGoogle}
              disabled={submitting}
              className="btn-secondary mt-6 h-9 w-full justify-center"
            >
              Continue with Google
              <ArrowRight size={13} />
            </button>

            <div className="my-5 flex items-center gap-3">
              <span className="h-px flex-1 bg-rule" />
              <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-faint">or email</span>
              <span className="h-px flex-1 bg-rule" />
            </div>

            {error && (
              <div
                role="alert"
                className="mb-4 flex items-start gap-2 rounded-md border border-error/30 bg-error-soft px-3 py-2 text-[11px] leading-5 text-error"
              >
                <AlertCircle size={12} className="mt-0.5 shrink-0" />
                <span className="min-w-0 break-words">{error}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label htmlFor="auth-email" className="ui-label">
                  Email
                </label>
                <div className="relative">
                  <Mail
                    size={13}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
                  />
                  <input
                    id="auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="director@studio.com"
                    className="ui-input h-9 pl-8"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="auth-password" className="ui-label">
                  Password
                </label>
                <div className="relative">
                  <Lock
                    size={13}
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
                  />
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={6}
                    autoComplete={mode === "signin" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 6 characters"
                    className="ui-input h-9 pl-8"
                  />
                </div>
              </div>

              <button type="submit" disabled={submitting} className="btn-primary h-9 w-full justify-center">
                {submitting && <Loader2 size={13} className="animate-spin" />}
                {submitting ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
              </button>
            </form>

            <p className="mt-4 text-center text-[11px] text-muted">
              {mode === "signin" ? "New to KINO?" : "Already have an account?"}{" "}
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setMode(mode === "signin" ? "signup" : "signin");
                }}
                className="font-medium text-accent underline-offset-2 hover:underline"
              >
                {mode === "signin" ? "Create an account" : "Sign in"}
              </button>
            </p>
          </div>
        </main>
      </div>
    );
  }

  return <>{children}</>;
}
