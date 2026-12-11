"use client";

import { useRef } from "react";
import { useReportWebVitals } from "next/web-vitals";

export default function WebVitalsReporter() {
  const sentIdsRef = useRef<Set<string>>(new Set());

  useReportWebVitals((metric) => {
    if (process.env.NODE_ENV !== "production") return;
    if (!metric?.id || sentIdsRef.current.has(metric.id)) return;
    if (typeof window === "undefined") return;

    sentIdsRef.current.add(metric.id);
    const rawPath = window.location.pathname || "/";
    const safePath = /^\/[a-zA-Z0-9/_-]{0,120}$/.test(rawPath) ? rawPath : "/";

    const payload = JSON.stringify({
      name: metric.name,
      value: metric.value,
      rating: metric.rating,
      id: String(metric.id).slice(0, 128),
      path: safePath,
      navigationType:
        typeof metric.navigationType === "string"
          ? metric.navigationType.slice(0, 40)
          : undefined,
    });

    try {
      if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
        const queued = navigator.sendBeacon(
          "/api/vitals",
          new Blob([payload], { type: "application/json" })
        );
        if (queued) return;
      }
      void fetch("/api/vitals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
        credentials: "same-origin",
      }).catch(() => {});
    } catch {
      // Non-fatal telemetry failure
    }
  });

  return null;
}
