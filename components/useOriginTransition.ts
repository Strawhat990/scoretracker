"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

export interface OriginRect {
  x: number;
  y: number;
  width: number;
  height: number;
  borderRadius: string;
  backgroundColor: string;
  borderColor: string;
  borderWidth: string;
  color: string;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  letterSpacing: string;
  textTransform: string;
  label: string;
  el?: HTMLElement | null;
}

function parseRgbaAlpha(color: string): number {
  const m = color.match(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?\)/i);
  if (!m) return 1;
  return m[1] === undefined ? 1 : parseFloat(m[1]);
}

function readOriginMetrics(el: HTMLElement): OriginRect | null {
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  const cs = window.getComputedStyle(el);
  const rawBg = cs.backgroundColor;
  const alpha = parseRgbaAlpha(rawBg);
  const backgroundColor = alpha < 0.35 ? "#2C2B30" : rawBg;
  const rawBorder = cs.borderTopColor || "rgba(255,255,255,0.1)";
  const borderWidth = parseFloat(cs.borderTopWidth || "0") > 0 ? cs.borderTopWidth : "1px";
  return {
    x: r.left,
    y: r.top,
    width: r.width,
    height: r.height,
    borderRadius: cs.borderRadius || "10px",
    backgroundColor,
    borderColor: parseRgbaAlpha(rawBorder) < 0.05 ? "rgba(255,255,255,0.1)" : rawBorder,
    borderWidth,
    color: cs.color || "#F4F4F6",
    fontFamily: cs.fontFamily,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    letterSpacing: cs.letterSpacing,
    textTransform: cs.textTransform,
    label: (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 48),
    el,
  };
}

export function captureOriginRect(target: EventTarget | null): OriginRect | null {
  if (typeof window === "undefined" || !(target instanceof HTMLElement)) return null;
  return readOriginMetrics(target);
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isMobileViewport(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(max-width: 639px)").matches;
}

function getLiveOriginRect(origin?: OriginRect | null): OriginRect | null {
  if (!origin) return null;
  if (origin.el && origin.el.isConnected) {
    const live = readOriginMetrics(origin.el);
    if (live) return live;
  }
  return origin;
}

function computeClipMorphFrame(
  targetRect: DOMRect,
  origin: OriginRect
): { transform: string; clipPath: string } {
  const dx = origin.x + origin.width / 2 - (targetRect.left + targetRect.width / 2);
  const dy = origin.y + origin.height / 2 - (targetRect.top + targetRect.height / 2);
  const cropX = Math.max(0, (targetRect.width - origin.width) / 2);
  const cropY = Math.max(0, (targetRect.height - origin.height) / 2);
  return {
    transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`,
    clipPath: `inset(${cropY.toFixed(1)}px ${cropX.toFixed(1)}px ${cropY.toFixed(1)}px ${cropX.toFixed(1)}px round ${origin.borderRadius})`,
  };
}

function cancelAll(anims: Array<Animation | null>) {
  for (const a of anims) {
    if (a) {
      try {
        a.cancel();
      } catch {
        /* ignore finished/canceled animations */
      }
    }
  }
}

// React Bits SourceStack exact timing (duration=340ms, bounce=0 critically damped)
const T = 340;
const LABEL_OUT_MS = Math.round(T * 0.28);     // 95ms (x: 0 -> 10px, opacity: 1 -> 0)
const LABEL_IN_DELAY = Math.round(T * 0.32);   // 109ms
const CONTENT_IN_DELAY = Math.round(T * 0.26); // 88ms
const CONTENT_IN_MS = Math.round(T * 0.32);    // 109ms (x: 10px -> 0, opacity: 0 -> 1)
const CONTENT_OUT_MS = Math.round(T * 0.24);   // 82ms
const PANEL_FADE_MS = Math.round(T * 0.55);    // 187ms
const REDUCED_MS = 120;
const SPRING_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

export interface UseOriginTransitionOptions {
  originRect?: OriginRect | null;
  onClose: () => void;
  /** Use bottom-sheet slide on viewports < 640px (ProfileModal / SyncModal). */
  sheetOnMobile?: boolean;
  /** Slide smoothly from the right edge (AdminProfileDrawer). */
  slideFromRight?: boolean;
  /** Return false to intercept dismissal (e.g., dirty guard or saving state). */
  canClose?: () => boolean;
  /** Disable built-in body overflow lock if parent manages it. */
  lockBodyScroll?: boolean;
  /** Disable built-in Escape listener if parent manages it. */
  handleEscape?: boolean;
}

/**
 * 60/120fps GPU-compositor expand/shrink transition driven by Web Animations API:
 * - Zero left/top/width/height/padding layout animations (pure transform + clip-path + opacity)
 * - SourceStack critically-damped timing (340ms, bounce=0) + 10px directional header micro-slide
 * - Seamless mid-flight reversal via Animation.reverse()
 * - Automatic will-change cleanup on settle to keep GPU memory lean
 */
export function useOriginTransition({
  originRect = null,
  onClose,
  sheetOnMobile = false,
  slideFromRight = false,
  canClose,
  lockBodyScroll = true,
  handleEscape = true,
}: UseOriginTransitionOptions) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const ghostLabelRef = useRef<HTMLDivElement | null>(null);
  const closingRef = useRef(false);
  const closeDoneRef = useRef(false);
  const modeRef = useRef<"morph" | "fallback" | "sheet" | "right" | "reduced">("fallback");
  const openAnimsRef = useRef<Array<Animation | null>>([]);
  const closeAnimsRef = useRef<Array<Animation | null>>([]);
  const closeTimerRef = useRef<number | null>(null);
  const hiddenTriggerRef = useRef<HTMLElement | null>(null);
  const savedTriggerVisRef = useRef<string>("");
  const targetBorderRef = useRef<string>("rgba(255,255,255,0.1)");

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const canCloseRef = useRef(canClose);
  canCloseRef.current = canClose;
  const originRef = useRef<OriginRect | null>(originRect);
  originRef.current = originRect;

  const restoreTrigger = useCallback(() => {
    const el = hiddenTriggerRef.current;
    if (el) {
      el.style.visibility = savedTriggerVisRef.current;
      hiddenTriggerRef.current = null;
    }
  }, []);

  const removeGhostLabel = useCallback(() => {
    if (ghostLabelRef.current) {
      ghostLabelRef.current.remove();
      ghostLabelRef.current = null;
    }
  }, []);

  const clearWillChange = useCallback(() => {
    if (panelRef.current) panelRef.current.style.willChange = "";
    if (contentRef.current) contentRef.current.style.willChange = "";
    if (backdropRef.current) backdropRef.current.style.willChange = "";
  }, []);

  const clearInlineTransitionStyles = useCallback(() => {
    const panel = panelRef.current;
    if (panel) {
      panel.style.transform = "";
      panel.style.clipPath = "";
      panel.style.borderColor = "";
      panel.style.opacity = "";
      panel.style.visibility = "";
    }
    const content = contentRef.current;
    if (content) {
      content.style.transform = "";
      content.style.opacity = "";
      content.style.pointerEvents = "";
    }
    const backdrop = backdropRef.current;
    if (backdrop) {
      backdrop.style.opacity = "";
      backdrop.style.visibility = "";
    }
  }, []);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef.current;
    const content = contentRef.current;
    if (!panel || typeof panel.animate !== "function") return;

    // Reset state so React StrictMode re-mounts measure true resting geometry
    closingRef.current = false;
    closeDoneRef.current = false;
    cancelAll(openAnimsRef.current);
    cancelAll(closeAnimsRef.current);
    openAnimsRef.current = [];
    closeAnimsRef.current = [];
    removeGhostLabel();
    clearInlineTransitionStyles();
    clearWillChange();

    const origin = originRef.current;
    const reduced = prefersReducedMotion();
    modeRef.current = reduced
      ? "reduced"
      : slideFromRight
        ? "right"
        : sheetOnMobile && isMobileViewport()
          ? "sheet"
          : origin
            ? "morph"
            : "fallback";

    const mode = modeRef.current;

    if (mode === "morph" && origin) {
      const targetRect = panel.getBoundingClientRect();
      const targetCs = window.getComputedStyle(panel);
      const targetRadius = targetCs.borderRadius || "16px";
      targetBorderRef.current = targetCs.borderTopColor || "rgba(255,255,255,0.1)";

      const from = computeClipMorphFrame(targetRect, origin);
      const toClip = `inset(0px 0px 0px 0px round ${targetRadius})`;

      if (origin.el && origin.el.isConnected) {
        hiddenTriggerRef.current = origin.el;
        savedTriggerVisRef.current = origin.el.style.visibility;
        origin.el.style.visibility = "hidden";
      }

      if (origin.label) {
        const ghost = document.createElement("div");
        ghost.setAttribute("aria-hidden", "true");
        ghost.textContent = origin.label;
        Object.assign(ghost.style, {
          position: "absolute",
          inset: "0",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: "0 10px",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          pointerEvents: "none",
          color: "#F4F4F6",
          fontFamily: origin.fontFamily,
          fontSize: origin.fontSize,
          fontWeight: origin.fontWeight,
          letterSpacing: origin.letterSpacing,
          textTransform: origin.textTransform,
          zIndex: "5",
          willChange: "transform, opacity",
        });
        panel.appendChild(ghost);
        ghostLabelRef.current = ghost;
      }

      // Lock frame-0 inline styles before WAAPI attaches so heavy mounts never flash un-clipped
      panel.style.transform = from.transform;
      panel.style.clipPath = from.clipPath;
      panel.style.borderColor = "transparent";
      if (content) {
        content.style.opacity = "0";
        content.style.transform = "translate3d(10px, 0, 0)";
      }
      if (backdrop) backdrop.style.opacity = "0";

      panel.style.willChange = "transform, clip-path";
      if (content) content.style.willChange = "transform, opacity";
      if (backdrop) backdrop.style.willChange = "opacity";

      // Border fades in during the final 35% so clip-path never looks cropped/jagged
      const panelAnim = panel.animate(
        [
          {
            transform: from.transform,
            clipPath: from.clipPath,
            borderColor: "transparent",
          },
          {
            offset: 0.65,
            borderColor: "transparent",
          },
          {
            transform: "translate3d(0, 0, 0)",
            clipPath: toClip,
            borderColor: targetBorderRef.current,
          },
        ],
        { duration: T, easing: SPRING_EASE, fill: "both" }
      );

      const contentAnim = content
        ? content.animate(
            [
              { opacity: 0, transform: "translate3d(10px, 0, 0)" },
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
            ],
            {
              duration: CONTENT_IN_MS,
              delay: CONTENT_IN_DELAY,
              easing: SPRING_EASE,
              fill: "both",
            }
          )
        : null;

      const ghostAnim = ghostLabelRef.current
        ? ghostLabelRef.current.animate(
            [
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
              { opacity: 0, transform: "translate3d(10px, 0, 0)" },
            ],
            { duration: LABEL_OUT_MS, easing: SPRING_EASE, fill: "both" }
          )
        : null;

      const backdropAnim = backdrop
        ? backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: PANEL_FADE_MS,
            easing: SPRING_EASE,
            fill: "both",
          })
        : null;

      openAnimsRef.current = [panelAnim, contentAnim, ghostAnim, backdropAnim];

      panelAnim.onfinish = () => {
        if (closingRef.current) return;
        removeGhostLabel();
        clearInlineTransitionStyles();
        clearWillChange();
        // Cancel fill so normal responsive CSS takes over with zero stuck inline state
        cancelAll([panelAnim, contentAnim, ghostAnim, backdropAnim]);
        openAnimsRef.current = [];
      };
    } else {
      const startTransform =
        mode === "right"
          ? "translate3d(100%, 0, 0)"
          : mode === "sheet"
            ? "translate3d(0, 100%, 0)"
            : "translate3d(0, 12px, 0) scale(0.96)";
      const startOpacity = mode === "right" || mode === "sheet" ? "1" : "0";

      // Lock frame-0 inline styles before WAAPI attaches to prevent resting-box flash
      if (mode === "reduced") {
        panel.style.opacity = "0";
      } else {
        panel.style.transform = startTransform;
        panel.style.opacity = startOpacity;
      }
      if (backdrop) backdrop.style.opacity = "0";

      panel.style.willChange = "transform, opacity";
      if (backdrop) backdrop.style.willChange = "opacity";

      const panelAnim =
        mode === "reduced"
          ? panel.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: REDUCED_MS,
              easing: "linear",
              fill: "both",
            })
          : panel.animate(
              [
                {
                  transform: startTransform,
                  opacity: mode === "right" || mode === "sheet" ? 1 : 0,
                },
                {
                  transform: "translate3d(0, 0, 0) scale(1)",
                  opacity: 1,
                },
              ],
              { duration: T, easing: SPRING_EASE, fill: "both" }
            );

      const backdropAnim = backdrop
        ? backdrop.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: mode === "reduced" ? REDUCED_MS : PANEL_FADE_MS,
            easing: SPRING_EASE,
            fill: "both",
          })
        : null;

      openAnimsRef.current = [panelAnim, backdropAnim];

      panelAnim.onfinish = () => {
        if (closingRef.current) return;
        clearInlineTransitionStyles();
        clearWillChange();
        cancelAll([panelAnim, backdropAnim]);
        openAnimsRef.current = [];
      };
    }

    return () => {
      if (closeTimerRef.current != null) {
        window.clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      cancelAll(openAnimsRef.current);
      cancelAll(closeAnimsRef.current);
      openAnimsRef.current = [];
      closeAnimsRef.current = [];
      removeGhostLabel();
      clearInlineTransitionStyles();
      clearWillChange();
      restoreTrigger();
    };
  }, [clearInlineTransitionStyles, clearWillChange, removeGhostLabel, restoreTrigger, sheetOnMobile, slideFromRight]);

  const requestClose = useCallback(
    (options?: { force?: boolean; afterClose?: () => void }) => {
      if (closingRef.current) return;
      if (!options?.force && canCloseRef.current && !canCloseRef.current()) {
        return;
      }

      const panel = panelRef.current;
      const backdrop = backdropRef.current;
      const content = contentRef.current;
      const finish = () => {
        if (closeDoneRef.current) return;
        closeDoneRef.current = true;
        if (closeTimerRef.current != null) {
          window.clearTimeout(closeTimerRef.current);
          closeTimerRef.current = null;
        }
        // Keep WAAPI fill active until unmount cleanup so the resting box never flashes for 1 frame
        if (panel) {
          panel.style.visibility = "hidden";
          panel.style.opacity = "0";
        }
        if (backdrop) {
          backdrop.style.visibility = "hidden";
          backdrop.style.opacity = "0";
        }
        removeGhostLabel();
        restoreTrigger();
        if (options?.afterClose) options.afterClose();
        else onCloseRef.current();
      };

      if (!panel || typeof panel.animate !== "function") {
        finish();
        return;
      }

      closingRef.current = true;

      // Seamless mid-flight interruption: reverse active WAAPI animations right where they are!
      const activeOpen = openAnimsRef.current.filter((a): a is Animation => a !== null);
      const isMidFlight = activeOpen.some((a) => a.playState === "running");
      if (isMidFlight) {
        const panelAnim = openAnimsRef.current[0] ?? activeOpen[0];
        if (content) content.style.pointerEvents = "none";
        activeOpen.forEach((a) => {
          a.onfinish = null;
          a.reverse();
        });
        panelAnim.onfinish = finish;
        closeTimerRef.current = window.setTimeout(finish, T + 40);
        return;
      }

      const mode = prefersReducedMotion() ? "reduced" : modeRef.current;

      if (mode === "morph") {
        const origin = getLiveOriginRect(originRef.current);
        if (!origin) {
          finish();
          return;
        }

        const targetRect = panel.getBoundingClientRect();
        const targetCs = window.getComputedStyle(panel);
        const targetRadius = targetCs.borderRadius || "16px";
        const to = computeClipMorphFrame(targetRect, origin);
        const fromClip = `inset(0px 0px 0px 0px round ${targetRadius})`;

        if (!ghostLabelRef.current && origin.label) {
          const ghost = document.createElement("div");
          ghost.setAttribute("aria-hidden", "true");
          ghost.textContent = origin.label;
          Object.assign(ghost.style, {
            position: "absolute",
            inset: "0",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "0 10px",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            pointerEvents: "none",
            color: "#F4F4F6",
            fontFamily: origin.fontFamily,
            fontSize: origin.fontSize,
            fontWeight: origin.fontWeight,
            letterSpacing: origin.letterSpacing,
            textTransform: origin.textTransform,
            opacity: "0",
            zIndex: "5",
            willChange: "transform, opacity",
          });
          panel.appendChild(ghost);
          ghostLabelRef.current = ghost;
        }

        panel.style.willChange = "transform, clip-path";
        if (content) {
          content.style.willChange = "transform, opacity";
          content.style.pointerEvents = "none";
        }
        if (backdrop) backdrop.style.willChange = "opacity";

        const panelAnim = panel.animate(
          [
            {
              transform: "translate3d(0, 0, 0)",
              clipPath: fromClip,
              borderColor: targetBorderRef.current,
            },
            {
              offset: 0.35,
              borderColor: "transparent",
            },
            {
              transform: to.transform,
              clipPath: to.clipPath,
              borderColor: "transparent",
            },
          ],
          { duration: T, easing: SPRING_EASE, fill: "both" }
        );

        const contentAnim = content
          ? content.animate(
              [
                { opacity: 1, transform: "translate3d(0, 0, 0)" },
                { opacity: 0, transform: "translate3d(6px, 0, 0)" },
              ],
              { duration: CONTENT_OUT_MS, easing: SPRING_EASE, fill: "both" }
            )
          : null;

        const ghostAnim = ghostLabelRef.current
          ? ghostLabelRef.current.animate(
              [
                { opacity: 0, transform: "translate3d(10px, 0, 0)" },
                { opacity: 1, transform: "translate3d(0, 0, 0)" },
              ],
              {
                duration: CONTENT_IN_MS,
                delay: LABEL_IN_DELAY,
                easing: SPRING_EASE,
                fill: "both",
              }
            )
          : null;

        const backdropAnim = backdrop
          ? backdrop.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: PANEL_FADE_MS,
              easing: SPRING_EASE,
              fill: "both",
            })
          : null;

        closeAnimsRef.current = [panelAnim, contentAnim, ghostAnim, backdropAnim];
        panelAnim.onfinish = finish;
        closeTimerRef.current = window.setTimeout(finish, T + 40);
        return;
      }

      panel.style.willChange = "transform, opacity";
      if (backdrop) backdrop.style.willChange = "opacity";

      const closeDuration = mode === "reduced" ? REDUCED_MS : Math.round(T * 0.72);
      const panelAnim =
        mode === "reduced"
          ? panel.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: REDUCED_MS,
              easing: "linear",
              fill: "both",
            })
          : panel.animate(
              [
                { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
                {
                  transform:
                    mode === "right"
                      ? "translate3d(100%, 0, 0)"
                      : mode === "sheet"
                        ? "translate3d(0, 100%, 0)"
                        : "translate3d(0, 12px, 0) scale(0.96)",
                  opacity: mode === "right" || mode === "sheet" ? 1 : 0,
                },
              ],
              { duration: closeDuration, easing: SPRING_EASE, fill: "both" }
            );

      const backdropAnim = backdrop
        ? backdrop.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: mode === "reduced" ? REDUCED_MS : PANEL_FADE_MS,
            easing: SPRING_EASE,
            fill: "both",
          })
        : null;

      closeAnimsRef.current = [panelAnim, backdropAnim];
      panelAnim.onfinish = finish;
      closeTimerRef.current = window.setTimeout(finish, closeDuration + 40);
    },
    [removeGhostLabel, restoreTrigger]
  );

  useEffect(() => {
    if (!lockBodyScroll && !handleEscape) return;
    const prevOverflow = lockBodyScroll ? document.body.style.overflow : "";
    if (lockBodyScroll) {
      document.body.style.overflow = "hidden";
    }
    const onKeyDown = handleEscape
      ? (e: KeyboardEvent) => {
          if (e.key === "Escape") requestClose();
        }
      : null;
    if (onKeyDown) {
      window.addEventListener("keydown", onKeyDown);
    }
    return () => {
      if (lockBodyScroll) {
        document.body.style.overflow = prevOverflow;
      }
      if (onKeyDown) {
        window.removeEventListener("keydown", onKeyDown);
      }
    };
  }, [handleEscape, lockBodyScroll, requestClose]);

  return { panelRef, contentRef, backdropRef, requestClose };
}
