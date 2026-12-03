import { getIdToken, getCachedIdToken } from "./firebase";

/**
 * Fetch wrapper that attaches `Authorization: Bearer <idToken>` from Firebase Auth
 * to every FastAPI backend request.
 */
export async function authFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const token = await getIdToken();
  const headers = new Headers(init.headers || undefined);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return fetch(input, { ...init, headers });
}

/**
 * Appends `?token=<idToken>` for `<video>` / `<img>` asset URLs served by FastAPI
 * so browser media elements authenticate against `get_current_user_media`.
 */
export function withAuthMediaUrl(url: string): string {
  if (!url) return url;
  const tok = getCachedIdToken();
  if (!tok || url.startsWith("blob:") || url.startsWith("data:")) return url;
  if (!url.includes("/api/projects/") || !url.includes("/assets/")) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(tok)}`;
}
