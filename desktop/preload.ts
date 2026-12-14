import { contextBridge, ipcRenderer } from "electron";

export interface KinoAppInfo {
  version: string;
  platform: string;
  arch: string;
  isPackaged: boolean;
  backendUrl: string;
  frontendOrigin: string;
  projectsRoot: string;
}

export interface KinoDesktopAPI {
  /** Origin of the local FastAPI backend, e.g. http://127.0.0.1:8001 */
  backendUrl: string;
  getBackendUrl: () => string;
  openFileDialog: (options?: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
  revealInFinder: (filePath: string) => Promise<boolean>;
  getAppInfo: () => Promise<KinoAppInfo>;
  isDesktop: true;
}

/** Resolved synchronously from the main process so the renderer never guesses. */
const backendUrl: string = (() => {
  try {
    return ipcRenderer.sendSync("kino:get-backend-url") || process.env.KINO_BACKEND_URL || "http://127.0.0.1:8001";
  } catch {
    return process.env.KINO_BACKEND_URL || "http://127.0.0.1:8001";
  }
})();

const api: KinoDesktopAPI = {
  backendUrl,
  getBackendUrl: () => backendUrl,
  openFileDialog: (options) => ipcRenderer.invoke("kino:open-file-dialog", options),
  revealInFinder: (filePath) => ipcRenderer.invoke("kino:reveal-in-finder", filePath),
  getAppInfo: () => ipcRenderer.invoke("kino:get-app-info"),
  isDesktop: true,
};

contextBridge.exposeInMainWorld("kinoDesktop", api);
