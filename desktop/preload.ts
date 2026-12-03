import { contextBridge, ipcRenderer } from "electron";

export interface KinoDesktopAPI {
  openFileDialog: (options?: Record<string, unknown>) => Promise<{ canceled: boolean; filePaths: string[] }>;
  revealInFinder: (filePath: string) => Promise<boolean>;
  getAppInfo: () => Promise<{ version: string; platform: string; arch: string; isPackaged: boolean }>;
}

const api: KinoDesktopAPI = {
  openFileDialog: (options) => ipcRenderer.invoke("kino:open-file-dialog", options),
  revealInFinder: (filePath) => ipcRenderer.invoke("kino:reveal-in-finder", filePath),
  getAppInfo: () => ipcRenderer.invoke("kino:get-app-info"),
};

contextBridge.exposeInMainWorld("kinoDesktop", api);
