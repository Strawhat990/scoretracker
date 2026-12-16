'use client';

import React, { Component, useEffect, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';

const Aurora = dynamic(() => import('@/components/reactbits/Aurora'), { ssr: false });

class BackdropBoundary extends Component<{ children: ReactNode }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export default function AppBackdrop() {
  const [canRender, setCanRender] = useState(false);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      typeof ResizeObserver === 'undefined' ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (conn?.saveData) {
      return;
    }

    let cancelled = false;
    let idleId = 0;
    let timerId = 0;
    const enable = () => {
      if (!cancelled) setCanRender(true);
    };

    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(enable, { timeout: 1000 });
    } else {
      timerId = window.setTimeout(enable, 450);
    }

    return () => {
      cancelled = true;
      if (idleId && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleId);
      }
      if (timerId) window.clearTimeout(timerId);
    };
  }, []);

  return (
    <div className="fixed inset-0 -z-10 pointer-events-none overflow-hidden" aria-hidden="true">
      {canRender && (
        <BackdropBoundary>
          <Aurora
            colorStops={['#C81E32', '#7F1D1D', '#271216', '#161618']}
            opacity={0.25}
            dpr={1}
            layers={1}
            amplitude={0.85}
            blend={0.6}
            speed={0.65}
            mouseInteraction={false}
          />
        </BackdropBoundary>
      )}
    </div>
  );
}
