"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import Stepper, { Step } from "@/components/reactbits/Stepper";
import StatusMark from "@/components/reactbits/StatusMark";
import { OriginRect, useOriginTransition } from "@/components/useOriginTransition";
import {
  ApiError,
  PROFILE_DRAFT_KEY,
  PROFILE_PROMPT_DISMISSED_KEY,
  ensureSession,
  formatUserError,
  listActiveDevices,
  resetBrowserSession,
  revokeOtherDevices,
  safeJsonParse,
  unlinkGoogleAccount,
  updateProfileDetails,
} from "@/lib/device";
import { signOutFirebaseSilently } from "@/lib/firebaseClient";
import { IS_DEV_UI_PREVIEW } from "@/lib/previewData";
import GoogleIcon from "@/components/GoogleIcon";

export type ProfileModalMode = "onboarding" | "edit";
export type ProfileStep = 1 | 2 | 3;

export const PROFILE_NAME_MAX = 100;
export const PROFILE_REG_NO_MAX = 40;
export const PROFILE_PIN_RE = /^\d{4,6}$/;

export interface ProfileStepValidationInput {
  name: string;
  regNo: string;
  recoveryPin: string;
  canClearExisting?: boolean;
}

export function validateProfileStep(
  step: ProfileStep,
  input: ProfileStepValidationInput
): { ok: true } | { ok: false; error: string } {
  const trimmedName = input.name.trim();
  const trimmedRegNo = input.regNo.trim();
  const trimmedPin = input.recoveryPin.trim();

  if (step === 1) {
    if (trimmedName.length > PROFILE_NAME_MAX) {
      return {
        ok: false,
        error: `Name must be ${PROFILE_NAME_MAX} characters or fewer.`,
      };
    }
    return { ok: true };
  }

  if (step === 2) {
    if (trimmedRegNo.length > PROFILE_REG_NO_MAX) {
      return {
        ok: false,
        error: `Registration No. must be ${PROFILE_REG_NO_MAX} characters or fewer.`,
      };
    }
    return { ok: true };
  }

  if (trimmedPin !== "" && !PROFILE_PIN_RE.test(trimmedPin)) {
    return { ok: false, error: "Recovery PIN must be 4 to 6 digits." };
  }

  const hasPayload = Boolean(
    trimmedName || trimmedRegNo || trimmedPin || input.canClearExisting
  );
  if (!hasPayload) {
    return {
      ok: false,
      error: "Enter your name, registration number, or a Recovery PIN to save.",
    };
  }

  return { ok: true };
}

interface ProfileModalProps {
  defaultName?: string;
  defaultRegNo?: string;
  hasRecoveryPin?: boolean;
  hasRecoveryKey?: boolean;
  googleAuthEnabled?: boolean;
  googleAuthProvider?: "firebase" | "oauth" | "disabled";
  googleLinked?: boolean;
  googleEmail?: string | null;
  hasSession?: boolean;
  isOffline?: boolean;
  mode?: ProfileModalMode;
  initialStep?: ProfileStep;
  originRect?: OriginRect | null;
  embedded?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onFlushPending?: () => Promise<{ ok: boolean; error?: string }>;
  onStartGoogleSignIn?: () => Promise<void>;
  onGoogleUnlinked?: () => void;
  onClose: () => void;
  onSaved: (name: string, regNo: string, hasRecoveryPin?: boolean) => void;
}

interface ProfileDraft {
  name?: string;
  regNo?: string;
}

const ACCENT = "#9B6BFF";
const GLOW = "rgba(155,107,255,0.38)";

function readProfileDraft(): ProfileDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(PROFILE_DRAFT_KEY);
    if (!raw) return null;
    const parsed = safeJsonParse<ProfileDraft>(raw);
    if (typeof parsed !== "object" || !parsed || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeProfileDraft(
  name: string,
  regNo: string,
  defaultName: string,
  defaultRegNo: string
) {
  if (typeof window === "undefined") return;
  try {
    if (name === defaultName && regNo === defaultRegNo) {
      localStorage.removeItem(PROFILE_DRAFT_KEY);
    } else {
      localStorage.setItem(PROFILE_DRAFT_KEY, JSON.stringify({ name, regNo }));
    }
  } catch {
    /* ignore quota errors */
  }
}

export default function ProfileModal({
  defaultName = "",
  defaultRegNo = "",
  hasRecoveryPin = false,
  hasRecoveryKey = false,
  googleAuthEnabled = false,
  googleLinked = false,
  googleEmail = null,
  hasSession = true,
  isOffline = false,
  mode,
  initialStep = 1,
  originRect = null,
  embedded = false,
  onBusyChange,
  onFlushPending,
  onStartGoogleSignIn,
  onGoogleUnlinked,
  onClose,
  onSaved,
}: ProfileModalProps) {
  const resolvedMode: ProfileModalMode =
    mode ?? (!defaultName && !defaultRegNo ? "onboarding" : "edit");
  const isOnboarding = resolvedMode === "onboarding";
  const clampedInitialStep: ProfileStep =
    initialStep === 3 ? 3 : initialStep === 2 ? 2 : 1;

  const initialDraft = readProfileDraft();
  const hasRestoredDraft = Boolean(
    initialDraft &&
      ((typeof initialDraft.name === "string" && initialDraft.name !== defaultName) ||
        (typeof initialDraft.regNo === "string" && initialDraft.regNo !== defaultRegNo))
  );

  const [name, setName] = useState(
    hasRestoredDraft && typeof initialDraft?.name === "string"
      ? initialDraft.name
      : defaultName
  );
  const [regNo, setRegNo] = useState(
    hasRestoredDraft && typeof initialDraft?.regNo === "string"
      ? initialDraft.regNo
      : defaultRegNo
  );
  const [draftRestored, setDraftRestored] = useState(hasRestoredDraft);
  const [recoveryPin, setRecoveryPin] = useState("");
  const [activeStep, setActiveStep] = useState<number>(clampedInitialStep);
  const [status, setStatus] = useState<"idle" | "loading" | "error" | "success">("idle");
  const [errorMsg, setErrorMsg] = useState("");
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleMsg, setGoogleMsg] = useState<string | null>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [confirmRevokeOthers, setConfirmRevokeOthers] = useState(false);
  const [otherDevicesCount, setOtherDevicesCount] = useState<number | null>(null);
  const [revokeOthersMsg, setRevokeOthersMsg] = useState<string | null>(null);

  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedPayloadRef = useRef<{
    name: string;
    regNo: string;
    hasRecoveryPin: boolean;
  } | null>(null);
  const committedRef = useRef(false);
  const statusRef = useRef(status);
  const onSavedRef = useRef(onSaved);
  statusRef.current = status;
  onSavedRef.current = onSaved;

  useEffect(() => {
    onBusyChange?.(status === "loading" || status === "success");
  }, [status, onBusyChange]);

  const { panelRef, contentRef, backdropRef, requestClose } = useOriginTransition({
    originRect,
    onClose,
    sheetOnMobile: true,
    lockBodyScroll: !embedded,
    handleEscape: !embedded,
    canClose: () => statusRef.current !== "loading" && statusRef.current !== "success",
  });

  function commitSavedIfPending() {
    if (committedRef.current || !savedPayloadRef.current) return;
    committedRef.current = true;
    const saved = savedPayloadRef.current;
    onSavedRef.current(saved.name, saved.regNo, saved.hasRecoveryPin);
  }

  function handleDismiss() {
    if (statusRef.current === "loading") return;
    if (statusRef.current === "success") {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      if (embedded) {
        commitSavedIfPending();
        onClose();
      } else {
        requestClose({ force: true, afterClose: commitSavedIfPending });
      }
      return;
    }
    if (embedded) onClose();
    else requestClose();
  }

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const pinValid = recoveryPin === "" || PROFILE_PIN_RE.test(recoveryPin);
  const canClearExisting = Boolean(defaultName || defaultRegNo);
  const hasPayload = Boolean(
    name.trim() || regNo.trim() || recoveryPin || canClearExisting
  );
  const isDirty = Boolean(
    name !== defaultName || regNo !== defaultRegNo || recoveryPin !== ""
  );
  const offlineNow =
    isOffline || (typeof navigator !== "undefined" && navigator.onLine === false);

  function clearError() {
    if (errorMsg) setErrorMsg("");
    if (status === "error") setStatus("idle");
  }

  function updateName(val: string) {
    setName(val);
    clearError();
    writeProfileDraft(val, regNo, defaultName, defaultRegNo);
  }

  function updateRegNo(val: string) {
    setRegNo(val);
    clearError();
    writeProfileDraft(name, val, defaultName, defaultRegNo);
  }

  function updateRecoveryPin(val: string) {
    setRecoveryPin(val.replace(/\D/g, ""));
    clearError();
  }

  function discardDraft() {
    setName(defaultName);
    setRegNo(defaultRegNo);
    setDraftRestored(false);
    setErrorMsg("");
    setStatus("idle");
    try {
      localStorage.removeItem(PROFILE_DRAFT_KEY);
    } catch {
      /* ignore */
    }
  }

  function validateStepAt(step: ProfileStep): boolean {
    const result = validateProfileStep(step, {
      name,
      regNo,
      recoveryPin,
      canClearExisting,
    });
    if (!result.ok) {
      setErrorMsg(result.error);
      setStatus("error");
      return false;
    }
    return true;
  }

  function advanceFromStep(current: 1 | 2) {
    if (!validateStepAt(current)) return;
    setErrorMsg("");
    if (status === "error") setStatus("idle");
    setActiveStep(current + 1);
  }

  async function handleSave() {
    if (status === "loading" || status === "success") return;

    if (!validateStepAt(1)) {
      setActiveStep(1);
      return;
    }
    if (!validateStepAt(2)) {
      setActiveStep(2);
      return;
    }
    if (!validateStepAt(3)) {
      setActiveStep(3);
      return;
    }

    if (offlineNow || !hasSession) {
      setErrorMsg(
        offlineNow
          ? "Offline — your draft is saved locally. Connect to internet and hit Save."
          : "Device session not initialized yet. Reconnect to save profile details."
      );
      setStatus("error");
      setActiveStep(3);
      return;
    }

    setStatus("loading");
    setErrorMsg("");

    try {
      const res = await updateProfileDetails({
        name,
        reg_no: regNo,
        ...(recoveryPin ? { recoveryPin } : {}),
      });

      try {
        localStorage.removeItem(PROFILE_DRAFT_KEY);
      } catch {
        /* ignore */
      }

      const nextHasPin = res.hasRecoveryPin ?? hasRecoveryPin;
      savedPayloadRef.current = {
        name,
        regNo,
        hasRecoveryPin: nextHasPin,
      };
      setDraftRestored(false);
      setStatus("success");
      setActiveStep(4);
      closeTimerRef.current = setTimeout(() => {
        if (embedded) {
          commitSavedIfPending();
          onClose();
        } else {
          requestClose({ force: true, afterClose: commitSavedIfPending });
        }
      }, 650);
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 409) {
        setActiveStep(2);
      } else {
        setActiveStep(3);
      }
      setErrorMsg(formatUserError(err, "Couldn't save details. Try again."));
      setStatus("error");
    }
  }

  const trimmedNamePreview = name.trim();
  const trimmedRegNoPreview = regNo.trim();

  const innerHeader = !embedded ? (
    <div className="mb-3 flex items-center justify-between gap-2">
      <div>
        <p className="font-mono text-[10px] uppercase tracking-widest text-white/40">
          {isOnboarding ? "Quick Setup" : "Profile Settings"}
        </p>
        <h2
          id="profile-modal-title"
          className="font-serif text-lg font-semibold text-white"
        >
          {isOnboarding ? "Set Up Your Profile" : "Edit Profile"}
        </h2>
      </div>
      <button
        type="button"
        aria-label="Close"
        disabled={status === "loading"}
        onClick={handleDismiss}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/55 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-30"
      >
        <svg
          aria-hidden="true"
          className="h-5 w-5"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M6 18L18 6M6 6l12 12"
          />
        </svg>
      </button>
    </div>
  ) : null;

  const modalBody = (
    <>
      {innerHeader}

        <p className="mb-4 text-xs leading-relaxed text-white/55">
          {isOnboarding
            ? "Add your name, registration number, and an optional Recovery PIN. Everything stays synced across your devices."
            : "Jump to any step to update your details or set a new Recovery PIN across your synced devices."}
        </p>

        {draftRestored && status !== "success" && (
          <div className="mb-3 flex items-center justify-between gap-2 rounded-xl border border-[#9B6BFF]/40 bg-[#9B6BFF]/15 px-3 py-2 text-[11px] text-white">
            <span>Restored unsaved draft</span>
            <button
              type="button"
              onClick={discardDraft}
              className="inline-flex shrink-0 items-center rounded px-1.5 py-0.5 font-mono text-[10px] underline hover:text-white"
            >
              Discard
            </button>
          </div>
        )}

        {offlineNow && status !== "success" && (
          <div className="mb-3 rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
            Offline — Name &amp; Reg No. edits stay saved locally until you reconnect and Save.
          </div>
        )}

        {isOnboarding && !googleLinked && status !== "success" && (
          <div className="mb-4 rounded-xl border border-[#3B48F6]/35 bg-[#3B48F6]/12 p-3">
            <p className="font-mono text-[10px] uppercase tracking-wider text-[#B6BCFF]">
              Already have an account?
            </p>
            <p className="mt-0.5 text-xs text-white/75">
              Sign in to bring back your saved marks — no need to set up a new profile.
            </p>
            {googleMsg && (
              <p role="alert" className="mt-2 text-[11px] text-amber-200">
                {googleMsg}
              </p>
            )}
            <div className="mt-2.5 flex flex-col gap-2">
              {googleAuthEnabled && (
                <button
                  type="button"
                  disabled={googleBusy || isOffline}
                  onClick={async () => {
                    setGoogleBusy(true);
                    setGoogleMsg(null);
                    try {
                      if (IS_DEV_UI_PREVIEW) {
                        setGoogleMsg(
                          "UI preview mode — configure Firebase Auth (or Google OAuth) & set GOOGLE_AUTH_ENABLED=1 to enable live sign-in."
                        );
                        setGoogleBusy(false);
                        return;
                      }
                      if (onStartGoogleSignIn) {
                        await onStartGoogleSignIn();
                        return;
                      }
                      if (onFlushPending) {
                        const flushed = await onFlushPending();
                        if (!flushed.ok) {
                          setGoogleMsg(
                            flushed.error ??
                              "Finish syncing your offline marks before signing in with Google."
                          );
                          setGoogleBusy(false);
                          return;
                        }
                      }
                      await ensureSession();
                      window.location.assign("/api/auth/google/start");
                    } catch (err) {
                      setGoogleMsg(formatUserError(err, "Could not start Google sign-in."));
                      setGoogleBusy(false);
                    }
                  }}
                  className="btn-press inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-white/25 bg-white/[0.1] px-3 text-xs font-semibold text-white transition-colors hover:border-white/40 hover:bg-white/[0.16] disabled:opacity-45"
                >
                  {!googleBusy && <GoogleIcon className="h-4 w-4 shrink-0" />}
                  <span>{googleBusy ? "Continuing to Google…" : "Sign in with Google"}</span>
                </button>
              )}
              <Link
                href="/recover?force=true"
                onClick={handleDismiss}
                className="inline-flex h-7 items-center justify-center rounded-lg font-mono text-[11px] text-white/70 underline decoration-white/30 underline-offset-4 transition-colors hover:text-white"
              >
                Restore with Reg No + PIN / Recovery Key →
              </Link>
            </div>
          </div>
        )}

        <Stepper
          step={activeStep}
          linear={isOnboarding && clampedInitialStep === 1}
          indicator="numbers"
          orientation="horizontal"
          transition="slide"
          frame={false}
          width="100%"
          theme="dark"
          accentColor={ACCENT}
          disableStepIndicators={status === "loading" || status === "success"}
          backButtonText="Back"
          nextButtonText="Continue"
          completeButtonText={
            status === "loading"
              ? "Saving…"
              : status === "success"
                ? "Saved ✓"
                : "Save"
          }
          backButtonProps={{
            disabled: status === "loading" || status === "success",
            onClick: () => {
              setErrorMsg("");
              if (status === "error") setStatus("idle");
            },
          }}
          nextButtonProps={{
            disabled:
              status === "loading" ||
              status === "success" ||
              (activeStep === 3 && (!hasPayload || !pinValid)),
            onClick: (e) => {
              if (activeStep === 1 || activeStep === 2) {
                if (!validateStepAt(activeStep)) {
                  e.preventDefault();
                }
                return;
              }
              if (activeStep === 3) {
                e.preventDefault();
                void handleSave();
              }
            },
          }}
          onStepChange={(next) => {
            if (next > activeStep && (activeStep === 1 || activeStep === 2)) {
              if (!validateStepAt(activeStep)) return;
            }
            setErrorMsg("");
            if (status === "error") setStatus("idle");
            setActiveStep(next);
          }}
          onFinalStepCompleted={() => {
            void handleSave();
          }}
          completedContent={
            <div className="flex flex-col items-center justify-center py-4 text-center">
              <StatusMark
                status="done"
                strike={false}
                size={36}
                doneColor="#34d399"
                className="mb-3"
              />
              <p className="font-serif text-base font-semibold text-white">
                Profile Saved
              </p>
              <p className="mt-1 font-mono text-xs text-white/60">
                {trimmedNamePreview || "Anonymous"}
                {trimmedRegNoPreview ? ` · ${trimmedRegNoPreview}` : ""}
              </p>
              {(recoveryPin || hasRecoveryPin) && (
                <p className="mt-1.5 font-mono text-[10px] text-emerald-300/85">
                  Recovery PIN active ✓
                </p>
              )}
            </div>
          }
        >
          <Step title="Name">
            <label className="block">
              <span className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-white/55">
                <span>Your Name (optional)</span>
                <span className="font-mono text-[10px] text-white/35">
                  {name.trim().length}/{PROFILE_NAME_MAX}
                </span>
              </span>
              <input
                name="name"
                type="text"
                autoComplete="name"
                className="glass-input px-3 py-2.5 text-left"
                style={{
                  textAlign: "left",
                  ["--accent" as string]: ACCENT,
                  ["--glow" as string]: GLOW,
                }}
                value={name}
                onChange={(e) => updateName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    advanceFromStep(1);
                  }
                }}
                placeholder="John Doe"
              />
            </label>
            <p className="mt-2 text-[11px] text-white/40">
              Shown in your header badge and pre-filled if you contact support.
            </p>
          </Step>

          <Step title="Reg No.">
            <label className="block">
              <span className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-white/55">
                <span>Registration No. (optional)</span>
                <span className="font-mono text-[10px] text-white/35">
                  {regNo.trim().length}/{PROFILE_REG_NO_MAX}
                </span>
              </span>
              <input
                name="regNo"
                type="text"
                autoComplete="off"
                spellCheck={false}
                className="glass-input px-3 py-2.5 text-left"
                style={{
                  textAlign: "left",
                  ["--accent" as string]: ACCENT,
                  ["--glow" as string]: GLOW,
                }}
                value={regNo}
                onChange={(e) => updateRegNo(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    advanceFromStep(2);
                  }
                }}
                placeholder="e.g. 23MBA001"
              />
            </label>
            <p className="mt-2 text-[11px] text-white/40">
              Unique per profile — paired with your Recovery PIN to restore marks on another device.
            </p>
          </Step>

          <Step title="PIN">
            <label className="block">
              <span className="mb-1.5 flex items-center justify-between gap-2 text-[11px] font-medium text-white/55">
                <span>Recovery PIN (optional, 4–6 digits)</span>
                {hasRecoveryPin && (
                  <span className="shrink-0 font-mono text-[10px] text-emerald-400/85">
                    PIN set ✓
                  </span>
                )}
              </span>
              <input
                name="recoveryPin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                maxLength={6}
                className="glass-input px-3 py-2.5 text-left tracking-widest"
                style={{
                  textAlign: "left",
                  ["--accent" as string]: ACCENT,
                  ["--glow" as string]: GLOW,
                }}
                value={recoveryPin}
                onChange={(e) => updateRecoveryPin(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSave();
                  }
                }}
                placeholder={
                  hasRecoveryPin ? "•••• (enter to change)" : "Protects account recovery"
                }
              />
            </label>

            {recoveryPin !== "" && !pinValid && (
              <p className="mt-1.5 text-[11px] text-amber-300/90">
                Enter {4 - recoveryPin.length} more{" "}
                {4 - recoveryPin.length === 1 ? "digit" : "digits"} (4–6 digits total).
              </p>
            )}

            {(recoveryPin !== "" || hasRecoveryPin) && !trimmedRegNoPreview && (
              <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-amber-400/20 bg-amber-500/[0.08] px-2.5 py-1.5 text-[11px] text-amber-200/90">
                <span>Add a Reg No. to restore via PIN later.</span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveStep(2);
                  }}
                  className="shrink-0 font-mono text-[10px] underline hover:text-white"
                >
                  Add Reg No.
                </button>
              </div>
            )}

            <p className="mt-2 text-[10px] leading-relaxed text-white/40">
              Never share your PIN or Recovery Key — we will never ask for them by email or support.
            </p>

            <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2">
              <p className="font-mono text-[10px] uppercase tracking-wider text-white/40">
                Summary
              </p>
              <p className="mt-0.5 truncate text-xs text-white/80">
                {trimmedNamePreview || (
                  <span className="text-white/35">No name</span>
                )}
                <span className="mx-1.5 text-white/25">·</span>
                <span className="font-mono">
                  {trimmedRegNoPreview || (
                    <span className="text-white/35">No reg no.</span>
                  )}
                </span>
              </p>
            </div>
          </Step>
        </Stepper>

        {status === "error" && errorMsg && (
          <p role="alert" className="mt-3 text-xs text-rose-400">
            {errorMsg}
          </p>
        )}

        {(!isOnboarding || googleLinked) && (googleAuthEnabled || googleLinked) && status !== "success" && (
          <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.03] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="font-mono text-[10px] uppercase tracking-wider text-white/45">
                  Google Backup (optional)
                </p>
                {googleLinked ? (
                  <p className="mt-0.5 truncate text-xs text-emerald-300">
                    Synced to Google{googleEmail ? ` · ${googleEmail}` : ""}
                  </p>
                ) : (
                  <p className="mt-0.5 text-xs text-white/65">
                    Saved on this device · link Google to keep marks across browsers
                  </p>
                )}
              </div>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                  googleLinked
                    ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200"
                    : "border-white/15 bg-white/[0.04] text-white/55"
                }`}
              >
                {googleLinked ? "Synced" : "Local device"}
              </span>
            </div>

            {googleMsg && (
              <p role="alert" className="mt-2 text-[11px] text-amber-200">
                {googleMsg}
              </p>
            )}

            {!googleLinked && googleAuthEnabled && (
              <div className="mt-2.5">
                <button
                  type="button"
                  disabled={googleBusy || isOffline}
                  onClick={async () => {
                    setGoogleBusy(true);
                    setGoogleMsg(null);
                    try {
                      if (IS_DEV_UI_PREVIEW) {
                        setGoogleMsg(
                          "UI preview mode — configure Firebase Auth (or Google OAuth) & set GOOGLE_AUTH_ENABLED=1 to enable live sign-in."
                        );
                        setGoogleBusy(false);
                        return;
                      }
                      if (onStartGoogleSignIn) {
                        await onStartGoogleSignIn();
                        return;
                      }
                      if (onFlushPending) {
                        const flushed = await onFlushPending();
                        if (!flushed.ok) {
                          setGoogleMsg(
                            flushed.error ??
                              "Finish syncing your offline marks before signing in with Google."
                          );
                          setGoogleBusy(false);
                          return;
                        }
                      }
                      await ensureSession();
                      window.location.assign("/api/auth/google/start");
                    } catch (err) {
                      setGoogleMsg(formatUserError(err, "Could not start Google sign-in."));
                      setGoogleBusy(false);
                    }
                  }}
                  className="btn-press inline-flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-white/20 bg-white/[0.08] px-3 text-xs font-medium text-white transition-colors hover:border-white/35 hover:bg-white/[0.14] disabled:opacity-45"
                >
                  {!googleBusy && <GoogleIcon className="h-4 w-4 shrink-0" />}
                  <span>{googleBusy ? "Saving marks & redirecting…" : "Sign in with Google"}</span>
                </button>
                <p className="mt-1.5 text-[10px] leading-relaxed text-white/40">
                  Your current browser marks are saved first and kept on your Google account. Email &amp; name are stored for display only and deleted when unlinked.
                </p>
              </div>
            )}

            {googleLinked && !confirmUnlink && !confirmSignOut && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={googleBusy}
                  onClick={() => {
                    setGoogleMsg(null);
                    setConfirmSignOut(true);
                  }}
                  className="inline-flex h-8 items-center justify-center rounded-lg border border-white/15 bg-white/[0.05] px-3 font-mono text-[11px] text-white/80 hover:bg-white/10 disabled:opacity-40"
                >
                  Sign out
                </button>
                <button
                  type="button"
                  disabled={googleBusy || isOffline}
                  onClick={() => {
                    setGoogleMsg(null);
                    setConfirmUnlink(true);
                  }}
                  className="inline-flex h-8 items-center justify-center rounded-lg border border-rose-400/25 bg-rose-500/10 px-3 font-mono text-[11px] text-rose-200 hover:bg-rose-500/20 disabled:opacity-40"
                >
                  Unlink Google
                </button>
              </div>
            )}

            {googleLinked && confirmUnlink && (
              <div className="mt-2.5 rounded-lg border border-rose-400/30 bg-rose-500/10 p-2.5">
                <p className="text-[11px] text-rose-100">
                  {hasRecoveryPin || hasRecoveryKey
                    ? "Your marks stay safe on this profile anonymously after unlinking."
                    : "You have no Recovery PIN or Backup Key set. If you clear cookies after unlinking, you could lose access to this profile."}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={async () => {
                      setGoogleBusy(true);
                      setGoogleMsg(null);
                      try {
                        await unlinkGoogleAccount();
                        setConfirmUnlink(false);
                        onGoogleUnlinked?.();
                      } catch (err) {
                        setGoogleMsg(formatUserError(err, "Could not unlink Google account."));
                      } finally {
                        setGoogleBusy(false);
                      }
                    }}
                    className="inline-flex h-7 items-center rounded-md bg-rose-500/30 px-2.5 font-mono text-[10px] font-semibold text-rose-100 hover:bg-rose-500/45 disabled:opacity-40"
                  >
                    {googleBusy ? "Unlinking…" : "Confirm unlink"}
                  </button>
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => setConfirmUnlink(false)}
                    className="inline-flex h-7 items-center rounded-md border border-white/15 px-2.5 font-mono text-[10px] text-white/75 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {googleLinked && confirmSignOut && (
              <div className="mt-2.5 rounded-lg border border-white/15 bg-white/[0.04] p-2.5">
                <p className="text-[11px] text-white/80">
                  Sign out detaches this browser into a fresh anonymous session. Your marks stay safe on your Google account — sign back in anytime.
                  {hasRecoveryKey ? " (A backup recovery key is also configured.)" : ""}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={async () => {
                      setGoogleBusy(true);
                      setGoogleMsg(null);
                      try {
                        if (onFlushPending) {
                          const flushed = await onFlushPending();
                          if (!flushed.ok) {
                            setGoogleMsg(
                              flushed.error ??
                                "Finish saving pending marks before signing out."
                            );
                            setGoogleBusy(false);
                            return;
                          }
                        }
                        await signOutFirebaseSilently();
                        await resetBrowserSession();
                        try {
                          localStorage.setItem(PROFILE_PROMPT_DISMISSED_KEY, "true");
                          sessionStorage.setItem("mba-tracker:just-signed-out", "1");
                        } catch {
                          /* ignore storage access errors */
                        }
                        window.location.reload();
                      } catch (err) {
                        setGoogleMsg(formatUserError(err, "Could not sign out."));
                        setGoogleBusy(false);
                      }
                    }}
                    className="inline-flex h-7 items-center rounded-md bg-white/15 px-2.5 font-mono text-[10px] font-semibold text-white hover:bg-white/25 disabled:opacity-40"
                  >
                    {googleBusy ? "Signing out…" : "Confirm sign out"}
                  </button>
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => setConfirmSignOut(false)}
                    className="inline-flex h-7 items-center rounded-md border border-white/15 px-2.5 font-mono text-[10px] text-white/75 hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {(googleLinked || hasRecoveryPin || hasRecoveryKey) && hasSession && status !== "success" && (
          <div className="mt-2.5 rounded-xl border border-white/10 bg-white/[0.02] p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-[10px] uppercase tracking-wider text-white/45">
                Session Security
              </p>
              {!confirmRevokeOthers && (
                <button
                  type="button"
                  disabled={googleBusy || isOffline}
                  onClick={async () => {
                    setRevokeOthersMsg(null);
                    if (IS_DEV_UI_PREVIEW) {
                      setOtherDevicesCount(1);
                      setConfirmRevokeOthers(true);
                      return;
                    }
                    setGoogleBusy(true);
                    try {
                      const info = await listActiveDevices();
                      setOtherDevicesCount(info.otherCount);
                      setConfirmRevokeOthers(true);
                    } catch (err) {
                      setRevokeOthersMsg(formatUserError(err, "Could not check active devices."));
                    } finally {
                      setGoogleBusy(false);
                    }
                  }}
                  className="inline-flex h-7 items-center justify-center rounded-lg border border-white/15 bg-white/[0.04] px-2.5 font-mono text-[10px] text-white/75 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  Sign out other devices
                </button>
              )}
            </div>
            {revokeOthersMsg && (
              <p role="status" className="mt-1.5 text-[11px] text-white/75">
                {revokeOthersMsg}
              </p>
            )}
            {confirmRevokeOthers && (
              <div className="mt-2 rounded-lg border border-amber-400/25 bg-amber-500/10 p-2.5">
                <p className="text-[11px] text-amber-100">
                  {otherDevicesCount === 0
                    ? "No other active devices are currently linked to this profile."
                    : `Sign out ${otherDevicesCount ?? "all"} other active device${otherDevicesCount === 1 ? "" : "s"}? This browser stays signed in.`}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  {otherDevicesCount !== 0 && (
                    <button
                      type="button"
                      disabled={googleBusy}
                      onClick={async () => {
                        if (IS_DEV_UI_PREVIEW) {
                          setConfirmRevokeOthers(false);
                          setRevokeOthersMsg("Signed out 1 other device (preview).");
                          return;
                        }
                        setGoogleBusy(true);
                        setRevokeOthersMsg(null);
                        try {
                          const res = await revokeOtherDevices();
                          setConfirmRevokeOthers(false);
                          setRevokeOthersMsg(
                            res.revokedCount > 0
                              ? `Signed out ${res.revokedCount} other device${res.revokedCount === 1 ? "" : "s"}.`
                              : "No other active devices found."
                          );
                        } catch (err) {
                          setRevokeOthersMsg(formatUserError(err, "Could not sign out other devices."));
                        } finally {
                          setGoogleBusy(false);
                        }
                      }}
                      className="inline-flex h-7 items-center rounded-md bg-amber-500/30 px-2.5 font-mono text-[10px] font-semibold text-amber-100 hover:bg-amber-500/45 disabled:opacity-40"
                    >
                      {googleBusy ? "Signing out…" : "Confirm"}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => setConfirmRevokeOthers(false)}
                    className="inline-flex h-7 items-center rounded-md border border-white/15 px-2.5 font-mono text-[10px] text-white/75 hover:bg-white/10"
                  >
                    {otherDevicesCount === 0 ? "Close" : "Cancel"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {status !== "success" && (
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/[0.07] pt-3">
            {isOnboarding ? (
              <button
                type="button"
                disabled={status === "loading"}
                onClick={handleDismiss}
                className="font-mono text-[11px] text-white/45 transition-colors hover:text-white/80 disabled:opacity-40"
              >
                Skip for now
              </button>
            ) : (
              <button
                type="button"
                disabled={status === "loading"}
                onClick={handleDismiss}
                className="font-mono text-[11px] text-white/45 transition-colors hover:text-white/80 disabled:opacity-40"
              >
                Cancel
              </button>
            )}

            {!isOnboarding && activeStep < 3 && isDirty && (
              <button
                type="button"
                disabled={status === "loading" || !hasPayload || !pinValid}
                onClick={() => void handleSave()}
                className="inline-flex h-8 items-center justify-center rounded-lg border border-[#3B48F6]/50 bg-[#3B48F6]/20 px-3 font-mono text-[11px] font-medium text-white transition-colors hover:bg-[#3B48F6]/35 disabled:opacity-40"
              >
                {status === "loading" ? "Saving…" : "Save changes now"}
              </button>
            )}
          </div>
        )}
    </>
  );

  if (embedded) return modalBody;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div
        ref={backdropRef}
        className="absolute inset-0 bg-black/70"
        onClick={handleDismiss}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-modal-title"
        className="glass-panel relative max-h-[90dvh] w-full overflow-x-hidden overflow-y-auto overscroll-contain rounded-t-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-card sm:pb-5"
        style={{ boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}
      >
        <div ref={contentRef} className="w-full">
          {modalBody}
        </div>
      </div>
    </div>
  );
}
