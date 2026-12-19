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
  dialog,
  Menu,
  session,
  shell,
  ipcMain,
  nativeTheme,
  screen,
} from "electron";
import fs from "fs";
import path from "path";
import { pathToFileURL, URL } from "url";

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
const OFFLINE_HTML_PATH = path.join(__dirname, "offline.html");
const OFFLINE_HTML_URL = pathToFileURL(OFFLINE_HTML_PATH).href;
const ALLOWED_MAILTO_QUERY_KEYS = new Set(["subject", "body", "cc", "bcc"]);
const EMAIL_ADDRESS_RE =
  /^[^\s@<>().]+(?:\.[^\s@<>().]+)*@[^\s@<>().]+(?:\.[^\s@<>().]+)+$/;
const guardedWebContents = new WeakSet<Electron.WebContents>();
const configuredSessions = new WeakSet<Electron.Session>();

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

function isAllowedRequestUrl(rawUrl: string): boolean {
  if (isAllowedOriginUrl(rawUrl)) return true;
  if (app.isPackaged) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "ws:" && parsed.protocol !== "wss:") {
      return false;
    }
    const httpOrigin = `${parsed.protocol === "wss:" ? "https:" : "http:"}//${parsed.host}`;
    return ALLOWED_ORIGINS.has(httpOrigin);
  } catch {
    return false;
  }
}

function isSafeMailtoUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== "string") return false;
  if (rawUrl.length <= 7 || rawUrl.length > 2048) return false;
  if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(rawUrl)) return false;
  if (!rawUrl.toLowerCase().startsWith("mailto:")) return false;
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol !== "mailto:" ||
      parsed.hostname !== "" ||
      parsed.username !== "" ||
      parsed.password !== ""
    ) {
      return false;
    }
    const recipients = decodeURIComponent(parsed.pathname)
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean);
    if (recipients.length === 0 || recipients.length > 5) {
      return false;
    }
    if (!recipients.every((r) => EMAIL_ADDRESS_RE.test(r))) {
      return false;
    }
    for (const [key, value] of parsed.searchParams.entries()) {
      const normalizedKey = key.toLowerCase();
      if (!ALLOWED_MAILTO_QUERY_KEYS.has(normalizedKey)) {
        return false;
      }
      if (/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(key)) {
        return false;
      }
      const forbiddenValueRe =
        normalizedKey === "body"
          ? /[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/
          : /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
      if (forbiddenValueRe.test(value)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function resolveWindowIcon(): string | undefined {
  const packagedIcon = path.join(__dirname, "resources", "icon.png");
  if (fs.existsSync(packagedIcon)) return packagedIcon;
  const devIcon = path.join(__dirname, "..", "electron", "resources", "icon.png");
  return fs.existsSync(devIcon) ? devIcon : undefined;
}

async function confirmAndOpenExternalHttps(parsed: URL): Promise<void> {
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    return;
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const rawTarget = `${parsed.origin}${parsed.pathname}${parsed.search}${parsed.hash}`.replace(
    /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,
    ""
  );
  const detail = rawTarget.length > 240 ? `${rawTarget.slice(0, 237)}...` : rawTarget;
  const options: Electron.MessageBoxOptions = {
    type: "question",
    buttons: ["Open in Browser", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: "Open External Link",
    message: `Open external link in your default browser?`,
    detail,
  };
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  if (response === 0) {
    await shell.openExternal(parsed.toString());
  }
}

async function confirmAndOpenExternalMailto(mailtoUrl: string): Promise<boolean> {
  if (!isSafeMailtoUrl(mailtoUrl)) {
    return false;
  }
  let recipientPreview = "default email client";
  try {
    const parsed = new URL(mailtoUrl);
    const decoded = decodeURIComponent(parsed.pathname).replace(
      /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,
      ""
    );
    if (decoded) {
      recipientPreview =
        decoded.length > 160 ? `${decoded.slice(0, 157)}...` : decoded;
    }
  } catch {
    return false;
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
  const options: Electron.MessageBoxOptions = {
    type: "question",
    buttons: ["Open Mail App", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: "Compose Email",
    message: "Open your default mail app to compose this message?",
    detail: `To: ${recipientPreview}`,
  };
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  if (response === 0) {
    await shell.openExternal(mailtoUrl);
    return true;
  }
  return false;
}

function buildHardenedWebPreferences(
  ses: Electron.Session
): Electron.WebPreferences {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    sandbox: true,
    webSecurity: true,
    webviewTag: false,
    devTools: !app.isPackaged,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    navigateOnDragDrop: false,
    session: ses,
    preload: path.join(__dirname, "preload.js"),
  };
}

function configureSessionSecurity(ses: Electron.Session): void {
  if (configuredSessions.has(ses)) return;
  configuredSessions.add(ses);

  ses.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);

  ses.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*", "ftp://*/*"] },
    (details, callback) => {
      callback({ cancel: !isAllowedRequestUrl(details.url) });
    }
  );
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
  if (guardedWebContents.has(contents)) return;
  guardedWebContents.add(contents);

  // ── Disallow <webview> attachment ─────────────────────────────────────────
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  // ── Block navigation & redirects to non-allow-listed origins ────────────
  contents.on("will-navigate", (event, url) => {
    if (!isAllowedOriginUrl(url)) {
      event.preventDefault();
    }
  });

  contents.on("will-redirect", (event, url) => {
    if (!isAllowedOriginUrl(url)) {
      event.preventDefault();
    }
  });

  // ── Keep same-origin popups in-app; confirm external https / validated mailto ─
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedOriginUrl(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: mainWindow ?? undefined,
          autoHideMenuBar: true,
          backgroundColor: "#232227",
          ...(windowIcon ? { icon: windowIcon } : {}),
          webPreferences: buildHardenedWebPreferences(ses),
        },
      };
    }

    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:") {
        void confirmAndOpenExternalHttps(parsed).catch(() => {});
      } else if (isSafeMailtoUrl(url)) {
        void confirmAndOpenExternalMailto(url).catch(() => {});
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

  configureSessionSecurity(ses);

  mainWindow = new BrowserWindow({
    width: savedState?.width ?? 1280,
    height: savedState?.height ?? 820,
    ...(savedState?.x !== undefined && savedState?.y !== undefined
      ? { x: savedState.x, y: savedState.y }
      : {}),
    minWidth: 380,
    minHeight: 540,
    autoHideMenuBar: true,
    title: "MBA Grade Tracker",
    ...(windowIcon ? { icon: windowIcon } : {}),
    // macOS: use system title bar so window feels native on all platforms
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    backgroundColor: "#232227", // Charcoal Black — matches theme with no flash on load
    webPreferences: buildHardenedWebPreferences(ses),
  });

  attachNavigationGuards(mainWindow.webContents, ses, windowIcon);

  // ── Show offline fallback instead of blank screen on load failure ─────────
  mainWindow.webContents.on(
    "did-fail-load",
    (_event, errorCode, _errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return; // ignore ERR_ABORTED
      try {
        if (new URL(validatedURL).origin === APP_ORIGIN) {
          mainWindow?.loadFile(OFFLINE_HTML_PATH);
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
    const ses = session.fromPartition(SESSION_PARTITION, { cache: true });
    configureSessionSecurity(ses);

    app.on("web-contents-created", (_event, contents) => {
      if (contents.getType() === "webview") {
        contents.on("will-navigate", (event) => {
          event.preventDefault();
        });
        contents.setWindowOpenHandler(() => ({ action: "deny" }));
        return;
      }
      attachNavigationGuards(contents, ses, resolveWindowIcon());
    });

    if (app.isPackaged) {
      Menu.setApplicationMenu(null);
    }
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
ipcMain.handle("retry-load", (event) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (event.sender.id !== mainWindow.webContents.id) return;
  const senderUrl = event.senderFrame?.url ?? "";
  if (senderUrl !== OFFLINE_HTML_URL && !isAllowedOriginUrl(senderUrl)) {
    return;
  }
  mainWindow.loadURL(APP_URL);
});

// Safely open validated mailto: links in the OS default mail client
ipcMain.handle("open-external-mail", async (event, mailtoUrl: unknown) => {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    event.sender.id !== mainWindow.webContents.id ||
    event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    return false;
  }
  const senderUrl = event.senderFrame?.url ?? "";
  if (!isAllowedOriginUrl(senderUrl)) {
    return false;
  }
  if (!isSafeMailtoUrl(mailtoUrl)) {
    return false;
  }
  try {
    return await confirmAndOpenExternalMailto(mailtoUrl);
  } catch {
    return false;
  }
});
