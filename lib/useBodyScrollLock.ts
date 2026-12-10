import { useEffect } from "react";

let lockCount = 0;
let savedOverflow = "";
let savedPaddingRight = "";

export function lockBodyScroll(
  win: Pick<Window, "innerWidth"> & Partial<Pick<Window, "getComputedStyle">>,
  doc: Document
): () => void {
  if (lockCount === 0) {
    const body = doc.body;
    const html = doc.documentElement;
    savedOverflow = body.style.overflow;
    savedPaddingRight = body.style.paddingRight;

    const scrollbarWidth = Math.max(0, win.innerWidth - html.clientWidth);
    body.style.overflow = "hidden";
    if (scrollbarWidth > 0) {
      const computedRight = parseFloat(win.getComputedStyle?.(body)?.paddingRight ?? "0") || 0;
      body.style.paddingRight = `${computedRight + scrollbarWidth}px`;
    }
  }
  lockCount++;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) {
      doc.body.style.overflow = savedOverflow;
      doc.body.style.paddingRight = savedPaddingRight;
    }
  };
}

export function resetBodyScrollLockForTests(): void {
  lockCount = 0;
  savedOverflow = "";
  savedPaddingRight = "";
}

export function useBodyScrollLock(locked = true): void {
  useEffect(() => {
    if (!locked || typeof window === "undefined" || typeof document === "undefined") return;
    return lockBodyScroll(window, document);
  }, [locked]);
}
