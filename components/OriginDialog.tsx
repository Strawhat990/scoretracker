"use client";

import { ReactNode } from "react";
import { OriginRect, useOriginTransition } from "@/components/useOriginTransition";

export interface OriginDialogProps {
  originRect?: OriginRect | null;
  onClose: () => void;
  canClose?: () => boolean;
  labelledBy?: string;
  containerClassName?: string;
  backdropClassName?: string;
  panelClassName: string;
  children: (requestClose: () => void) => ReactNode;
}

/**
 * Reusable dialog wrapper that expands from the trigger button's bounding rect
 * and collapses back into it on Escape, backdrop click, or close button click.
 */
export default function OriginDialog({
  originRect = null,
  onClose,
  canClose,
  labelledBy,
  containerClassName = "fixed inset-0 z-50 flex items-center justify-center p-4",
  backdropClassName = "absolute inset-0 bg-black/70",
  panelClassName,
  children,
}: OriginDialogProps) {
  const { panelRef, contentRef, backdropRef, requestClose } = useOriginTransition({
    originRect,
    onClose,
    canClose,
  });

  return (
    <div className={containerClassName}>
      <div
        ref={backdropRef}
        className={backdropClassName}
        onClick={() => requestClose()}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        className={`relative z-10 ${panelClassName}`}
      >
        <div ref={contentRef} className="w-full">
          {children(() => requestClose())}
        </div>
      </div>
    </div>
  );
}
