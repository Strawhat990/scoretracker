"use client";

import type { FirebaseApp } from "firebase/app";
import type { Auth } from "firebase/auth";

export const FB_REDIRECT_PENDING_KEY = "mba-tracker:fb-redirect-pending";
const FB_REDIRECT_TTL_MS = 10 * 60 * 1000;
const FIREBASE_PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

interface FirebasePublicConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  emulatorUrl?: string;
}

function getFirebasePublicConfig(): FirebasePublicConfig | null {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() ?? "";
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() ?? "";
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() ?? "";
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim() ?? "";
  const emulatorUrl = process.env.NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_URL?.trim() || undefined;

  if (!apiKey || !authDomain || !FIREBASE_PROJECT_ID_RE.test(projectId) || !appId) {
    return null;
  }

  return { apiKey, authDomain, projectId, appId, emulatorUrl };
}

export function isFirebaseClientConfigured(): boolean {
  return Boolean(getFirebasePublicConfig());
}

/**
 * Dev localhost uses popup sign-in because `firebase deploy --only auth` rejects
 * port numbers in `authorizedRedirectUris`. Production uses same-origin
 * `signInWithRedirect` via the `/__/auth/*` rewrite to preserve COOP: same-origin
 * and avoid third-party storage partitioning.
 */
export function shouldUsePopupAuth(): boolean {
  if (typeof window === "undefined") return false;
  const host = window.location.hostname;
  const isLocalHost = host === "localhost" || host === "127.0.0.1";
  if (process.env.NODE_ENV !== "production" && isLocalHost) {
    return true;
  }
  const cfg = getFirebasePublicConfig();
  if (!cfg) return false;
  const authDomain = cfg.authDomain.toLowerCase();
  return authDomain.endsWith(".firebaseapp.com") && authDomain !== host.toLowerCase();
}

export function hasPendingFirebaseRedirect(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = sessionStorage.getItem(FB_REDIRECT_PENDING_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || Date.now() - ts > FB_REDIRECT_TTL_MS || ts > Date.now() + 60_000) {
      sessionStorage.removeItem(FB_REDIRECT_PENDING_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function clearPendingFirebaseRedirect(): void {
  if (typeof window === "undefined") return;
  try {
    sessionStorage.removeItem(FB_REDIRECT_PENDING_KEY);
  } catch {
    /* ignore storage access errors */
  }
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;
let emulatorConnected = false;

async function loadFirebaseAuth() {
  const cfg = getFirebasePublicConfig();
  if (!cfg) {
    throw new Error("Firebase Google sign-in is not configured on this deployment.");
  }

  const [{ getApps, initializeApp }, authMod] = await Promise.all([
    import("firebase/app"),
    import("firebase/auth"),
  ]);

  if (!cachedApp) {
    cachedApp =
      getApps().length > 0
        ? getApps()[0]!
        : initializeApp({
            apiKey: cfg.apiKey,
            authDomain: cfg.authDomain,
            projectId: cfg.projectId,
            appId: cfg.appId,
          });
  }

  if (!cachedAuth) {
    cachedAuth = authMod.getAuth(cachedApp);
  }

  if (
    !emulatorConnected &&
    process.env.NODE_ENV !== "production" &&
    cfg.emulatorUrl
  ) {
    try {
      const parsed = new URL(cfg.emulatorUrl);
      if (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
      ) {
        authMod.connectAuthEmulator(cachedAuth, parsed.origin, { disableWarnings: true });
      }
    } catch {
      /* ignore invalid optional emulator URL */
    }
    emulatorConnected = true;
  }

  return { auth: cachedAuth, authMod };
}

function mapFirebaseErrorCode(err: unknown): string {
  const code =
    err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string"
      ? (err as { code: string }).code
      : "";
  switch (code) {
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
    case "auth/user-cancelled":
      return "cancelled";
    case "auth/popup-blocked":
      return "popup_blocked";
    case "auth/unauthorized-domain":
      return "unauthorized_domain";
    case "auth/operation-not-allowed":
    case "auth/invalid-api-key":
      return "disabled";
    case "auth/too-many-requests":
      return "rate_limited";
    case "auth/network-request-failed":
      return "provider_error";
    default:
      return "provider_error";
  }
}

export type StartFirebaseSignInResult =
  | { kind: "id_token"; idToken: string }
  | { kind: "redirected" }
  | { kind: "cancelled" }
  | { kind: "error"; reason: string };

export async function startFirebaseGoogleSignIn(): Promise<StartFirebaseSignInResult> {
  const { auth, authMod } = await loadFirebaseAuth();
  const provider = new authMod.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  if (shouldUsePopupAuth()) {
    try {
      await authMod.setPersistence(auth, authMod.inMemoryPersistence);
      const cred = await authMod.signInWithPopup(auth, provider);
      const idToken = await cred.user.getIdToken(true);
      return { kind: "id_token", idToken };
    } catch (err) {
      const reason = mapFirebaseErrorCode(err);
      if (reason === "cancelled") {
        return { kind: "cancelled" };
      }
      return { kind: "error", reason };
    } finally {
      // One-shot identity proof only — never keep a lingering Firebase session
      await authMod.signOut(auth).catch(() => {});
    }
  }

  if (typeof window !== "undefined" && process.env.NODE_ENV === "production") {
    const cfg = getFirebasePublicConfig();
    const host = window.location.hostname.toLowerCase();
    const isLocalHost = host === "localhost" || host === "127.0.0.1";
    const authDomain = cfg?.authDomain.toLowerCase() ?? "";
    if (
      !isLocalHost &&
      authDomain &&
      authDomain !== host &&
      !authDomain.endsWith(".firebaseapp.com")
    ) {
      return { kind: "error", reason: "unauthorized_domain" };
    }
  }

  try {
    await authMod.setPersistence(auth, authMod.browserSessionPersistence);
    try {
      sessionStorage.setItem(FB_REDIRECT_PENDING_KEY, String(Date.now()));
    } catch {
      /* ignore sessionStorage quota errors */
    }
    await authMod.signInWithRedirect(auth, provider);
    return { kind: "redirected" };
  } catch (err) {
    clearPendingFirebaseRedirect();
    const reason = mapFirebaseErrorCode(err);
    if (reason === "cancelled") {
      return { kind: "cancelled" };
    }
    return { kind: "error", reason };
  }
}

export type ConsumeFirebaseRedirectResult =
  | null
  | { kind: "id_token"; idToken: string }
  | { kind: "cancelled" }
  | { kind: "error"; reason: string };

export async function consumeFirebaseRedirectResult(): Promise<ConsumeFirebaseRedirectResult> {
  if (!hasPendingFirebaseRedirect()) return null;
  clearPendingFirebaseRedirect();

  let loaded: Awaited<ReturnType<typeof loadFirebaseAuth>> | null = null;
  try {
    loaded = await loadFirebaseAuth();
    const result = await loaded.authMod.getRedirectResult(loaded.auth);
    if (!result?.user) {
      return null;
    }
    const idToken = await result.user.getIdToken(true);
    return { kind: "id_token", idToken };
  } catch (err) {
    const reason = mapFirebaseErrorCode(err);
    if (reason === "cancelled") {
      return { kind: "cancelled" };
    }
    return { kind: "error", reason };
  } finally {
    if (loaded) {
      // One-shot identity proof only — clear Firebase user immediately after exchange
      await loaded.authMod.signOut(loaded.auth).catch(() => {});
    }
  }
}

/** Defensive cleanup on app sign-out; no-op if Firebase was never loaded in this tab. */
export async function signOutFirebaseSilently(): Promise<void> {
  clearPendingFirebaseRedirect();
  if (!cachedAuth) return;
  try {
    const { signOut } = await import("firebase/auth");
    await signOut(cachedAuth);
  } catch {
    /* ignore cleanup errors */
  }
}
