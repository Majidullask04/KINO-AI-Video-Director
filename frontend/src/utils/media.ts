import { withAuthMediaUrl } from "@/lib/auth-fetch";

/** Backend port used by the Electron shell (see desktop/main.ts BACKEND_PORT). */
export const DEFAULT_BACKEND_ORIGIN = "http://127.0.0.1:8001";

declare global {
  interface Window {
    /**
     * Bridge exposed by desktop/preload.ts. Packaged builds inject the runtime
     * backend origin here so the UI never depends on a build-time env value.
     */
    kinoDesktop?: {
      getBackendUrl?: () => string;
      backendUrl?: string;
      [key: string]: unknown;
    };
    __KINO_RUNTIME_CONFIG__?: { backendUrl?: string };
  }
}

const trimTrailingSlashes = (value: string): string => value.replace(/\/+$/, "");

/**
 * Build-time API base. The static export is built with
 * NEXT_PUBLIC_API_URL=http://127.0.0.1:8001 (scripts/build-frontend.mjs).
 */
export const API_BASE = trimTrailingSlashes(
  process.env.NEXT_PUBLIC_API_URL || DEFAULT_BACKEND_ORIGIN
);

/**
 * Resolves the backend origin at runtime.
 *
 * Priority:
 *   1. window.kinoDesktop.getBackendUrl()  (Electron preload, authoritative)
 *   2. window.kinoDesktop.backendUrl
 *   3. window.__KINO_RUNTIME_CONFIG__.backendUrl  (externally injected config)
 *   4. API_BASE (build-time constant)
 */
export const getBackendUrl = (): string => {
  if (typeof window !== "undefined") {
    const bridge = window.kinoDesktop;
    if (bridge) {
      try {
        const fromFn = typeof bridge.getBackendUrl === "function" ? bridge.getBackendUrl() : undefined;
        if (typeof fromFn === "string" && fromFn.trim()) {
          return trimTrailingSlashes(fromFn.trim());
        }
      } catch {
        // Broken bridge: fall through to the next source.
      }
      if (typeof bridge.backendUrl === "string" && bridge.backendUrl.trim()) {
        return trimTrailingSlashes(bridge.backendUrl.trim());
      }
    }

    const runtimeUrl = window.__KINO_RUNTIME_CONFIG__?.backendUrl;
    if (typeof runtimeUrl === "string" && runtimeUrl.trim()) {
      return trimTrailingSlashes(runtimeUrl.trim());
    }
  }
  return API_BASE;
};

/** WebSocket origin (ws://…) for the same backend host. */
export const getBackendWsUrl = (): string => getBackendUrl().replace(/^http/i, "ws");

/** Human-readable "127.0.0.1:8001" badge for terminal/doctor UI. */
export const getBackendHostLabel = (): string => {
  const base = getBackendUrl();
  try {
    return new URL(base).host;
  } catch {
    return base.replace(/^https?:\/\//i, "");
  }
};

export const backendMediaUrl = (path: string): string => {
  if (!path) return "";
  const apiBase = getBackendUrl();

  if (/^https?:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
        // Rewrite loopback URLs onto the active backend origin (port may differ
        // between dev, source runs, and the packaged desktop app).
        return withAuthMediaUrl(`${apiBase}${url.pathname}${url.search}${url.hash}`);
      }
      return path;
    } catch {
      return path;
    }
  }

  return withAuthMediaUrl(`${apiBase}/${path.replace(/^\/+/, "")}`);
};

export const DEMO_REFERENCE_VIDEO = backendMediaUrl("/static/samples/ref_high_energy_demo.mp4");
export const getApiBase = getBackendUrl;
