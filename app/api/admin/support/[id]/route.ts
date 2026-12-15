import { NextResponse } from "next/server";
import { requireAdminAsync } from "@/lib/server/adminAuth";
import { logSecurityEventBackground } from "@/lib/server/audit";
import { getClientIpHash } from "@/lib/server/crypto";
import { getRequestId, logEvent } from "@/lib/server/logger";
import { isMissingRelationError } from "@/lib/server/marksHelpers";
import { verifyJsonContentType, verifySameOriginStrict } from "@/lib/server/origin";
import { checkMemoryRateLimit } from "@/lib/server/rateLimit";
import { getSupabaseAdmin } from "@/lib/server/supabaseAdmin";
import { adminSupportPatchSchema, readJsonBody, uuidSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

const SUPPORT_QUERY_COLUMNS =
  "id, profile_id, device_id, sender_name, sender_email, reg_no, category, subject, message, status, admin_notes, resolved_at, created_at, updated_at";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
};

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", {
        requestId,
        route: "/api/admin/support/[id]",
      });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req, { allowEmptyBody: false })) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const adminRl = checkMemoryRateLimit(`admin_mut:${admin.username}`, 120, 60);
    if (!adminRl.allowed) {
      return NextResponse.json(
        { error: "Too many admin actions. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(adminRl.retryAfterSeconds) } }
      );
    }

    const id = params.id?.trim();
    if (!uuidSchema.safeParse(id).success) {
      return NextResponse.json({ error: "Invalid support query ID" }, { status: 400 });
    }

    const bodyResult = await readJsonBody(req, { maxBytes: 16_384 });
    if (!bodyResult.ok) {
      return NextResponse.json({ error: bodyResult.error }, { status: bodyResult.status });
    }

    const parsed = adminSupportPatchSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid support update payload", details: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const now = new Date().toISOString();
    const updatePayload: Record<string, unknown> = {
      updated_at: now,
    };
    if (parsed.data.status !== undefined) {
      updatePayload.status = parsed.data.status;
      updatePayload.resolved_at = parsed.data.status === "resolved" ? now : null;
    }
    if (parsed.data.admin_notes !== undefined) {
      updatePayload.admin_notes = parsed.data.admin_notes || null;
    }

    const supabase = getSupabaseAdmin();
    const { data: updated, error: updErr } = await supabase
      .from("support_queries")
      .update(updatePayload)
      .eq("id", id)
      .select(SUPPORT_QUERY_COLUMNS)
      .maybeSingle();

    if (updErr) {
      if (isMissingRelationError(updErr)) {
        logEvent("error", "admin_support_patch_migration_missing", {
          requestId,
          route: "/api/admin/support/[id]",
          code: updErr.code,
          error: updErr.message,
        });
        return NextResponse.json(
          { error: "Support queries table requires the latest database migration." },
          { status: 503 }
        );
      }
      logEvent("error", "admin_support_update_failed", {
        requestId,
        route: "/api/admin/support/[id]",
        error: updErr.message,
      });
      return NextResponse.json({ error: "Failed to update support query" }, { status: 500 });
    }

    if (!updated) {
      return NextResponse.json({ error: "Support query not found" }, { status: 404 });
    }

    await logSecurityEventBackground({
      eventType: "admin_support_updated",
      profileId: updated.profile_id ?? null,
      ipHash: getClientIpHash(req),
      metadata: {
        admin: admin.username,
        supportId: id,
        status: updated.status,
      },
    });

    return NextResponse.json({ ok: true, query: updated }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    logEvent("error", "admin_support_patch_error", {
      requestId,
      route: "/api/admin/support/[id]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  const params = await context.params;
  try {
    if (!verifySameOriginStrict(req)) {
      logEvent("warn", "csrf_origin_rejected", {
        requestId,
        route: "/api/admin/support/[id]",
      });
      return NextResponse.json({ error: "Forbidden origin" }, { status: 403 });
    }
    if (!verifyJsonContentType(req)) {
      return NextResponse.json({ error: "Unsupported content type" }, { status: 415 });
    }
    const admin = await requireAdminAsync(req);
    if (!admin) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const adminRl = checkMemoryRateLimit(`admin_mut:${admin.username}`, 120, 60);
    if (!adminRl.allowed) {
      return NextResponse.json(
        { error: "Too many admin actions. Please pause briefly." },
        { status: 429, headers: { "Retry-After": String(adminRl.retryAfterSeconds) } }
      );
    }

    const id = params.id?.trim();
    if (!uuidSchema.safeParse(id).success) {
      return NextResponse.json({ error: "Invalid support query ID" }, { status: 400 });
    }

    const supabase = getSupabaseAdmin();
    const { data: deleted, error: delErr } = await supabase
      .from("support_queries")
      .delete()
      .eq("id", id)
      .select("id, profile_id, category")
      .maybeSingle();

    if (delErr) {
      if (isMissingRelationError(delErr)) {
        logEvent("error", "admin_support_delete_migration_missing", {
          requestId,
          route: "/api/admin/support/[id]",
          code: delErr.code,
          error: delErr.message,
        });
        return NextResponse.json(
          { error: "Support queries table requires the latest database migration." },
          { status: 503 }
        );
      }
      logEvent("error", "admin_support_delete_failed", {
        requestId,
        route: "/api/admin/support/[id]",
        error: delErr.message,
      });
      return NextResponse.json({ error: "Failed to delete support query" }, { status: 500 });
    }

    if (!deleted) {
      return NextResponse.json({ error: "Support query not found" }, { status: 404 });
    }

    await logSecurityEventBackground({
      eventType: "admin_support_deleted",
      profileId: deleted.profile_id ?? null,
      ipHash: getClientIpHash(req),
      metadata: {
        admin: admin.username,
        supportId: id,
        category: deleted.category,
      },
    });

    return NextResponse.json({ ok: true, id }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    logEvent("error", "admin_support_delete_error", {
      requestId,
      route: "/api/admin/support/[id]",
      err,
    });
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
