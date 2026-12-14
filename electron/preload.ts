/**
 * Electron preload — only exposes a minimal, typed API to the renderer
 * via contextBridge. No Node APIs are exposed directly.
 *
 * contextIsolation is ON so this runs in an isolated context; the
 * renderer cannot access `require`, `process`, or `ipcRenderer` directly.
 */

import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("electronBridge", {
  /** Returns whether the OS prefers dark mode. */
  getNativeTheme: (): Promise<{ shouldUseDarkColors: boolean }> =>
    ipcRenderer.invoke("get-native-theme"),

  /** True when running inside Electron (renderer can detect shell). */
  isElectron: true,

  /** Reloads the hosted app URL from the offline fallback screen. */
  retryLoad: (): Promise<void> => ipcRenderer.invoke("retry-load"),

  /** Safely opens a mailto: URI in the user's default mail client. */
  openExternalMail: (mailtoUrl: string): Promise<boolean> =>
    ipcRenderer.invoke("open-external-mail", mailtoUrl),
});
