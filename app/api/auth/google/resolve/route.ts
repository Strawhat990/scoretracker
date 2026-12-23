import { NextResponse } from "next/server";
import { attachSessionCookie, authenticateDeviceCookieOnly } from "@/lib/server/auth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { generateDeviceSecret, getClientIpHash, sha256Hex } from "@/lib/server/crypto";
import { loadDashboardForAuth } from "@/lib/server/dashboardLoader";
import { isGoogleAuthEnabled } from "@/lib/server/env";
import {
  GOOGLE_PENDING_COOKIE_NAME,
  clearOAuthCookie,
  consumeOAuthNonce,
  readSignedCookie,
  verifyPendingLinkToken,
} from "@/lib/server/googleAuth";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { googleResolveSchema, readJsonBody } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

function clearPendingJson(body: Record<string, unknown>, status: number, extraHeaders?: Record<string, string>) {
  const payload = status >= 400 ? { clearPending: true, ...body } : body;
  const res = NextResponse.json(payload, {
    status,
    headers: { ...NO_STORE_HEADERS, ...(extraHeaders ?? {}) },
  });
  clearOAuthCookie(res, GOOGLE_PENDING_COOKIE_NAME);
  return res;
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    if (!isGoogleAuthEnabled()) {
      return clearPendingJson(
        { error: "Google sign-in is not enabled on this deployment" },
        503
      );
    }

    const ipHash = getClientIpHash(req);
    const memRl = checkMemoryRateLimit(`google_resolve_mem:${ipHash}`, 15, 60);
    if (!memRl.allowed) {
      return NextResponse.json(
        { error: "Too many requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(memRl.retryAfterSeconds), ...NO_STORE_HEADERS } }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 4096 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status, headers: NO_STORE_HEADERS });
    }
    const parsed = googleResolveSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid conflict choice" }, { status: 400, headers: NO_STORE_HEADERS });
    }

    const [ipRl, globalRl] = await Promise.all([
      checkRateLimit(`google_resolve:${ipHash}`, 10, 900, true),
      checkRateLimit("google_resolve_global", 300, 900, true),
    ]);
    if (!ipRl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(ipRl.retryAfterSeconds, globalRl.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many requests. Please wait briefly." },
        { status: 429, headers: { "Retry-After": String(retryAfter), ...NO_STORE_HEADERS } }
      );
    }

    const auth = await authenticateDeviceCookieOnly(req);
    if (!auth) {
      return clearPendingJson({ error: "Unauthorized" }, 401);
    }

    const pending = verifyPendingLinkToken(readSignedCookie(req, GOOGLE_PENDING_COOKIE_NAME));
    if (!pending || pending.did !== auth.deviceId || pending.sid !== auth.profileId) {
      return clearPendingJson(
        { error: "Sign-in conflict session expired. Please try signing in again." },
        400
      );
    }

    const supabase = getSupabaseAdmin();
    const consumed = await consumeOAuthNonce(supabase, pending.jti, pending.exp);
    if (!consumed) {
      return clearPendingJson(
        { error: "This sign-in choice was already processed or expired." },
        409
      );
    }

    const newSecret = generateDeviceSecret();
    const newSecretHash = sha256Hex(newSecret);
    const { choice } = parsed.data;

    if (choice === "merge") {
      const { data: rows, error: rpcErr } = await supabase.rpc("merge_profiles", {
        p_source_id: pending.sid,
        p_target_id: pending.tid,
        p_calling_device_id: auth.deviceId,
        p_new_secret_hash: newSecretHash,
        p_expected_google_sub: pending.sub,
      });
      const row = Array.isArray(rows)
        ? (rows[0] as { merged?: boolean; reason?: string } | undefined)
        : undefined;
      if (rpcErr || !row?.merged) {
        logEvent("error", "google_merge_rpc_failed", {
          requestId,
          error: rpcErr?.message ?? row?.reason ?? "unknown",
        });
        if (row?.reason === "google_link_changed") {
          return clearPendingJson(
            { error: "Your Google account link changed in another tab. Please sign in again." },
            409
          );
        }
        if (row?.reason === "source_missing") {
          return clearPendingJson({ error: "Profiles were already merged." }, 409);
        }
        if (row?.reason === "source_already_linked") {
          return clearPendingJson(
            { error: "This browser profile is already linked to a different Google account." },
            409
          );
        }
        if (
          row?.reason === "device_mismatch" ||
          row?.reason === "profile_missing" ||
          row?.reason === "target_missing" ||
          row?.reason === "invalid_profiles"
        ) {
          return clearPendingJson(
            { error: "Your session changed in another tab. Please sign in again." },
            409
          );
        }
        return clearPendingJson(
          { error: "Could not merge profiles safely. Your current marks were preserved." },
          500
        );
      }
    } else {
      // use_cloud: re-point calling device only; leave source profile intact for safety
      const { data: rows, error: rpcErr } = await supabase.rpc(
        "relink_empty_profile_device",
        {
          p_device_id: auth.deviceId,
          p_source_id: pending.sid,
          p_target_id: pending.tid,
          p_new_secret_hash: newSecretHash,
          p_copy_meta: false,
          p_expected_google_sub: pending.sub,
        }
      );
      const row = Array.isArray(rows)
        ? (rows[0] as { relinked?: boolean; reason?: string } | undefined)
        : undefined;
      if (rpcErr || !row?.relinked) {
        logEvent("error", "google_use_cloud_rpc_failed", {
          requestId,
          error: rpcErr?.message ?? row?.reason ?? "unknown",
        });
        if (row?.reason === "google_link_changed") {
          return clearPendingJson(
            { error: "Your Google account link changed in another tab. Please sign in again." },
            409
          );
        }
        if (
          row?.reason === "device_mismatch" ||
          row?.reason === "profile_missing" ||
          row?.reason === "source_has_data"
        ) {
          return clearPendingJson(
            { error: "Your session changed in another tab. Please sign in again." },
            409
          );
        }
        return clearPendingJson(
          { error: "Could not switch to cloud account. Your current marks were preserved." },
          500
        );
      }
    }

    const { error: idUpdErr } = await supabase
      .from("auth_identities")
      .update({
        email: pending.email,
        name: pending.name,
        last_login_at: new Date().toISOString(),
      })
      .eq("provider", "google")
      .eq("provider_sub", pending.sub);
    if (idUpdErr) {
      logEvent("warn", "google_identity_meta_update_failed", {
        requestId,
        error: idUpdErr.message,
      });
    }

    await logSecurityEventBackground({
      eventType: choice === "merge" ? "google_merge" : "google_use_cloud",
      profileId: pending.tid,
      deviceId: auth.deviceId,
      ipHash,
      metadata: { provider: "google", choice },
    });

    const loaded = await loadDashboardForAuth(supabase, {
      deviceId: auth.deviceId,
      profileId: pending.tid,
      via: "cookie",
      lastSeenAt: new Date().toISOString(),
      secretHash: newSecretHash,
    });

    const res = clearPendingJson(
      {
        ok: true,
        choice,
        deviceId: auth.deviceId,
        profileId: pending.tid,
        deviceSecret: newSecret,
        ...(loaded.ok ? { dashboard: loaded.data } : {}),
      },
      200
    );
    attachSessionCookie(res, auth.deviceId, newSecretHash);
    return res;
  } catch (err) {
    logEvent("error", "google_resolve_error", {
      requestId,
      route: "/api/auth/google/resolve",
      err,
    });
    return clearPendingJson({ error: "Internal server error" }, 500);
  }
}
