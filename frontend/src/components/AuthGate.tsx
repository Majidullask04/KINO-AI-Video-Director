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
import { Film, LogOut, Mail, Lock, Sparkles, AlertCircle } from "lucide-react";

interface AuthGateProps {
  children: React.ReactNode;
}

export function UserAuthPill({ user }: { user: User }) {
  return (
    <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-elevated/80 border border-hairline text-xs">
      <div className="w-5 h-5 rounded-full bg-accent/20 border border-accent/40 flex items-center justify-center text-[10px] font-semibold text-accent uppercase shrink-0">
        {(user.displayName || user.email || "U")[0]}
      </div>
      <span className="truncate max-w-[130px] text-ink-muted">
        {user.displayName || user.email}
      </span>
      <button
        onClick={() => signOutUser()}
        title="Sign out"
        className="p-1 rounded hover:bg-white/10 text-ink-muted hover:text-ink transition-colors"
      >
        <LogOut className="w-3.5 h-3.5" />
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
      <div className="min-h-screen bg-paper text-ink flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl bg-panel border border-hairline p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-warning">
            <AlertCircle className="w-5 h-5" />
            <h1 className="text-base font-semibold text-ink">Firebase Configuration Required</h1>
          </div>
          <p className="text-sm text-ink-muted leading-relaxed">
            Add your Firebase web app keys to <code className="text-ink bg-elevated px-1.5 py-0.5 rounded">frontend/.env.local</code>{" "}
            (see <code className="text-ink bg-elevated px-1.5 py-0.5 rounded">frontend/.env.example</code>) and restart the frontend server.
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-paper text-ink flex items-center justify-center">
        <div className="flex items-center gap-3 text-sm text-ink-muted">
          <div className="w-4 h-4 rounded-full border-2 border-accent border-t-transparent animate-spin" />
          <span>Connecting to KINO Studio…</span>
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
        setError(err instanceof Error ? err.message : "Google Sign-In failed");
      } finally {
        setSubmitting(false);
      }
    };

    return (
      <div className="min-h-screen bg-paper text-ink flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-2xl bg-panel border border-hairline p-8 shadow-2xl space-y-6">
          <div className="space-y-2 text-center">
            <div className="mx-auto w-11 h-11 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent">
              <Film className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-semibold tracking-tight text-ink">KINO Video Director</h1>
            <p className="text-xs text-ink-muted">
              Sign in to sync your projects, timelines, and AI edits in Firestore
            </p>
          </div>

          {error && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogle}
            disabled={submitting}
            className="w-full py-2.5 px-4 rounded-xl bg-elevated hover:bg-white/10 border border-hairline text-sm font-medium text-ink flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4 text-accent" />
            <span>Continue with Google</span>
          </button>

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-hairline" />
            <span className="px-3 text-[11px] uppercase tracking-wider text-ink-muted">or</span>
            <div className="flex-grow border-t border-hairline" />
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div className="space-y-1">
              <label className="text-xs text-ink-muted block">Email</label>
              <div className="relative">
                <Mail className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="director@studio.com"
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-elevated border border-hairline text-sm text-ink placeholder:text-ink-muted/60 focus:outline-none focus:border-accent/50"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs text-ink-muted block">Password</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-9 pr-3 py-2 rounded-xl bg-elevated border border-hairline text-sm text-ink placeholder:text-ink-muted/60 focus:outline-none focus:border-accent/50"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 rounded-xl bg-accent hover:bg-accent-hover text-accent-ink font-semibold text-sm transition-colors disabled:opacity-50"
            >
              {submitting
                ? "Please wait…"
                : mode === "signin"
                ? "Sign In"
                : "Create Account"}
            </button>
          </form>

          <p className="text-center text-xs text-ink-muted">
            {mode === "signin" ? "New to KINO?" : "Already have an account?"}{" "}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setMode(mode === "signin" ? "signup" : "signin");
              }}
              className="text-accent hover:underline font-medium"
            >
              {mode === "signin" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
