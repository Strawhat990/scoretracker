import { NextResponse } from "next/server";
import { authenticateDeviceCookieOnly } from "@/lib/server/auth";
import { getClientIpHash } from "@/lib/server/crypto";
import { getGoogleAuthEnv } from "@/lib/server/env";
import {
  OAUTH_STATE_COOKIE_NAME,
  OAUTH_TTL_SECONDS,
  attachOAuthCookie,
  buildGoogleAuthorizeUrl,
  computePkceChallenge,
  generateRandomBase64Url,
  resolveSafeAuthOrigin,
  safeAuthRedirect,
  signOAuthStateToken,
} from "@/lib/server/googleAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  const fallbackOrigin = resolveSafeAuthOrigin(req);

  try {
    const googleEnv = getGoogleAuthEnv();
    if (!googleEnv) {
      return NextResponse.json(
        { error: "Google sign-in is not enabled on this deployment" },
        { status: 503, headers: { "Cache-Control": "private, no-store, no-cache, must-revalidate" } }
      );
    }

    // Block cross-site / same-site GET Login CSRF (e.g. embedded img/iframe or malicious subdomain)
    const secFetchSite = req.headers.get("sec-fetch-site")?.toLowerCase();
    if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
      logEvent("warn", "google_oauth_start_cross_site_blocked", {
        requestId,
        route: "/api/auth/google/start",
      });
      return safeAuthRedirect(googleEnv.redirectOrigin, "error", "invalid_state");
    }
    const referer = req.headers.get("referer")?.trim();
    if (referer) {
      let refererOrigin = "";
      try {
        refererOrigin = new URL(referer).origin;
      } catch {
        refererOrigin = "";
      }
      if (refererOrigin !== googleEnv.redirectOrigin) {
        logEvent("warn", "google_oauth_start_referer_blocked", {
          requestId,
          route: "/api/auth/google/start",
        });
        return safeAuthRedirect(googleEnv.redirectOrigin, "error", "invalid_state");
      }
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`google_start_mem:${ipHash}`, 20, 60);
    if (!memRl.allowed) {
      return safeAuthRedirect(googleEnv.redirectOrigin, "error", "rate_limited");
    }

    const [ipRl, globalRl] = await Promise.all([
      checkRateLimit(`google_start:${ipHash}`, 15, 900, true),
      checkRateLimit("google_start_global", 400, 900, true),
    ]);
    if (!ipRl.allowed || !globalRl.allowed) {
      return safeAuthRedirect(googleEnv.redirectOrigin, "error", "rate_limited");
    }

    const auth = await authenticateDeviceCookieOnly(req);
    if (!auth) {
      return safeAuthRedirect(googleEnv.redirectOrigin, "error", "no_session");
    }

    const jti = generateRandomBase64Url(24);
    const state = generateRandomBase64Url(24);
    const nonce = generateRandomBase64Url(24);
    const codeVerifier = generateRandomBase64Url(32);
    const codeChallenge = computePkceChallenge(codeVerifier);
    const exp = Math.floor(Date.now() / 1000) + OAUTH_TTL_SECONDS;

    const stateToken = signOAuthStateToken({
      jti,
      state,
      nonce,
      cv: codeVerifier,
      did: auth.deviceId,
      pid: auth.profileId,
      exp,
    });

    const authorizeUrl = buildGoogleAuthorizeUrl(googleEnv, {
      state,
      nonce,
      codeChallenge,
    });

    const res = NextResponse.redirect(authorizeUrl, { status: 302 });
    res.headers.set("Cache-Control", "private, no-store, no-cache, must-revalidate");
    res.headers.set("Referrer-Policy", "no-referrer");
    attachOAuthCookie(res, OAUTH_STATE_COOKIE_NAME, stateToken);
    return res;
  } catch (err) {
    logEvent("error", "google_oauth_start_error", {
      requestId,
      route: "/api/auth/google/start",
      err,
    });
    return safeAuthRedirect(fallbackOrigin, "error", "server_error");
  }
}
