"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const CLOSE_UNMOUNT_MS = 360;
const VIEWPORT_PAD_PX = 16;

export interface ExpandShellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  align?: "left" | "right";
  openWidth: number;
  closedRadius?: number;
  openRadius?: number;
  closedBg?: string;
  closedBorderColor?: string;
  openBg?: string;
  openBorderColor?: string;
  triggerClassName?: string;
  triggerTitle?: string;
  triggerAriaLabel?: string;
  triggerContent: ReactNode;
  triggerKey?: string;
  openTitle: string;
  openSubtitle?: string;
  openTitleId?: string;
  bodyClassName?: string;
  canClose?: () => boolean;
  onMouseEnterTrigger?: () => void;
  onFocusTrigger?: () => void;
  className?: string;
  fullWidthOnMobile?: boolean;
  children: (requestClose: () => void) => ReactNode;
}

export default function ExpandShell({
  open,
  onOpenChange,
  align = "left",
  openWidth,
  closedRadius = 10,
  openRadius = 18,
  closedBg = "#2C2B30",
  closedBorderColor = "rgba(255,255,255,0.1)",
  openBg = "#2C2B30",
  openBorderColor = "rgba(255,255,255,0.14)",
  triggerClassName = "",
  triggerTitle,
  triggerAriaLabel,
  triggerContent,
  triggerKey,
  openTitle,
  openSubtitle,
  openTitleId,
  bodyClassName = "max-h-[min(78dvh,640px)] overflow-y-auto overflow-x-hidden overscroll-contain p-4 sm:p-5",
  canClose,
  onMouseEnterTrigger,
  onFocusTrigger,
  className = "",
  fullWidthOnMobile = false,
  children,
}: ExpandShellProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const triggerBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const unmountTimerRef = useRef<number | null>(null);
  const canCloseRef = useRef(canClose);
  canCloseRef.current = canClose;
  const openRef = useRef(open);
  openRef.current = open;

  const [closedWidth, setClosedWidth] = useState<number | null>(null);
  const [anchorWidth, setAnchorWidth] = useState<number | null>(null);
  const [isMobile, setIsMobile] = useState(false);
  const [contentMounted, setContentMounted] = useState(open);
  const [panelGeometry, setPanelGeometry] = useState<{
    width: number;
    offsetX: number;
  }>({ width: openWidth, offsetX: 0 });

  // Track mobile breakpoint (<640px) only when fullWidthOnMobile is enabled
  useIsomorphicLayoutEffect(() => {
    if (!fullWidthOnMobile || typeof window === "undefined" || !window.matchMedia) {
      setIsMobile(false);
      return;
    }
    const mq = window.matchMedia("(max-width: 639px)");
    const sync = () => setIsMobile(mq.matches);
    sync();
    if (mq.addEventListener) {
      mq.addEventListener("change", sync);
      return () => mq.removeEventListener("change", sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, [fullWidthOnMobile]);

  // Measure actual grid-cell anchor width on mobile for smooth pixel-to-pixel expand/shrink
  useIsomorphicLayoutEffect(() => {
    if (!fullWidthOnMobile || !isMobile) {
      setAnchorWidth(null);
      return;
    }
    const el = anchorRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.ceil(el.getBoundingClientRect().width);
      if (w > 0) setAnchorWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fullWidthOnMobile, isMobile]);

  // Measure natural trigger width whenever label changes so surrounding buttons never jump
  useIsomorphicLayoutEffect(() => {
    const el = measureRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.ceil(el.getBoundingClientRect().width);
      if (w > 0) setClosedWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [triggerKey]);

  // Compute clamped panel width + horizontal shift so panel stays inside viewport on narrow phones
  const updateGeometry = useCallback(() => {
    if (typeof window === "undefined") return;
    const vw = window.innerWidth;
    const maxW = Math.max(240, vw - VIEWPORT_PAD_PX * 2);
    const width = Math.min(openWidth, maxW);
    const anchor = anchorRef.current;
    if (!anchor) {
      setPanelGeometry({ width, offsetX: 0 });
      return;
    }
    const r = anchor.getBoundingClientRect();
    let offsetX = 0;
    if (align === "left") {
      const desiredLeft = r.left;
      const desiredRight = desiredLeft + width;
      if (desiredRight > vw - VIEWPORT_PAD_PX) {
        offsetX = vw - VIEWPORT_PAD_PX - desiredRight;
      }
      if (desiredLeft + offsetX < VIEWPORT_PAD_PX) {
        offsetX = VIEWPORT_PAD_PX - desiredLeft;
      }
    } else {
      const desiredRight = r.right;
      const desiredLeft = desiredRight - width;
      if (desiredLeft < VIEWPORT_PAD_PX) {
        offsetX = VIEWPORT_PAD_PX - desiredLeft;
      }
      if (desiredRight + offsetX > vw - VIEWPORT_PAD_PX) {
        offsetX = vw - VIEWPORT_PAD_PX - desiredRight;
      }
    }
    setPanelGeometry({ width: Math.round(width), offsetX: Math.round(offsetX) });
  }, [align, openWidth]);

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    if (unmountTimerRef.current != null) {
      window.clearTimeout(unmountTimerRef.current);
      unmountTimerRef.current = null;
    }
    setContentMounted(true);
    updateGeometry();
    const onResize = () => updateGeometry();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open, updateGeometry]);

  // Delay unmount until the 340ms collapse animation completes so the panel folds back cleanly
  useEffect(() => {
    if (open) return;
    if (!contentMounted) return;
    unmountTimerRef.current = window.setTimeout(() => {
      if (!openRef.current) {
        setContentMounted(false);
      }
      unmountTimerRef.current = null;
    }, CLOSE_UNMOUNT_MS);
    return () => {
      if (unmountTimerRef.current != null) {
        window.clearTimeout(unmountTimerRef.current);
        unmountTimerRef.current = null;
      }
    };
  }, [open, contentMounted]);

  const requestClose = useCallback(() => {
    if (canCloseRef.current && !canCloseRef.current()) return;
    onOpenChange(false);
    requestAnimationFrame(() => {
      triggerBtnRef.current?.focus({ preventScroll: true });
    });
  }, [onOpenChange]);

  // Escape & outside pointerdown dismissal
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (shellRef.current && target && !shellRef.current.contains(target)) {
        requestClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        requestClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, requestClose]);

  const useMobileFullWidth = fullWidthOnMobile && isMobile;

  const shellStyle: CSSProperties = {
    width: open
      ? `${panelGeometry.width}px`
      : useMobileFullWidth
        ? anchorWidth
          ? `${anchorWidth}px`
          : "100%"
        : closedWidth
          ? `${closedWidth}px`
          : "auto",
    borderRadius: open ? `${openRadius}px` : `${closedRadius}px`,
    backgroundColor: open ? openBg : closedBg,
    borderColor: open ? openBorderColor : closedBorderColor,
    boxShadow: open
      ? "0 22px 54px -12px rgba(0,0,0,0.68), inset 0 1px 0 rgba(255,255,255,0.06)"
      : "inset 0 1px 0 rgba(255,255,255,0.04)",
    ...(align === "left"
      ? { left: open ? `${panelGeometry.offsetX}px` : "0px" }
      : { right: open ? `${-panelGeometry.offsetX}px` : "0px" }),
  };

  return (
    <>
      <div
        className="cm-backdrop fixed inset-0 z-40 bg-black/45"
        data-open={open ? "true" : "false"}
        aria-hidden="true"
        onClick={requestClose}
      />

      <div
        ref={anchorRef}
        className={`relative h-9 shrink-0 ${useMobileFullWidth ? "w-full sm:w-auto" : ""} ${open ? "z-50" : "z-10"} ${className}`}
        style={!useMobileFullWidth && closedWidth ? { width: `${closedWidth}px` } : undefined}
      >
        {/* Invisible natural-width sizer so changing labels (e.g. Profile name) keep exact anchor width */}
        <span
          ref={measureRef}
          aria-hidden="true"
          className={`pointer-events-none invisible inline-flex h-9 items-center ${triggerClassName}`}
          style={{ borderColor: "transparent", backgroundColor: "transparent" }}
        >
          {triggerContent}
        </span>

        <div
          ref={shellRef}
          className="cm-shell absolute top-0 border"
          style={shellStyle}
          role={open ? "dialog" : undefined}
          aria-modal={open ? "true" : undefined}
          aria-labelledby={open && openTitleId ? openTitleId : undefined}
        >
          {open ? (
            <div className="flex h-11 w-full items-center justify-between gap-2 border-b border-white/[0.07] px-4">
              <div className="min-w-0">
                <h2
                  id={openTitleId}
                  className="truncate font-serif text-[15px] font-semibold leading-tight text-white"
                >
                  {openTitle}
                </h2>
                {openSubtitle && (
                  <p className="truncate font-mono text-[10px] leading-tight text-white/45">
                    {openSubtitle}
                  </p>
                )}
              </div>
              <button
                ref={closeBtnRef}
                type="button"
                aria-label="Close"
                onClick={requestClose}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white/60 transition-colors hover:bg-white/10 hover:text-white"
              >
                <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          ) : (
            <button
              ref={triggerBtnRef}
              type="button"
              title={triggerTitle}
              aria-label={triggerAriaLabel}
              aria-expanded={open}
              onMouseEnter={onMouseEnterTrigger}
              onFocus={onFocusTrigger}
              onClick={() => onOpenChange(true)}
              className={`flex h-9 w-full items-center justify-center whitespace-nowrap transition-colors ${triggerClassName}`}
            >
              {triggerContent}
            </button>
          )}

          <div
            className="cm-rows"
            data-open={open ? "true" : "false"}
            aria-hidden={!open}
          >
            <div>
              {contentMounted && (
                <div
                  className={bodyClassName}
                  style={{ width: `${panelGeometry.width - 2}px` }}
                >
                  {children(requestClose)}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
