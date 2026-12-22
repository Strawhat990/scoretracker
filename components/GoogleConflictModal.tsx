"use client";

import { useEffect, useState } from "react";
import {
  DashboardResponse,
  GoogleMergePreviewResponse,
  formatUserError,
  previewGoogleMerge,
  resolveGoogleConflict,
} from "@/lib/device";

interface GoogleConflictModalProps {
  onClose: () => void;
  onRetrySignIn?: () => void;
  onResolved: (result: {
    choice: "merge" | "use_cloud";
    profileId: string;
    dashboard?: DashboardResponse;
    profileChanged: boolean;
  }) => void;
}

export default function GoogleConflictModal({
  onClose,
  onRetrySignIn,
  onResolved,
}: GoogleConflictModalProps) {
  const [loading, setLoading] = useState(true);
  const [previewData, setPreviewData] = useState<GoogleMergePreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<"merge" | "use_cloud" | null>(null);
  const [confirmUseCloud, setConfirmUseCloud] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    previewGoogleMerge()
      .then((res) => {
        if (!active) return;
        setPreviewData(res);
      })
      .catch((err) => {
        if (!active) return;
        const status = (err as { status?: number })?.status;
        const clearPending = (err as { data?: { clearPending?: boolean } })?.data?.clearPending;
        if (clearPending === true || status === 400 || status === 401 || status === 409 || status === 500 || status === 503) {
          setNeedsRestart(true);
        }
        setError(formatUserError(err, "Could not load account comparison. Try signing in again."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, submitting]);

  async function handleChoose(choice: "merge" | "use_cloud") {
    setSubmitting(choice);
    setError(null);
    try {
      const res = await resolveGoogleConflict(choice);
      onResolved({
        choice,
        profileId: res.profileId,
        dashboard: res.dashboard,
        profileChanged: res.profileChanged,
      });
    } catch (err) {
      const status = (err as { status?: number })?.status;
      const clearPending = (err as { data?: { clearPending?: boolean } })?.data?.clearPending;
      if (clearPending === true || status === 400 || status === 401 || status === 409 || status === 500 || status === 503) {
        setNeedsRestart(true);
      }
      setError(formatUserError(err, "Could not update your account. Your current marks are unchanged."));
      setSubmitting(null);
    }
  }

  const src = previewData?.preview.source;
  const tgt = previewData?.preview.target;
  const collisions = previewData?.preview.collisions ?? 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="google-conflict-title"
    >
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-[#2C2B30] p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-white shadow-2xl sm:pb-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-widest text-white/45">
              Account Conflict
            </p>
            <h2 id="google-conflict-title" className="mt-1 font-serif text-lg font-semibold text-white">
              Choose which marks to keep
            </h2>
          </div>
          <button
            type="button"
            disabled={Boolean(submitting)}
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-white/50 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            ✕
          </button>
        </div>

        <p className="mt-2 text-xs leading-relaxed text-white/65">
          {previewData?.googleEmail ? (
            <>
              <span className="font-mono text-white/90">{previewData.googleEmail}</span> already has saved marks, and this browser also has local data. Nothing has changed yet.
            </>
          ) : (
            "This Google account already has saved marks, and this browser also has local data. Nothing has changed yet."
          )}
        </p>

        {loading && (
          <div className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-6 text-center text-xs text-white/55">
            Comparing both profiles…
          </div>
        )}

        {!loading && src && tgt && (
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <p className="font-mono text-[10px] uppercase tracking-wider text-white/45">
                This browser
              </p>
              <p className="mt-1 truncate text-xs font-medium text-white">
                {src.name || "Unnamed profile"}
              </p>
              {src.regNo && (
                <p className="truncate font-mono text-[10px] text-white/50">
                  {src.regNo}
                </p>
              )}
              <p className="mt-2 font-mono text-[11px] text-white/70">
                {src.subjectMarksCount} subjects with marks
              </p>
              <p className="font-mono text-[11px] text-white/55">
                {src.extraMarksCount} extra mark{src.extraMarksCount === 1 ? "" : "s"}
              </p>
              {src.hasCustomSubjects && (
                <p className="font-mono text-[11px] text-white/55">
                  {src.customSubjectsCount} configured subject{src.customSubjectsCount === 1 ? "" : "s"}
                </p>
              )}
            </div>

            <div className="rounded-xl border border-[#3B48F6]/40 bg-[#3B48F6]/10 p-3">
              <p className="font-mono text-[10px] uppercase tracking-wider text-[#B6BCFF]">
                Google cloud
              </p>
              <p className="mt-1 truncate text-xs font-medium text-white">
                {tgt.name || "Unnamed profile"}
              </p>
              {tgt.regNo && (
                <p className="truncate font-mono text-[10px] text-[#B6BCFF]/80">
                  {tgt.regNo}
                </p>
              )}
              <p className="mt-2 font-mono text-[11px] text-white/80">
                {tgt.subjectMarksCount} subjects with marks
              </p>
              <p className="font-mono text-[11px] text-white/65">
                {tgt.extraMarksCount} extra mark{tgt.extraMarksCount === 1 ? "" : "s"}
              </p>
              {tgt.hasCustomSubjects && (
                <p className="font-mono text-[11px] text-white/65">
                  {tgt.customSubjectsCount} configured subject{tgt.customSubjectsCount === 1 ? "" : "s"}
                </p>
              )}
            </div>
          </div>
        )}

        {!loading && src && tgt && (
          <p className="mt-2.5 text-[11px] text-white/55">
            {collisions > 0
              ? `${collisions} overlapping subject${collisions === 1 ? "" : "s"}: Merge keeps every entered mark and picks the most recently updated value on ties.`
              : "Merge combines all marks from both sides with zero data loss."}
          </p>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {error}
          </p>
        )}

        {!loading && !confirmUseCloud && (
          <div className="mt-4 flex flex-col gap-2">
            {needsRestart &&
              (onRetrySignIn ? (
                <button
                  type="button"
                  onClick={onRetrySignIn}
                  className="btn-press inline-flex h-10 w-full items-center justify-center rounded-xl border border-[#3B48F6]/70 bg-[#3B48F6] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#303CE0]"
                >
                  Try signing in again
                </button>
              ) : (
                <a
                  href="/api/auth/google/start"
                  className="btn-press inline-flex h-10 w-full items-center justify-center rounded-xl border border-[#3B48F6]/70 bg-[#3B48F6] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#303CE0]"
                >
                  Try signing in again
                </a>
              ))}
            {src && tgt && !needsRestart && (
              <button
                type="button"
                disabled={Boolean(submitting)}
                onClick={() => void handleChoose("merge")}
                className="btn-press inline-flex h-10 w-full items-center justify-center rounded-xl border border-[#3B48F6]/70 bg-[#3B48F6] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#303CE0] disabled:opacity-50"
              >
                {submitting === "merge" ? "Merging marks…" : "Merge both (recommended)"}
              </button>
            )}
            {src && tgt && !needsRestart && (
              <button
                type="button"
                disabled={Boolean(submitting)}
                onClick={() => setConfirmUseCloud(true)}
                className="btn-press inline-flex h-9 w-full items-center justify-center rounded-xl border border-white/15 bg-white/[0.04] px-4 text-xs font-medium text-white/75 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                Use cloud data only…
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(submitting)}
              onClick={onClose}
              className="mt-0.5 inline-flex h-8 w-full items-center justify-center rounded-lg font-mono text-[11px] text-white/45 hover:text-white/80 disabled:opacity-40"
            >
              Cancel (keep this browser unchanged)
            </button>
          </div>
        )}

        {!loading && confirmUseCloud && (
          <div className="mt-4 rounded-xl border border-amber-400/35 bg-amber-500/10 p-3">
            <p className="text-xs font-medium text-amber-100">
              Switch this browser to your Google cloud marks?
            </p>
            <p className="mt-1 text-[11px] text-amber-200/80">
              Marks shown on this browser will be replaced by your cloud profile. Choose Merge instead if you want to keep both.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                disabled={Boolean(submitting)}
                onClick={() => void handleChoose("use_cloud")}
                className="btn-press inline-flex h-9 flex-1 items-center justify-center rounded-lg border border-amber-300/50 bg-amber-500/25 px-3 text-xs font-semibold text-amber-100 hover:bg-amber-500/35 disabled:opacity-50"
              >
                {submitting === "use_cloud" ? "Switching…" : "Confirm switch"}
              </button>
              <button
                type="button"
                disabled={Boolean(submitting)}
                onClick={() => setConfirmUseCloud(false)}
                className="inline-flex h-9 items-center justify-center rounded-lg border border-white/15 px-3 text-xs text-white/75 hover:bg-white/10 disabled:opacity-50"
              >
                Back
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
