'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { PillNavItem } from '@/components/reactbits/PillNav';
import { useUiSound } from '@/lib/sounds/useUiSound';

const PillNav = dynamic(() => import('@/components/reactbits/PillNav'), {
  ssr: false,
  loading: () => (
    <div
      className="h-[52px] w-full rounded-full border border-white/10 bg-[#2C2B30]/92 backdrop-blur-md"
      aria-hidden="true"
    />
  ),
});

const NAV_ITEMS: PillNavItem[] = [
  { label: 'Tracker', href: '/' },
  { label: 'Subjects', href: '/subjects' },
  { label: 'Support', href: '/support' }
];

function BrandEmblem() {
  return (
    <svg viewBox="0 0 256 256" fill="#9B6BFF" aria-hidden="true">
      <path d="M128 24 A104 104 0 1 1 24 128 H58 A70 70 0 1 0 128 58 Z" />
      <path d="M30.27 92.43 A104 104 0 0 1 92.43 30.27 L100.64 52.82 A80 80 0 0 0 52.82 100.64 Z" />
      <path d="M80 152 L88 144 L112 168 L104 176 Z" />
      <path d="M98 134 L134 98 L166.78 89.22 L158 122 L122 158 Z" />
    </svg>
  );
}

export function normalizeNavHref(pathname: string | null): string | undefined {
  if (!pathname) return undefined;
  if (pathname === '/') return '/';
  if (pathname.startsWith('/subjects')) return '/subjects';
  if (pathname.startsWith('/support')) return '/support';
  return undefined;
}

export default function BottomPillNav() {
  const pathname = usePathname();
  const { playTap } = useUiSound();

  if (pathname?.startsWith('/admin')) {
    return null;
  }

  const activeHref = normalizeNavHref(pathname);

  return (
    <div className="fixed bottom-[max(0.85rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-40 flex w-[calc(100%-1.5rem)] max-w-md justify-center pointer-events-none">
      <PillNav
        logo={<BrandEmblem />}
        logoAlt="MBA Grade Tracker"
        logoHref="/"
        items={NAV_ITEMS}
        activeHref={activeHref ?? ''}
        defaultActiveIndex={-1}
        onItemClick={() => playTap()}
        linkComponent={Link}
        theme="dark"
        layout="split"
        size="md"
        surface="glass"
        itemStyle="pill"
        hoverEffect="fill"
        indicator="dot"
        barColor="rgba(44, 43, 48, 0.92)"
        highlightColor="#3B48F6"
        highlightTextColor="#FFFFFF"
        textColor="#F4F4F6"
        bounce={0.3}
        stretch={0.5}
        collapse="auto"
        drawerDirection="up"
        intro
        ariaLabel="Primary navigation"
        className="pointer-events-auto"
      />
    </div>
  );
}
