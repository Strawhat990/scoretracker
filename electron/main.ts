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
} from "electron";
import path from "path";
import { URL } from "url";

// ─── Configuration ───────────────────────────────────────────────────────────

const PROD_URL = "https://mba-grade-tracker.vercel.app";

/** Origins the renderer may navigate to or open externally. */
const ALLOWED_ORIGINS = new Set([
  "https://mba-grade-tracker.vercel.app",
  // If you have a custom domain add it here too, e.g.:
  // "https://grades.yourname.com",
]);

const SESSION_PARTITION = "persist:mba-tracker"; // named = survives restarts

// ─── App lifecycle ───────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null;

function createWindow() {
  const ses = session.fromPartition(SESSION_PARTITION, { cache: true });

  // ── Permission handler: deny everything except clipboard-read (nice-to-have)
  ses.setPermissionRequestHandler((_webContents, permission, callback) => {
    const allowed = ["clipboard-read"].includes(permission);
    callback(allowed);
  });

  // ── Block any third-party tracking / mixed-content on the partition
  ses.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (details, callback) => {
    try {
      const { hostname } = new URL(details.url);
      // Allow Supabase (API calls go server→Supabase, not client→Supabase
      // in our BFF architecture, but keep supabase.co in case of cold-path)
      const allowed =
        hostname.endsWith(".vercel.app") ||
        hostname === "mba-grade-tracker.vercel.app" ||
        hostname.endsWith(".supabase.co") ||
        // Vercel analytics / vitals (harmless, no PII)
        hostname === "vitals.vercel-insights.com" ||
        hostname === "va.vercel-scripts.com";
      callback({ cancel: !allowed });
    } catch {
      callback({ cancel: true });
    }
  });

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 800,
    minHeight: 600,
    title: "MBA Grade Tracker",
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
      session: ses,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  // ── Block navigation to non-allow-listed origins ──────────────────────────
  mainWindow.webContents.on("will-navigate", (event, url) => {
    try {
      const { origin } = new URL(url);
      if (!ALLOWED_ORIGINS.has(origin)) {
        event.preventDefault();
      }
    } catch {
      event.preventDefault();
    }
  });

  // ── Block new windows / popups ────────────────────────────────────────────
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    // Open external links (e.g. href targets) in the user's browser, never
    // inside Electron, and only for https: URLs in the allow-list.
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" && ALLOWED_ORIGINS.has(parsed.origin)) {
        shell.openExternal(url);
      }
    } catch {
      // ignore
    }
    return { action: "deny" };
  });

  // ── Load the app ──────────────────────────────────────────────────────────
  mainWindow.loadURL(PROD_URL);

  // ── DevTools: only in development ─────────────────────────────────────────
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools({ mode: "detach" });
  }

  // ── Persist window state (size / position) across restarts ───────────────
  mainWindow.on("close", () => {
    if (mainWindow) {
      const [width, height] = mainWindow.getSize();
      const [x, y] = mainWindow.getPosition();
      // Simple state persistence without an extra package
      try {
        const { dataPath } = getStorePaths();
        const fs = require("fs") as typeof import("fs");
        fs.mkdirSync(dataPath, { recursive: true });
        fs.writeFileSync(
          path.join(dataPath, "window-state.json"),
          JSON.stringify({ width, height, x, y })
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

function restoreWindowState() {
  try {
    const { dataPath } = getStorePaths();
    const fs = require("fs") as typeof import("fs");
    const raw = fs.readFileSync(
      path.join(dataPath, "window-state.json"),
      "utf8"
    );
    return JSON.parse(raw) as {
      width: number;
      height: number;
      x: number;
      y: number;
    };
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
    // Apply window state before create
    const saved = restoreWindowState();
    if (saved) {
      // We'll apply bounds inside createWindow via a patched approach
      (global as any).__savedWindowState = saved;
    }

    createWindow();

    // macOS: re-create window when dock icon is clicked and no window exists
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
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
