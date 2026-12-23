import { NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/server/auth";
import { getClientIpHash } from "@/lib/server/crypto";
import { getServerEnv, getSupportEnv } from "@/lib/server/env";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { isMissingRelationError } from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOrigin } from "@/lib/server/origin";
import { checkMemoryRateLimit, checkRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { readJsonBody, supportQuerySchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, no-cache, must-revalidate",
};

export async function GET(req: Request) {
  let ipHash = "unknown";
  try {
    ipHash = getClientIpHash(req);
  } catch {
    /* ignore missing secret in isolated unit tests */
  }
  const rl = checkMemoryRateLimit(`support_config:${ipHash}`, 120, 60);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSeconds), ...NO_STORE_HEADERS } }
    );
  }
  const supportEnv = getSupportEnv();
  return NextResponse.json(
    {
      contactEmail: supportEnv.contactEmail,
      emailEnabled: Boolean(supportEnv.resendApiKey && supportEnv.supportToEmail),
    },
    { headers: NO_STORE_HEADERS }
  );
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    if (!verifySameOrigin(req)) {
      logEvent("warn", "csrf_origin_rejected", { requestId, route: "/api/support" });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }

    try {
      getServerEnv();
    } catch (envErr) {
      logEvent("error", "support_server_unconfigured", {
        requestId,
        route: "/api/support",
        error: envErr instanceof Error ? envErr.message : String(envErr),
      });
      return NextResponse.json(
        { error: "Support service is temporarily unavailable." },
        { status: 503, headers: NO_STORE_HEADERS }
      );
    }

    const ipHash = getClientIpHash(req);
    const rlKey = ipHash;

    const memRl = checkMemoryRateLimit(`support_mem:${rlKey}`, 10, 300);
    if (!memRl.allowed) {
      return NextResponse.json(
        { error: "Too many support requests. Please wait a few minutes before trying again." },
        { status: 429, headers: { "Retry-After": String(memRl.retryAfterSeconds) } }
      );
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 24_576 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }

    const parsed = supportQuerySchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please check your support request details", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const [dbRl, globalRl, session] = await Promise.all([
      checkRateLimit(`support_submit:${rlKey}`, 15, 3600, true),
      checkRateLimit("support_global", 300, 3600, true),
      authenticateDevice(req).catch(() => null),
    ]);
    if (!dbRl.allowed || !globalRl.allowed) {
      const retryAfter = Math.max(dbRl.retryAfterSeconds, globalRl.retryAfterSeconds);
      return NextResponse.json(
        { error: "Too many support requests. Please try again later." },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const auth = session ? { deviceId: session.deviceId, profileId: session.profileId } : null;

    const supabase = getSupabaseAdmin();
    const { data: inserted, error: insErr } = await supabase
      .from("support_queries")
      .insert({
        profile_id: auth?.profileId ?? null,
        device_id: auth?.deviceId ?? null,
        sender_name: parsed.data.sender_name,
        sender_email: parsed.data.sender_email,
        reg_no: parsed.data.reg_no,
        category: parsed.data.category,
        subject: parsed.data.subject,
        message: parsed.data.message,
        status: "open",
        ip_hash: ipHash,
      })
      .select("id, created_at")
      .single();

    if (insErr) {
      if (isMissingRelationError(insErr)) {
        logEvent("error", "support_migration_missing", {
          requestId,
          route: "/api/support",
          code: insErr.code,
          error: insErr.message,
        });
        return NextResponse.json(
          { error: "Support inbox is unavailable until the latest database migration runs." },
          { status: 503 }
        );
      }
      logEvent("error", "support_insert_failed", {
        requestId,
        route: "/api/support",
        error: insErr.message,
      });
      return NextResponse.json({ error: "Failed to submit support request" }, { status: 500 });
    }

    let emailSent = false;
    const supportEnv = getSupportEnv();
    if (supportEnv.resendApiKey && supportEnv.supportToEmail) {
      // Separate email relay quota so ticket waves still persist to DB without draining Resend quota
      const emailRl = await checkRateLimit("support_email_global", 60, 3600, false);
      if (emailRl.allowed) {
        try {
          const from = supportEnv.supportFromEmail || "MBA Grade Tracker <onboarding@resend.dev>";
          const lines = [
            `Ticket ID: ${inserted.id}`,
            `Category: ${parsed.data.category}`,
            `User-Submitted Email (unverified): ${parsed.data.sender_name || "Anonymous"} <${parsed.data.sender_email}>`,
            `Reg No: ${parsed.data.reg_no || "N/A"}`,
            `Profile ID: ${auth?.profileId || "Unauthenticated"}`,
            "",
            parsed.data.message,
          ];
          const resendRes = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${supportEnv.resendApiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from,
              to: [supportEnv.supportToEmail],
              reply_to: parsed.data.sender_email,
              subject: `[MBA Tracker Support · ${parsed.data.category}] ${parsed.data.subject}`,
              text: lines.join("\n"),
            }),
            signal: AbortSignal.timeout(5000),
          });
          emailSent = resendRes.ok;
          if (!resendRes.ok) {
            logEvent("warn", "support_email_failed", {
              requestId,
              supportId: inserted.id,
              status: resendRes.status,
            });
          }
        } catch (emailErr) {
          logEvent("warn", "support_email_error", {
            requestId,
            supportId: inserted.id,
            err: emailErr,
          });
        }
      } else {
        logEvent("warn", "support_email_throttled", {
          requestId,
          supportId: inserted.id,
        });
      }
    }

    logEvent("info", "support_query_created", {
      requestId,
      supportId: inserted.id,
      category: parsed.data.category,
      authenticated: Boolean(auth),
      emailSent,
    });

    return NextResponse.json(
      {
        ok: true,
        id: inserted.id,
        createdAt: inserted.created_at,
        emailSent,
      },
      { status: 201, headers: NO_STORE_HEADERS }
    );
  } catch (err) {
    logEvent("error", "support_post_error", { requestId, route: "/api/support", err });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
