'use client';

import React, { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export type RubberSegmentSize = 'sm' | 'md' | 'lg';
export type RubberSegmentItem = string | { value: string; label: ReactNode; icon?: ReactNode };

export interface RubberSegmentProps {
  items: RubberSegmentItem[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string, index: number) => void;
  trackColor?: string;
  thumbColor?: string;
  textColor?: string;
  activeTextColor?: string;
  size?: RubberSegmentSize;
  radius?: number;
  inset?: number;
  equalSlots?: boolean;
  stretch?: number;
  squash?: number;
  speed?: number;
  glide?: number;
  draggable?: boolean;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

type Slot = { l: number; r: number };
type Sample = [number, number];
type Drag = {
  id: number;
  x0: number;
  slot: number;
  onThumb: boolean;
  live: boolean;
  offset: number;
  w: number;
  hist: Sample[];
};

type SpringTrack = {
  value: number;
  vel: number;
  raf: number;
};

const DILATE = 0.19;
const HANDOFF = 0.15;
const FLICK = 110;
const MAX_VELOCITY = 2000;
const DEADZONE = 4;
const SLOP = 10;
const RUBBER = 0.55;
const SIZES: Record<RubberSegmentSize, { height: number; font: number; pad: number; min: number }> = {
  sm: { height: 32, font: 12, pad: 12, min: 40 },
  md: { height: 42, font: 13.5, pad: 20, min: 56 },
  lg: { height: 46, font: 14, pad: 24, min: 64 }
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const rubber = (over: number, dim: number) => (over * dim * RUBBER) / (dim + RUBBER * Math.abs(over));
const project = (v: number, glide: number) => {
  const d = 1 - 0.1 * Math.pow(0.05, glide / 100);
  return ((v / 1000) * d) / (1 - d);
};
const velocityOf = (hist: Sample[], now: number) => {
  const recent = hist.filter(([t]) => now - t <= 100);
  if (recent.length < 2) return 0;
  const [t0, x0] = recent[0];
  const [t1, x1] = recent[recent.length - 1];
  return t1 - t0 >= 8 ? ((x1 - x0) / (t1 - t0)) * 1000 : 0;
};
const nearestSlot = (slots: Slot[], x: number) => {
  let best = 0;
  for (let i = 1; i < slots.length; i++) {
    if (Math.abs((slots[i].l + slots[i].r) / 2 - x) < Math.abs((slots[best].l + slots[best].r) / 2 - x)) best = i;
  }
  return best;
};
const easeOutQuint = (t: number) => 1 - Math.pow(1 - t, 5);

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

const RubberSegment: React.FC<RubberSegmentProps> = ({
  items,
  value,
  defaultValue,
  onChange,
  trackColor = '#2C2B30',
  thumbColor = '#3B48F6',
  textColor = '#ffffff',
  activeTextColor = '#ffffff',
  size = 'md',
  radius = 10,
  inset = 3,
  equalSlots = true,
  stretch = 100,
  squash = 3,
  speed = 1,
  glide = 75,
  draggable = true,
  disabled = false,
  className = '',
  'aria-label': ariaLabel = 'Segmented control'
}) => {
  const list = items.map(item => (typeof item === 'string' ? { value: item, label: item } : item));
  const [inner, setInner] = useState<string | undefined>(defaultValue ?? list[0]?.value);
  const current = value !== undefined ? value : inner;
  const index = Math.max(
    0,
    list.findIndex(item => item.value === current)
  );
  const reduce = usePrefersReducedMotion();

  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const slots = useRef<Slot[]>([]);
  const box = useRef<DOMRect | null>(null);
  const committed = useRef(index);
  const handoff = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const drag = useRef<Drag | null>(null);
  const pointerHandledRef = useRef(false);
  const pointerHandledTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const gen = useRef(0);

  const edgeL = useRef<SpringTrack>({ value: 0, vel: 0, raf: 0 });
  const edgeR = useRef<SpringTrack>({ value: 0, vel: 0, raf: 0 });
  const innerW = useRef(0);
  const thumbRadius = Math.max(0, radius - inset);

  const applyClip = () => {
    const el = thumbRef.current;
    if (!el) return;
    const right = Math.max(0, innerW.current - edgeR.current.value);
    const left = Math.max(0, edgeL.current.value);
    el.style.clipPath = `inset(0 ${right.toFixed(2)}px 0 ${left.toFixed(2)}px round ${thumbRadius}px)`;
  };

  const stopTrack = (track: SpringTrack) => {
    cancelAnimationFrame(track.raf);
    track.raf = 0;
  };

  const setTrack = (track: SpringTrack, v: number) => {
    stopTrack(track);
    track.value = v;
    track.vel = 0;
    applyClip();
  };

  const tweenTrack = (track: SpringTrack, target: number, durationSec: number) => {
    stopTrack(track);
    const startVal = track.value;
    const startTime = performance.now();
    const durationMs = Math.max(16, durationSec * 1000);
    const step = (now: number) => {
      const p = Math.min(1, (now - startTime) / durationMs);
      const next = startVal + (target - startVal) * easeOutQuint(p);
      track.vel = p < 1 ? (next - track.value) / 0.016 : 0;
      track.value = next;
      applyClip();
      if (p < 1) {
        track.raf = requestAnimationFrame(step);
      } else {
        track.raf = 0;
      }
    };
    track.raf = requestAnimationFrame(step);
  };

  const springTrack = (
    track: SpringTrack,
    target: number,
    options: { duration: number; bounce: number; velocity?: number },
    onComplete?: () => void
  ) => {
    stopTrack(track);
    const stiffness = Math.pow((2 * Math.PI) / Math.max(0.08, options.duration), 2);
    const dampingRatio = clamp(1 - options.bounce, 0.35, 1);
    const damping = 2 * dampingRatio * Math.sqrt(stiffness);
    if (options.velocity !== undefined) {
      track.vel = options.velocity;
    }
    let last = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - last) / 1000));
      last = now;
      const disp = track.value - target;
      const accel = -stiffness * disp - damping * track.vel;
      track.vel += accel * dt;
      track.value += track.vel * dt;
      applyClip();

      if (Math.abs(target - track.value) < 0.2 && Math.abs(track.vel) < 2) {
        track.value = target;
        track.vel = 0;
        track.raf = 0;
        applyClip();
        onComplete?.();
        return;
      }
      track.raf = requestAnimationFrame(step);
    };

    track.raf = requestAnimationFrame(step);
  };

  const t = (seconds: number) => seconds / speed;

  const jumpTo = (i: number) => {
    const s = slots.current[i];
    if (!s) return;
    clearTimeout(handoff.current);
    gen.current += 1;
    setTrack(edgeL.current, s.l);
    setTrack(edgeR.current, s.r);
  };

  const measure = () => {
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    box.current = rect;
    itemRefs.current.length = list.length;
    slots.current = list.map((_, i) => {
      const el = itemRefs.current[i];
      if (!el) return { l: 0, r: 0 };
      const r = el.getBoundingClientRect();
      return { l: r.left - rect.left - inset, r: r.right - rect.left - inset };
    });
    innerW.current = Math.max(0, rect.width - inset * 2);
    jumpTo(committed.current);
  };

  useIsomorphicLayoutEffect(() => {
    if (!drag.current && committed.current !== index) {
      committed.current = index;
      jumpTo(index);
    }
  }, [index]);

  const listKey = list.map(item => item.value).join('|');
  useIsomorphicLayoutEffect(() => {
    let cancelled = false;
    if (!drag.current) {
      committed.current = index;
    }
    measure();
    const observer = new ResizeObserver(measure);
    if (trackRef.current) observer.observe(trackRef.current);
    if (typeof document !== 'undefined' && document.fonts) {
      document.fonts.ready.then(() => {
        if (!cancelled) measure();
      });
    }
    return () => {
      cancelled = true;
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, size, inset, equalSlots]);

  useEffect(
    () => () => {
      clearTimeout(handoff.current);
      clearTimeout(pointerHandledTimerRef.current);
      stopTrack(edgeL.current);
      stopTrack(edgeR.current);
    },
    []
  );

  const commit = (i: number) => {
    if (list.length === 0) return;
    const safe = clamp(i, 0, list.length - 1);
    committed.current = safe;
    if (safe === index) return;
    const targetItem = list[safe];
    if (!targetItem) return;
    if (value === undefined) setInner(targetItem.value);
    onChange?.(targetItem.value, safe);
  };

  const land = (to: number, v: number | null, flick: boolean, withSquash: boolean) => {
    const b = slots.current[to];
    if (!b) return;
    const g = ++gen.current;
    const dir = Math.sign((b.l + b.r) / 2 - (edgeL.current.value + edgeR.current.value) / 2) || 1;
    const [lead, leadTo, trail, trailTo] =
      dir > 0 ? [edgeR.current, b.r, edgeL.current, b.l] : [edgeL.current, b.l, edgeR.current, b.r];
    const velocityFor = (track: SpringTrack) =>
      clamp(v === null ? track.vel : v, -MAX_VELOCITY, MAX_VELOCITY);

    springTrack(lead, leadTo, {
      duration: t(flick ? 0.4 : 0.3),
      bounce: flick ? 0.2 : 0,
      velocity: velocityFor(lead)
    });

    const trailVelocity = velocityFor(trail);
    if (!withSquash || squash <= 0) {
      springTrack(trail, trailTo, { duration: t(0.3), bounce: 0, velocity: trailVelocity });
      return;
    }
    springTrack(trail, trailTo + dir * squash, { duration: t(0.3), bounce: 0, velocity: trailVelocity }, () => {
      if (gen.current === g) {
        springTrack(trail, trailTo, { duration: t(0.16), bounce: 0 });
      }
    });
  };

  const travel = (from: number, to: number) => {
    const a = slots.current[from];
    const b = slots.current[to];
    if (!a || !b) return;
    clearTimeout(handoff.current);
    gen.current += 1;
    if (reduce) {
      setTrack(edgeL.current, b.l);
      setTrack(edgeR.current, b.r);
      return;
    }
    const u = stretch / 100;
    const dur = t(DILATE);
    tweenTrack(edgeL.current, b.l + (Math.min(a.l, b.l) - b.l) * u, dur);
    tweenTrack(edgeR.current, b.r + (Math.max(a.r, b.r) - b.r) * u, dur);
    handoff.current = setTimeout(() => land(to, null, false, true), t(HANDOFF) * 1000);
  };

  const localX = (e: { clientX: number }) => e.clientX - (box.current ? box.current.left : 0) - inset;

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>, i: number) => {
    if (disabled || drag.current || e.button !== 0) return;
    pointerHandledRef.current = false;
    clearTimeout(pointerHandledTimerRef.current);
    box.current = trackRef.current?.getBoundingClientRect() ?? null;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    const x = localX(e);
    const onThumb = draggable && x >= edgeL.current.value && x <= edgeR.current.value;
    drag.current = { id: e.pointerId, x0: x, slot: i, onThumb, live: false, offset: 0, w: 0, hist: [[e.timeStamp, x]] };
    if (onThumb) {
      clearTimeout(handoff.current);
      gen.current += 1;
      stopTrack(edgeL.current);
      stopTrack(edgeR.current);
    } else if (!reduce) {
      e.currentTarget.dataset.pressed = '';
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id || !d.onThumb) return;
    const x = localX(e);
    d.hist.push([e.timeStamp, x]);
    if (d.hist.length > 8) d.hist.shift();
    if (!d.live) {
      if (Math.abs(x - d.x0) < DEADZONE) return;
      d.live = true;
      d.offset = x - edgeL.current.value;
      d.w = edgeR.current.value - edgeL.current.value;
      if (trackRef.current) trackRef.current.dataset.held = '';
    }
    const width = innerW.current;
    const l = x - d.offset;
    const maxL = width - d.w;
    if (reduce) {
      const c = clamp(l, 0, maxL);
      edgeL.current.value = c;
      edgeR.current.value = c + d.w;
    } else if (l < 0) {
      edgeL.current.value = 0;
      edgeR.current.value = d.w - rubber(-l, d.w);
    } else if (l > maxL) {
      edgeR.current.value = width;
      edgeL.current.value = maxL + rubber(l - maxL, d.w);
    } else {
      edgeL.current.value = l;
      edgeR.current.value = l + d.w;
    }
    applyClip();
  };

  const release = () => {
    const d = drag.current as Drag;
    drag.current = null;
    if (trackRef.current) delete trackRef.current.dataset.held;
    const el = itemRefs.current[d.slot];
    if (el) delete el.dataset.pressed;
    return d;
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    release();
    pointerHandledRef.current = true;
    clearTimeout(pointerHandledTimerRef.current);
    pointerHandledTimerRef.current = setTimeout(() => {
      pointerHandledRef.current = false;
    }, 0);
    if (list.length === 0) return;
    const x = localX(e);
    if (!d.live) {
      if (Math.abs(x - d.x0) <= SLOP && d.slot !== committed.current) {
        const from = committed.current;
        commit(d.slot);
        travel(from, d.slot);
      }
      return;
    }
    const v = velocityOf(d.hist, e.timeStamp);
    const flick = Math.abs(v) > FLICK;
    let to = nearestSlot(slots.current, (edgeL.current.value + edgeR.current.value) / 2 + project(v, glide));
    if (flick && to === committed.current) to = clamp(to + Math.sign(v), 0, list.length - 1);
    commit(to);
    if (reduce) jumpTo(to);
    else land(to, v, flick, flick);
  };

  const handleClick = (i: number) => {
    if (pointerHandledRef.current) {
      pointerHandledRef.current = false;
      clearTimeout(pointerHandledTimerRef.current);
      return;
    }
    if (disabled || list.length === 0 || i === committed.current) return;
    const from = committed.current;
    commit(i);
    if (reduce) jumpTo(i);
    else travel(from, i);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    release();
    if (!d.live) return;
    if (reduce) jumpTo(committed.current);
    else land(committed.current, null, false, false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || list.length === 0) return;
    const last = list.length - 1;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(last, index + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = last;
    if (next === null) return;
    e.preventDefault();
    if (next === index) return;
    commit(next);
    jumpTo(next);
    itemRefs.current[next]?.focus();
  };

  const preset = SIZES[size] || SIZES.md;

  return (
    <div
      ref={trackRef}
      role="radiogroup"
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      data-equal={equalSlots ? '' : undefined}
      data-draggable={draggable && !disabled ? '' : undefined}
      className={`group relative inline-grid grid-flow-col auto-cols-auto gap-1 align-middle select-none touch-pan-y [font-family:inherit] [-webkit-tap-highlight-color:transparent] [-webkit-touch-callout:none] p-[var(--rs-inset)] rounded-[var(--rs-radius)] [background:var(--rs-track)] data-[equal]:auto-cols-[minmax(0,1fr)] data-[held]:cursor-grabbing aria-disabled:pointer-events-none aria-disabled:opacity-50${className ? ` ${className}` : ''}`}
      style={
        {
          '--rs-track': trackColor,
          '--rs-thumb': thumbColor,
          '--rs-ink': textColor,
          '--rs-ink-active': activeTextColor,
          '--rs-radius': `${radius}px`,
          '--rs-inset': `${inset}px`,
          '--rs-thumb-radius': `${thumbRadius}px`,
          '--rs-h': `${preset.height}px`,
          '--rs-font': `${preset.font}px`,
          '--rs-pad': `${preset.pad}px`,
          '--rs-min': `${preset.min}px`,
          '--rs-ease-out': 'cubic-bezier(0.23, 1, 0.32, 1)'
        } as CSSProperties
      }
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handlePointerCancel}
    >
      {list.map((item, i) => (
        <button
          key={item.value}
          ref={el => {
            itemRefs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={i === index}
          tabIndex={i === index ? 0 : -1}
          disabled={disabled}
          className="inline-flex h-[calc(var(--rs-h)-var(--rs-inset)*2)] min-w-[var(--rs-min)] items-center justify-center gap-1.5 m-0 border-0 bg-transparent px-[var(--rs-pad)] py-0 rounded-[var(--rs-thumb-radius)] [font:inherit] text-[length:var(--rs-font)] font-medium leading-none whitespace-nowrap outline-none [transition:opacity_160ms_ease,transform_160ms_var(--rs-ease-out)] motion-reduce:[transition:opacity_160ms_ease] cursor-pointer [color:var(--rs-ink)] opacity-70 aria-checked:cursor-default group-data-[draggable]:aria-checked:cursor-grab group-data-[held]:cursor-grabbing data-[pressed]:[transform:scale(0.96)] focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:[outline-color:var(--rs-thumb)] [@media(hover:hover)_and_(pointer:fine)]:[&[aria-checked=false]:hover]:opacity-90"
          onPointerDown={e => handlePointerDown(e, i)}
          onClick={() => handleClick(i)}
          onKeyDown={handleKeyDown}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
      <div
        ref={thumbRef}
        className="pointer-events-none absolute inset-[var(--rs-inset)] grid grid-flow-col auto-cols-auto gap-1 group-data-[equal]:auto-cols-[minmax(0,1fr)] [background:var(--rs-thumb)] [color:var(--rs-ink-active)]"
        aria-hidden="true"
      >
        {list.map(item => (
          <span
            key={item.value}
            className="inline-flex h-[calc(var(--rs-h)-var(--rs-inset)*2)] min-w-[var(--rs-min)] items-center justify-center gap-1.5 m-0 border-0 bg-transparent px-[var(--rs-pad)] py-0 rounded-[var(--rs-thumb-radius)] [font:inherit] text-[length:var(--rs-font)] font-medium leading-none whitespace-nowrap outline-none [transition:opacity_160ms_ease,transform_160ms_var(--rs-ease-out)] motion-reduce:[transition:opacity_160ms_ease] cursor-default [color:inherit]"
          >
            {item.icon}
            {item.label}
          </span>
        ))}
      </div>
    </div>
  );
};

export default RubberSegment;
