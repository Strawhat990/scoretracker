"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useUiSound } from "@/lib/sounds/useUiSound";

export interface TrimesterSelectAction {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
}

export interface TrimesterSelectProps {
  trimesters: number[];
  value: number;
  onChange: (trimester: number) => void;
  ariaLabel?: string;
  size?: "sm" | "md";
  align?: "left" | "right";
  compact?: boolean;
  disabled?: boolean;
  action?: TrimesterSelectAction;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}

const SIZE_CONFIG = {
  md: {
    heightClass: "h-9",
    closedWidth: 164,
    closedCompactWidth: 112,
    openWidth: 208,
    triggerText: "text-[11px]",
    optionText: "text-[12px]",
    badgeSize: "h-5 w-5 text-[9px]",
    optionPad: "px-2.5 py-2",
  },
  sm: {
    heightClass: "h-8",
    closedWidth: 122,
    closedCompactWidth: 100,
    openWidth: 196,
    triggerText: "text-[11px]",
    optionText: "text-[11.5px]",
    badgeSize: "h-[18px] w-[18px] text-[9px]",
    optionPad: "px-2 py-1.5",
  },
} as const;

export default function TrimesterSelect({
  trimesters,
  value,
  onChange,
  ariaLabel = "Select Trimester",
  size = "md",
  align = "right",
  compact = false,
  disabled = false,
  action,
  onOpenChange,
  className = "",
}: TrimesterSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const actionRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocusRef = useRef<"selected" | "first" | "last" | null>(null);
  const listboxId = useId();
  const { playTap, playTick } = useUiSound();

  const sortedTrimesters = useMemo(() => {
    const unique = [...new Set(trimesters)].sort((a, b) => a - b);
    return unique.length > 0 ? unique : [value];
  }, [trimesters, value]);

  const setOpenState = useCallback(
    (next: boolean, restoreFocus = false) => {
      setOpen(next);
      onOpenChange?.(next);
      if (!next && restoreFocus) {
        triggerRef.current?.focus();
      }
    },
    [onOpenChange]
  );

  // Close when disabled switches on
  useEffect(() => {
    if (disabled && open) {
      setOpenState(false);
    }
  }, [disabled, open, setOpenState]);

  // Outside click / pointerdown close (safe inside transformed/scrolled drawers)
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (rootRef.current && target && !rootRef.current.contains(target)) {
        setOpenState(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpenState(false, true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, setOpenState]);

  // Move focus to selected / first / last option when opened via keyboard
  useEffect(() => {
    if (!open || !pendingFocusRef.current) return;
    const mode = pendingFocusRef.current;
    pendingFocusRef.current = null;
    const raf = requestAnimationFrame(() => {
      const targetIdx =
        mode === "first"
          ? 0
          : mode === "last"
            ? sortedTrimesters.length - 1
            : Math.max(0, sortedTrimesters.indexOf(value));
      itemRefs.current[targetIdx]?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, sortedTrimesters, value]);

  // Ensure selected item scrolls into view when opening long lists
  useEffect(() => {
    if (!open) return;
    const idx = sortedTrimesters.indexOf(value);
    if (idx < 0) return;
    const el = itemRefs.current[idx];
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [open, sortedTrimesters, value]);

  const getFocusableMenuItems = (): HTMLButtonElement[] => {
    const items = itemRefs.current.slice(0, sortedTrimesters.length).filter((el): el is HTMLButtonElement => el !== null);
    if (action && !action.disabled && actionRef.current) {
      items.push(actionRef.current);
    }
    return items;
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        playTap();
        pendingFocusRef.current = "selected";
        setOpenState(true);
      } else {
        getFocusableMenuItems()[0]?.focus();
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        playTap();
        pendingFocusRef.current = "last";
        setOpenState(true);
      } else {
        const items = getFocusableMenuItems();
        items[items.length - 1]?.focus();
      }
    }
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = getFocusableMenuItems();
    if (items.length === 0) return;
    const activeEl = document.activeElement as HTMLButtonElement | null;
    const currentIdx = activeEl ? items.indexOf(activeEl) : -1;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
      items[nextIdx]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const nextIdx = currentIdx <= 0 ? items.length - 1 : currentIdx - 1;
      items[nextIdx]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      setOpenState(false);
    }
  };

  const handleSelectTrimester = (t: number) => {
    if (t !== value) {
      playTick();
      onChange(t);
    }
    setOpenState(false, true);
  };

  const handleActionClick = () => {
    if (!action || action.disabled) return;
    playTick();
    setOpenState(false, true);
    action.onSelect();
  };

  const cfg = SIZE_CONFIG[size];
  const closedW = compact ? cfg.closedCompactWidth : cfg.closedWidth;
  const openW = Math.max(cfg.openWidth, closedW);
  const triggerLabel = compact ? `Trim ${value}` : `Trimester ${value}`;

  return (
    <div
      ref={rootRef}
      className={`relative shrink-0 ${cfg.heightClass} ${open ? "z-50" : "z-20"} ${className}`}
      style={{ width: closedW }}
    >
      <div
        className={`cm-shell absolute top-0 border bg-[#2C2B30] ${
          align === "right" ? "right-0" : "left-0"
        }`}
        style={{
          width: open ? openW : closedW,
          borderRadius: open ? 14 : 10,
          borderColor: open ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.12)",
          boxShadow: open
            ? "0 18px 40px -10px rgba(0,0,0,0.58), inset 0 1px 0 rgba(255,255,255,0.06)"
            : "inset 0 1px 0 rgba(255,255,255,0.05)",
        }}
      >
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-label={`${ariaLabel}: ${triggerLabel}`}
          onClick={() => {
            if (disabled) return;
            playTap();
            setOpenState(!open);
          }}
          onKeyDown={handleTriggerKeyDown}
          className={`flex ${cfg.heightClass} w-full items-center justify-between gap-2 px-3 font-mono ${cfg.triggerText} font-semibold uppercase tracking-wide text-white/85 transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-50`}
        >
          <span className="truncate">{triggerLabel}</span>
          <svg
            aria-hidden="true"
            data-open={open}
            className="cm-chevron h-3 w-3 shrink-0 text-white/60"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        <div
          className="cm-rows"
          data-open={open}
          aria-hidden={!open}
          onKeyDown={handleMenuKeyDown}
        >
          <div>
            <div
              className="border-t border-white/[0.07]"
              style={{ width: openW - 2 }}
            >
              <div
                id={listboxId}
                role="listbox"
                aria-label={ariaLabel}
                className="max-h-72 overflow-y-auto overscroll-contain p-1.5 space-y-0.5"
              >
                {sortedTrimesters.map((t, idx) => {
                  const selected = t === value;
                  return (
                    <button
                      key={t}
                      ref={(el) => {
                        itemRefs.current[idx] = el;
                      }}
                      type="button"
                      role="option"
                      tabIndex={open ? 0 : -1}
                      aria-selected={selected}
                      onClick={() => handleSelectTrimester(t)}
                      className={`flex w-full items-center gap-2 rounded-[9px] ${cfg.optionPad} text-left font-mono ${cfg.optionText} transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#00C8FF] ${
                        selected
                          ? "bg-[#3B48F6]/22 font-bold text-white"
                          : "text-white/70 hover:bg-white/[0.07] hover:text-white"
                      }`}
                    >
                      <span
                        className={`flex ${cfg.badgeSize} shrink-0 items-center justify-center rounded-full border font-bold transition-colors ${
                          selected
                            ? "border-[#3B48F6] bg-[#3B48F6] text-white"
                            : "border-white/20 text-white/65"
                        }`}
                      >
                        {t}
                      </span>
                      <span className="truncate">Trimester {t}</span>
                      {selected && (
                        <span className="ml-auto shrink-0 text-[9px] font-semibold uppercase tracking-wider text-white/45">
                          active
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {action && (
                <div className="border-t border-white/[0.07] p-1.5">
                  <button
                    ref={actionRef}
                    type="button"
                    tabIndex={open && !action.disabled ? 0 : -1}
                    disabled={action.disabled}
                    onClick={handleActionClick}
                    className={`flex w-full items-center gap-2 rounded-[9px] ${cfg.optionPad} text-left font-mono ${cfg.optionText} font-semibold text-[#B794FF] transition-colors hover:bg-[#9B6BFF]/14 hover:text-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#00C8FF] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-[#B794FF]`}
                  >
                    <span
                      aria-hidden="true"
                      className={`flex ${cfg.badgeSize} shrink-0 items-center justify-center rounded-full border border-[#9B6BFF]/45 bg-[#9B6BFF]/15 text-[#B794FF]`}
                    >
                      <svg className="h-2.5 w-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 5v14M5 12h14" />
                      </svg>
                    </span>
                    <span className="truncate">{action.label}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
