"use client";

import Link from "next/link";
import { CSSProperties, useCallback, useEffect, useState } from "react";
import { SupportCategory, SupportConfigResponse } from "@/types";
import {
  fetchSupportConfig,
  formatUserError,
  isNetworkError,
  readDashboardCache,
  submitSupportQuery,
} from "@/lib/device";
import { useUiSound } from "@/lib/sounds/useUiSound";
import { DEV_PREVIEW_DASHBOARD, IS_DEV_UI_PREVIEW } from "@/lib/previewData";
import BorderGlow from "@/components/reactbits/BorderGlow";
import RubberSegment, { type RubberSegmentItem } from "@/components/reactbits/RubberSegment";
import SpotlightCard from "@/components/reactbits/SpotlightCard";
import StarBorder from "@/components/reactbits/StarBorder";
import StatusMark, { type StatusMarkStatus } from "@/components/reactbits/StatusMark";

const CATEGORY_ITEMS: RubberSegmentItem[] = [
  { value: "bug", label: "Bug" },
  { value: "sync_recovery", label: "Sync" },
  { value: "grading", label: "Grading" },
  { value: "feature", label: "Feature" },
  { value: "other", label: "Other" },
];

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

interface ElectronWindow extends Window {
  electronBridge?: {
    isElectron?: boolean;
    openExternalMail?: (mailtoUrl: string) => Promise<boolean>;
  };
}

interface FormErrors {
  senderEmail?: string;
  subject?: string;
  message?: string;
}

function validateSupportForm(fields: {
  senderEmail: string;
  subject: string;
  message: string;
}): FormErrors {
  const errors: FormErrors = {};
  const email = fields.senderEmail.trim();
  const subject = fields.subject.trim();
  const message = fields.message.trim();

  if (!email) {
    errors.senderEmail = "Email address is required so we can reply.";
  } else if (email.length > 160 || !EMAIL_RE.test(email)) {
    errors.senderEmail = "Enter a valid email address (e.g. name@example.com).";
  }

  if (!subject) {
    errors.subject = "Subject is required.";
  } else if (subject.length < 3) {
    errors.subject = "Subject must be at least 3 characters.";
  } else if (subject.length > 160) {
    errors.subject = "Subject must be 160 characters or fewer.";
  }

  if (!message) {
    errors.message = "Please describe your question or issue.";
  } else if (message.length < 10) {
    errors.message = "Message must be at least 10 characters.";
  } else if (message.length > 4000) {
    errors.message = "Message must be 4000 characters or fewer.";
  }

  return errors;
}

export default function SupportClient() {
  const { enabled: soundEnabled, toggle: toggleSound, playTap, playTick } = useUiSound();

  const [category, setCategory] = useState<SupportCategory>("bug");
  const [senderName, setSenderName] = useState("");
  const [regNo, setRegNo] = useState("");
  const [senderEmail, setSenderEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");

  const [touched, setTouched] = useState<{
    senderEmail?: boolean;
    subject?: boolean;
    message?: boolean;
  }>({});
  const [submittedAttempt, setSubmittedAttempt] = useState(false);

  const [submitStatus, setSubmitStatus] = useState<StatusMarkStatus>("pending");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedTicket, setSubmittedTicket] = useState<{
    id: string;
    emailSent?: boolean;
  } | null>(null);

  const [supportConfig, setSupportConfig] = useState<SupportConfigResponse | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);
  const [copiedEmail, setCopiedEmail] = useState<"idle" | "copied" | "failed">("idle");
  const [mailNotice, setMailNotice] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);

  const loadConfig = useCallback(async () => {
    if (IS_DEV_UI_PREVIEW) {
      setSupportConfig({
        contactEmail: "support@mbagradetracker.example",
        emailEnabled: true,
      });
      setConfigError(null);
      setConfigLoaded(true);
      return;
    }
    setConfigError(null);
    try {
      const cfg = await fetchSupportConfig();
      setSupportConfig(cfg);
      setConfigError(null);
    } catch (err: unknown) {
      if (isNetworkError(err) || (typeof navigator !== "undefined" && navigator.onLine === false)) {
        setConfigError("Offline or unreachable — could not load direct contact email.");
      } else {
        setConfigError(formatUserError(err, "Could not load direct contact email."));
      }
    } finally {
      setConfigLoaded(true);
    }
  }, []);

  useEffect(() => {
    setIsOffline(typeof navigator !== "undefined" && navigator.onLine === false);
    const onOnline = () => {
      setIsOffline(false);
      void loadConfig();
    };
    const onOffline = () => setIsOffline(true);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);

    if (IS_DEV_UI_PREVIEW) {
      if (DEV_PREVIEW_DASHBOARD.profile.name) {
        setSenderName(DEV_PREVIEW_DASHBOARD.profile.name);
      }
      if (DEV_PREVIEW_DASHBOARD.profile.reg_no) {
        setRegNo(DEV_PREVIEW_DASHBOARD.profile.reg_no);
      }
      void loadConfig();
      return () => {
        window.removeEventListener("online", onOnline);
        window.removeEventListener("offline", onOffline);
      };
    }

    const cached = readDashboardCache();
    if (cached?.data.profile) {
      if (cached.data.profile.name) setSenderName(cached.data.profile.name);
      if (cached.data.profile.reg_no) setRegNo(cached.data.profile.reg_no);
    }

    void loadConfig();

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [loadConfig]);

  const errors = validateSupportForm({ senderEmail, subject, message });
  const visibleErrors: FormErrors = {
    senderEmail: touched.senderEmail || submittedAttempt ? errors.senderEmail : undefined,
    subject: touched.subject || submittedAttempt ? errors.subject : undefined,
    message: touched.message || submittedAttempt ? errors.message : undefined,
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmittedAttempt(true);
    setSubmitError(null);

    if (errors.senderEmail || errors.subject || errors.message) {
      setSubmitStatus("failed");
      return;
    }

    if (isOffline || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      setSubmitStatus("failed");
      setSubmitError(
        "No internet connection. Reconnect to send this form, or use the direct email details below."
      );
      return;
    }

    if (IS_DEV_UI_PREVIEW) {
      playTap();
      setSubmitStatus("done");
      setSubmittedTicket({ id: "preview-ticket", emailSent: true });
      setSubject("");
      setMessage("");
      setTouched({});
      setSubmittedAttempt(false);
      return;
    }

    setSubmitStatus("running");
    setSubmittedTicket(null);

    try {
      const res = await submitSupportQuery({
        sender_name: senderName.trim() || null,
        sender_email: senderEmail.trim(),
        reg_no: regNo.trim() || null,
        category,
        subject: subject.trim(),
        message: message.trim(),
      });
      playTap();
      setSubmitStatus("done");
      setSubmittedTicket({ id: res.id, emailSent: res.emailSent });
      setSubject("");
      setMessage("");
      setTouched({});
      setSubmittedAttempt(false);
    } catch (err: unknown) {
      setSubmitStatus("failed");
      if (isNetworkError(err)) {
        setIsOffline(true);
      }
      setSubmitError(formatUserError(err, "Couldn't send your support request. Try again."));
    }
  }

  async function handleCopyEmail() {
    const email = supportConfig?.contactEmail;
    if (!email) return;
    try {
      await navigator.clipboard.writeText(email);
      playTap();
      setCopiedEmail("copied");
      setTimeout(() => setCopiedEmail("idle"), 2200);
    } catch {
      setCopiedEmail("failed");
      setTimeout(() => setCopiedEmail("idle"), 3000);
    }
  }

  const contactEmail = supportConfig?.contactEmail ?? null;
  const mailtoHref = contactEmail
    ? `mailto:${encodeURIComponent(contactEmail)}?subject=${encodeURIComponent(
        `[MBA Grade Tracker] ${subject.trim() || "Support Query"}`
      )}`
    : null;

  const statusText =
    submitStatus === "running"
      ? "Sending ticket…"
      : submitStatus === "done" && submittedTicket
      ? `Ticket logged · Ref #${submittedTicket.id.slice(0, 8)}`
      : submitStatus === "failed"
      ? submitError ?? "Check highlighted fields and try again"
      : "Ready to send";

  async function handleOpenMail(e: React.MouseEvent<HTMLAnchorElement>) {
    if (!mailtoHref) return;
    const bridge = (window as ElectronWindow).electronBridge;
    if (!bridge?.isElectron) return;
    e.preventDefault();
    setMailNotice(null);
    if (typeof bridge.openExternalMail === "function") {
      try {
        const opened = await bridge.openExternalMail(mailtoHref);
        if (!opened) {
          setMailNotice("Desktop app couldn't launch a mail client — use Copy Email instead.");
        }
      } catch {
        setMailNotice("Desktop app couldn't launch a mail client — use Copy Email instead.");
      }
    } else {
      setMailNotice("Mail app launch isn't supported in this desktop build — use Copy Email instead.");
    }
  }

  return (
    <main className="mx-auto min-h-screen max-w-3xl px-4 pb-28 pt-6 sm:px-6">
      <header className="mb-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <Link
            href="/"
            className="btn-press inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-3 font-mono text-[11px] font-medium text-white/70 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
            </svg>
            Back to Tracker
          </Link>

          <button
            type="button"
            onClick={() => {
              toggleSound();
            }}
            aria-pressed={soundEnabled}
            className="btn-press inline-flex h-8 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.05] px-3 font-mono text-[11px] text-white/65 transition-colors hover:border-white/25 hover:bg-white/10 hover:text-white"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${soundEnabled ? "bg-emerald-400" : "bg-white/30"}`}
            />
            Sound {soundEnabled ? "On" : "Off"}
          </button>
        </div>

        <p className="mb-1.5 font-mono text-xs uppercase tracking-widest text-white/40">
          MBA · Help &amp; Queries
        </p>
        <h1 className="font-serif text-[26px] font-bold leading-none text-white sm:text-3xl">
          Support
        </h1>
        <p className="mt-2.5 text-sm text-white/55">
          Need help with sync codes, account recovery, grading split-ups, or spotted a bug? Send a ticket directly to the admin inbox.
        </p>
      </header>

      <div className="ledger-rule mb-6" />

      {isOffline && (
        <div
          role="status"
          className="mb-5 rounded-2xl border border-amber-400/25 bg-amber-500/[0.08] px-4 py-3 text-xs text-amber-100"
        >
          <p className="font-medium">Offline — internet required to submit tickets</p>
          <p className="mt-0.5 text-[11px] text-white/60">
            Reconnect to send via the support form, or reach out using the direct contact card below.
          </p>
        </div>
      )}

      {/* Main Support Query Form inside BorderGlow */}
      <BorderGlow
        borderRadius={22}
        backgroundColor="rgba(24, 24, 27, 0.85)"
        colors={["#C81E32", "#991B1B", "#E03E52"]}
        glowColor="353 74 45"
        glowIntensity={0.65}
        glowRadius={32}
        className="mb-6"
      >
        <form onSubmit={handleSubmit} noValidate className="p-5 sm:p-7">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-serif text-lg font-bold text-white">Send a Support Query</h2>
              <p className="text-xs text-white/50">
                Include your email so we can follow up directly.
              </p>
            </div>
            <div className="inline-flex max-w-full items-center gap-2 rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-1.5">
              <StatusMark
                status={submitStatus}
                strike={false}
                size={16}
                color="rgba(255,255,255,0.6)"
                doneColor="#4ADE80"
                errorColor="#F87171"
                className="shrink-0"
              />
              <span
                className={`font-mono text-[11px] break-words ${
                  submitStatus === "failed" && submitError ? "text-rose-200" : "text-white/75"
                }`}
              >
                {statusText}
              </span>
            </div>
          </div>

          {submittedTicket && (
            <div
              role="status"
              className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-4 py-3.5"
            >
              <div className="flex items-start gap-3">
                <StatusMark status="done" strike={false} size={20} doneColor="#4ADE80" className="mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-emerald-200">
                    Support request received!
                  </p>
                  <p className="mt-0.5 text-xs text-white/70">
                    Ticket Reference:{" "}
                    <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 font-mono font-bold text-emerald-200">
                      #{submittedTicket.id.slice(0, 8)}
                    </span>
                    {submittedTicket.emailSent
                      ? " — email alert sent to admin."
                      : " — saved in admin support inbox."}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSubmittedTicket(null);
                  setSubmitStatus("pending");
                }}
                className="btn-press rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 font-mono text-[11px] text-white/80 hover:bg-white/10"
              >
                New Query
              </button>
            </div>
          )}

          {/* Category RubberSegment */}
          <div className="mb-6">
            <span className="mb-3 block font-mono text-[11px] uppercase tracking-widest text-white/45">
              Category
            </span>
            <div className="max-w-full overflow-x-auto pb-1">
              <RubberSegment
                items={CATEGORY_ITEMS}
                value={category}
                onChange={(val) => {
                  setCategory(val as SupportCategory);
                  playTick();
                }}
                trackColor="#1E1E22"
                thumbColor="#C81E32"
                textColor="#ffffff"
                activeTextColor="#ffffff"
                size="md"
                radius={999}
                inset={4}
                equalSlots
                stretch={100}
                squash={3}
                speed={1}
                glide={75}
                draggable
                disabled={false}
                className="border border-white/10"
                aria-label="Support query category"
              />
            </div>

            {category === "sync_recovery" && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#C81E32]/35 bg-[#C81E32]/12 px-3.5 py-2.5">
                <p className="text-xs text-white">
                  Have your Registration No. + Recovery PIN or Backup Recovery Key?
                </p>
                <Link
                  href="/recover?force=true"
                  className="btn-press inline-flex h-8 shrink-0 items-center justify-center rounded-lg border border-[#C81E32]/50 bg-[#C81E32] px-3 font-mono text-[11px] font-semibold text-white transition-colors hover:bg-[#B91C1C]"
                >
                  Restore existing account (PIN / Recovery Key) →
                </Link>
              </div>
            )}
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-widest text-white/45">
                Your Name <span className="text-white/30">(optional)</span>
              </span>
              <input
                type="text"
                maxLength={100}
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
                placeholder="e.g. Ananya Sharma"
                className="glass-input px-3.5 text-left font-sans text-sm"
                style={{ textAlign: "left" }}
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-widest text-white/45">
                Registration No <span className="text-white/30">(optional)</span>
              </span>
              <input
                type="text"
                maxLength={40}
                value={regNo}
                onChange={(e) => setRegNo(e.target.value)}
                placeholder="e.g. 2410506"
                className="glass-input px-3.5 text-left font-mono text-sm uppercase"
                style={{ textAlign: "left" }}
              />
            </label>
          </div>

          <div className="mt-4">
            <label className="block">
              <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-widest text-white/45">
                Email Address <span className="text-rose-300">*</span>
              </span>
              <input
                type="email"
                required
                maxLength={160}
                value={senderEmail}
                aria-invalid={Boolean(visibleErrors.senderEmail)}
                aria-describedby={visibleErrors.senderEmail ? "support-email-error" : undefined}
                onChange={(e) => {
                  setSenderEmail(e.target.value);
                  if (submitStatus === "failed") setSubmitStatus("pending");
                  setSubmitError(null);
                }}
                onBlur={() => setTouched((prev) => ({ ...prev, senderEmail: true }))}
                placeholder="you@example.com"
                className={`glass-input px-3.5 text-left font-sans text-sm ${
                  visibleErrors.senderEmail ? "border-rose-400/60" : ""
                }`}
                style={{ textAlign: "left" }}
              />
            </label>
            {visibleErrors.senderEmail && (
              <p id="support-email-error" className="mt-1.5 font-mono text-[11px] text-rose-300">
                {visibleErrors.senderEmail}
              </p>
            )}
          </div>

          <div className="mt-4">
            <label className="block">
              <span className="mb-1.5 block font-mono text-[11px] uppercase tracking-widest text-white/45">
                Subject <span className="text-rose-300">*</span>
              </span>
              <input
                type="text"
                required
                maxLength={160}
                value={subject}
                aria-invalid={Boolean(visibleErrors.subject)}
                aria-describedby={visibleErrors.subject ? "support-subject-error" : undefined}
                onChange={(e) => {
                  setSubject(e.target.value);
                  if (submitStatus === "failed") setSubmitStatus("pending");
                  setSubmitError(null);
                }}
                onBlur={() => setTouched((prev) => ({ ...prev, subject: true }))}
                placeholder="Brief summary of your question or issue"
                className={`glass-input px-3.5 text-left font-sans text-sm ${
                  visibleErrors.subject ? "border-rose-400/60" : ""
                }`}
                style={{ textAlign: "left" }}
              />
            </label>
            {visibleErrors.subject && (
              <p id="support-subject-error" className="mt-1.5 font-mono text-[11px] text-rose-300">
                {visibleErrors.subject}
              </p>
            )}
          </div>

          <div className="mt-4">
            <label className="block">
              <span className="mb-1.5 flex items-center justify-between font-mono text-[11px] uppercase tracking-widest text-white/45">
                <span>
                  Message <span className="text-rose-300">*</span>
                </span>
                <span className="text-[10px] text-white/35">{message.length}/4000</span>
              </span>
              <textarea
                required
                rows={5}
                maxLength={4000}
                value={message}
                aria-invalid={Boolean(visibleErrors.message)}
                aria-describedby={visibleErrors.message ? "support-message-error" : undefined}
                onChange={(e) => {
                  setMessage(e.target.value);
                  if (submitStatus === "failed") setSubmitStatus("pending");
                  setSubmitError(null);
                }}
                onBlur={() => setTouched((prev) => ({ ...prev, message: true }))}
                placeholder="Describe what happened, steps to reproduce, or what help you need…"
                className={`glass-input min-h-[128px] resize-y px-3.5 py-2.5 text-left font-sans text-sm leading-relaxed ${
                  visibleErrors.message ? "border-rose-400/60" : ""
                }`}
                style={{ textAlign: "left" }}
              />
            </label>
            {visibleErrors.message && (
              <p id="support-message-error" className="mt-1.5 font-mono text-[11px] text-rose-300">
                {visibleErrors.message}
              </p>
            )}
          </div>

          {submitError && (
            <div
              role="alert"
              className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
            >
              {submitError}
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
            <p className="text-[11px] text-white/45">
              Device/profile link is attached automatically if available to speed up recovery checks.
            </p>
            <StarBorder
              type="submit"
              disabled={submitStatus === "running"}
              color="#C81E32"
              trailColor="#E03E52"
              backgroundColor="#161618"
              borderColor="rgba(200, 30, 50, 0.45)"
              textColor="#FFFFFF"
              radius={12}
              thickness={1.5}
              className="btn-press w-full px-6 py-3 text-sm font-semibold sm:w-auto"
            >
              <StatusMark
                status={submitStatus}
                strike={false}
                size={16}
                color="#E03E52"
                doneColor="#4ADE80"
                errorColor="#F87171"
              />
              <span>{submitStatus === "running" ? "Sending Query…" : "Submit Support Query"}</span>
            </StarBorder>
          </div>
        </form>
      </BorderGlow>

      {/* Direct Email Fallback Card inside SpotlightCard */}
      <SpotlightCard
        spotlightColor="#C81E32"
        intensity={0.22}
        className="glass-card p-5 sm:p-6"
        style={{ ["--accent" as string]: "#C81E32", ["--glow" as string]: "rgba(200,30,50,0.35)" } as CSSProperties}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-widest text-[#FCA5A5]">
              Direct Contact Fallback
            </p>
            <h2 className="mt-1 font-serif text-base font-bold text-white">
              Prefer Email Directly?
            </h2>
            {!configLoaded ? (
              <div className="mt-2 space-y-2">
                <div className="skeleton h-3.5 w-60 rounded" />
                <div className="skeleton h-8 w-52 rounded-xl" />
              </div>
            ) : contactEmail ? (
              <>
                <p className="mt-1 text-xs text-white/55">
                  Copy the address below or open your default mail app. If your system blocks{" "}
                  <code className="font-mono text-white/75">mailto:</code> links, use Copy Email.
                </p>
                <div className="mt-2.5 inline-flex max-w-full items-center gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5">
                  <span className="select-all truncate font-mono text-xs text-white">
                    {contactEmail}
                  </span>
                </div>
                {mailNotice && (
                  <p role="status" className="mt-2 text-[11px] text-amber-200">
                    {mailNotice}
                  </p>
                )}
              </>
            ) : configError ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                <p className="text-xs text-amber-200/90">{configError}</p>
                <button
                  type="button"
                  onClick={() => void loadConfig()}
                  className="btn-press inline-flex h-7 items-center rounded-lg border border-amber-300/30 bg-amber-500/15 px-2.5 font-mono text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
                >
                  Retry
                </button>
              </div>
            ) : (
              <p className="mt-1 text-xs text-white/55">
                Direct email address isn&apos;t configured on this deployment — use the ticket form above and we&apos;ll reply to your entered email.
              </p>
            )}
          </div>

          {contactEmail && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyEmail}
                className="btn-press inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-[#C81E32]/50 bg-[#C81E32] px-3.5 font-mono text-xs font-semibold text-white transition-colors hover:bg-[#B91C1C]"
              >
                {copiedEmail === "copied"
                  ? "Copied!"
                  : copiedEmail === "failed"
                  ? "Select & Copy"
                  : "Copy Email"}
              </button>
              {mailtoHref && (
                <a
                  href={mailtoHref}
                  onClick={(e) => void handleOpenMail(e)}
                  className="btn-press inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.05] px-3.5 font-mono text-xs font-medium text-white/85 transition-colors hover:bg-white/10"
                >
                  Open Mail App ↗
                </a>
              )}
            </div>
          )}
        </div>

        <div className="mt-4 border-t border-white/[0.08] pt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-white/45">
            Lost access to your browser session?
          </span>
          <Link
            href="/recover?force=true"
            className="font-mono text-[11px] font-medium text-white underline decoration-[#C81E32] underline-offset-4 transition-colors hover:text-[#FCA5A5]"
          >
            Restore existing account (PIN / Recovery Key) →
          </Link>
        </div>
      </SpotlightCard>
    </main>
  );
}
