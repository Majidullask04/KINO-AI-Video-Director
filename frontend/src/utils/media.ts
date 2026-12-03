import { withAuthMediaUrl } from "@/lib/auth-fetch";

// Canonical backend port is 8000 (README, Dockerfile, entrypoint.sh, next.config.ts rewrites).
export const API_BASE = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000").replace(/\/+$/, "");

export const backendMediaUrl = (path: string): string => {
  if (!path) return "";

  if (/^https?:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
        return withAuthMediaUrl(`${API_BASE}${url.pathname}${url.search}${url.hash}`);
      }
      return path;
    } catch {
      return path;
    }
  }

  return withAuthMediaUrl(`${API_BASE}/${path.replace(/^\/+/, "")}`);
};

export const DEMO_REFERENCE_VIDEO = backendMediaUrl("/static/samples/ref_high_energy_demo.mp4");
