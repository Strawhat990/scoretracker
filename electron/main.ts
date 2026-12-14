/**
 * Electron main process — MBA Grade Tracker desktop shell.
 *
 * Strategy: Option B — locked-down BrowserWindow loading the hosted
 * Vercel URL over HTTPS.  The app uses a PERSISTENT named session
 * ("persist:mba-tracker") so localStorage, cookies (including the
 * HttpOnly mba_device_session) and cached data survive restarts.
 * No sign-in page; the existing device-based identity is preserved
 * automatically — nobody loses their data.
 *
 * Security posture:
 *   contextIsolation ON, nodeIntegration OFF, sandbox ON, webSecurity ON
 *   Navigation blocked to anything outside the allow-list
 *   All permission requests denied by default
 *   DevTools disabled in production
 *   shell.openExternal only for https: links in the allow-list
 *   No remote module, no privileged IPC
 */

import {
  app,
  BrowserWindow,
  session,
  shell,
  ipcMain,
  nativeTheme,
  screen,
} from "electron";
import fs from "fs";
import path from "path";
import { URL } from "url";

// ─── Configuration ───────────────────────────────────────────────────────────

const PROD_URL = "https://scoretracker-lyart.vercel.app/";
const PROD_ORIGIN = new URL(PROD_URL).origin;

function resolveAppTarget(): { appUrl: string; appOrigin: string; allowedOrigins: Set<string> } {
  const envUrl = !app.isPackaged ? process.env.ELECTRON_APP_URL?.trim() : undefined;
  if (envUrl) {
    try {
      const parsed = new URL(envUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return {
          appUrl: parsed.toString(),
          appOrigin: parsed.origin,
          allowedOrigins: new Set([parsed.origin]),
        };
      }
    } catch {
      // Ignore malformed ELECTRON_APP_URL and fall back to PROD_URL
    }
  }
  return {
    appUrl: PROD_URL,
    appOrigin: PROD_ORIGIN,
    allowedOrigins: new Set([PROD_ORIGIN]),
  };
}

const { appUrl: APP_URL, appOrigin: APP_ORIGIN, allowedOrigins: ALLOWED_ORIGINS } =
  resolveAppTarget();

const SESSION_PARTITION = "persist:mba-tracker"; // named = survives restarts

function isAllowedOriginUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (app.isPackaged) {
      return parsed.protocol === "https:" && parsed.origin === PROD_ORIGIN;
    }
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      ALLOWED_ORIGINS.has(parsed.origin)
    );
  } catch {
    return false;
  }
}

function isSafeMailtoUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== "string") return false;
  if (rawUrl.length <= 7 || rawUrl.length > 2048) return false;
  if (/[\x00-\x1f\x7f]/.test(rawUrl)) return false;
  if (!rawUrl.toLowerCase().startsWith("mailto:")) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "mailto:" && parsed.pathname.trim().length > 0;
  } catch {
    return false;
  }
}

function resolveWindowIcon(): string | undefined {
  const candidate = path.join(__dirname, "..", "electron", "resources", "icon.png");
  return fs.existsSync(candidate) ? candidate : undefined;
}

interface WindowState {
  width: number;
  height: number;
  x?: number;
  y?: number;
}

// ─── App lifecycle ───────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null;

function attachNavigationGuards(
  contents: Electron.WebContents,
  ses: Electron.Session,
  windowIcon: string | undefined
) {
  // ── Disallow <webview> attachment ─────────────────────────────────────────
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  // ── Block navigation to non-allow-listed origins ──────────────────────────
  contents.on("will-navigate", (event, url) => {
    if (!isAllowedOriginUrl(url)) {
      event.preventDefault();
    }
  });

  // ── Keep same-origin popups in-app; open external https/mailto externally ─
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedOriginUrl(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: mainWindow ?? undefined,
          autoHideMenuBar: true,
          backgroundColor: "#0a0e1a",
          ...(windowIcon ? { icon: windowIcon } : {}),
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
            experimentalFeatures: false,
            navigateOnDragDrop: false,
            session: ses,
            preload: path.join(__dirname, "preload.js"),
          },
        },
      };
    }

    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") {
        void shell.openExternal(parsed.toString()).catch(() => {});
      } else if (isSafeMailtoUrl(url)) {
        void shell.openExternal(url).catch(() => {});
      }
    } catch {
      // ignore invalid URLs
    }
    return { action: "deny" };
  });

  contents.on("did-create-window", (childWindow) => {
    attachNavigationGuards(childWindow.webContents, ses, windowIcon);
  });
}

function createWindow(savedState: WindowState | null) {
  const ses = session.fromPartition(SESSION_PARTITION, { cache: true });
  const windowIcon = resolveWindowIcon();

  // ── Permission handler: deny everything except clipboard-read (nice-to-have)
  ses.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = ["clipboard-read"].includes(permission);
    callback(allowed);
  });

  // ── Block any third-party tracking / mixed-content on the partition
  ses.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*"] },
    (details, callback) => {
      callback({ cancel: !isAllowedOriginUrl(details.url) });
    }
  );

  mainWindow = new BrowserWindow({
    width: savedState?.width ?? 1280,
    height: savedState?.height ?? 820,
    ...(savedState?.x !== undefined && savedState?.y !== undefined
      ? { x: savedState.x, y: savedState.y }
      : {}),
    minWidth: 380,
    minHeight: 540,
    title: "MBA Grade Tracker",
    ...(windowIcon ? { icon: windowIcon } : {}),
    // macOS: use system title bar so window feels native on all platforms
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: "#0a0e1a", // matches app background — no white flash on load
    webPreferences: {
      contextIsolation: true,         // renderer cannot reach Node APIs
      nodeIntegration: false,         // never expose Node to renderer
      sandbox: true,                  // renderer runs in OS sandbox
      webSecurity: true,              // enforce same-origin
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      session: ses,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  attachNavigationGuards(mainWindow.webContents, ses, windowIcon);

  // ── Show offline fallback instead of blank screen on load failure ─────────
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // ignore ERR_ABORTED
      try {
        if (new URL(validatedURL).origin === APP_ORIGIN) {
          mainWindow?.loadFile(path.join(__dirname, "offline.html"));
        }
      } catch {
        // ignore invalid validatedURL
      }
    }
  );

  // ── Load the app ──────────────────────────────────────────────────────────
  mainWindow.loadURL(APP_URL);

  // ── DevTools: only in development ─────────────────────────────────────────
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }

  // ── Persist window state and flush storage on close ──────────────────────
  mainWindow.on("close", () => {
    try {
      ses.flushStorageData();
    } catch {
      // non-fatal
    }
    if (mainWindow && !mainWindow.isMinimized()) {
      const bounds = mainWindow.getNormalBounds();
      try {
        const { dataPath } = getStorePaths();
        fs.mkdirSync(dataPath, { recursive: true });
        fs.writeFileSync(
          path.join(dataPath, "window-state.json"),
          JSON.stringify(bounds)
        );
      } catch {
        // non-fatal
      }
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function getStorePaths() {
  const dataPath = app.getPath("userData");
  return { dataPath };
}

function restoreWindowState(): WindowState | null {
  try {
    const { dataPath } = getStorePaths();
    const raw = fs.readFileSync(
      path.join(dataPath, "window-state.json"),
      "utf8"
    );
    const parsed = JSON.parse(raw) as Partial<WindowState>;
    const width =
      typeof parsed.width === "number" && Number.isFinite(parsed.width)
        ? Math.max(380, Math.round(parsed.width))
        : 1280;
    const height =
      typeof parsed.height === "number" && Number.isFinite(parsed.height)
        ? Math.max(540, Math.round(parsed.height))
        : 820;

    if (
      typeof parsed.x === "number" &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === "number" &&
      Number.isFinite(parsed.y)
    ) {
      const x = Math.round(parsed.x);
      const y = Math.round(parsed.y);
      const display = screen.getDisplayMatching({ x, y, width, height });
      const area = display.workArea;
      const onScreen =
        x + width > area.x + 80 &&
        x < area.x + area.width - 80 &&
        y + height > area.y + 80 &&
        y < area.y + area.height - 80;
      if (onScreen) {
        return { width, height, x, y };
      }
    }

    return { width, height };
  } catch {
    return null;
  }
}

// ── Single-instance lock (prevent duplicate windows) ─────────────────────────
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    const saved = restoreWindowState();
    createWindow(saved);

    // macOS: re-create window when dock icon is clicked and no window exists
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow(restoreWindowState());
      }
    });
  });

  app.on("before-quit", () => {
    try {
      session.fromPartition(SESSION_PARTITION, { cache: true }).flushStorageData();
    } catch {
      // non-fatal
    }
  });

  app.on("window-all-closed", () => {
    // On macOS apps conventionally stay open until Cmd+Q
    if (process.platform !== "darwin") app.quit();
  });
}

// ─── IPC surface (minimal — only what the renderer needs) ────────────────────
// Theme query: lets the app page read the OS dark/light preference
ipcMain.handle("get-native-theme", () => {
  return { shouldUseDarkColors: nativeTheme.shouldUseDarkColors };
});

// Retry loading app URL from offline fallback page
ipcMain.handle("retry-load", () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.loadURL(APP_URL);
  }
});

// Safely open validated mailto: links in the OS default mail client
ipcMain.handle("open-external-mail", async (event, mailtoUrl: unknown) => {
  const senderUrl = event.senderFrame?.url ?? "";
  if (!isAllowedOriginUrl(senderUrl)) {
    return false;
  }
  if (!isSafeMailtoUrl(mailtoUrl)) {
    return false;
  }
  try {
    await shell.openExternal(mailtoUrl);
    return true;
  } catch {
    return false;
  }
});
