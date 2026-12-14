'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import PillNav, { type PillNavItem } from '@/components/reactbits/PillNav';
import { useUiSound } from '@/lib/sounds/useUiSound';

const NAV_ITEMS: PillNavItem[] = [
  { label: 'Tracker', href: '/' },
  { label: 'Subjects', href: '/subjects' },
  { label: 'Support', href: '/support' }
];

function BrandEmblem() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4" y="13" width="3.5" height="7" rx="1.2" fill="#60A5FA" />
      <rect x="10.25" y="9" width="3.5" height="11" rx="1.2" fill="#93C5FD" />
      <rect x="16.5" y="4" width="3.5" height="16" rx="1.2" fill="#C084FC" />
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
        barColor="rgba(13, 18, 34, 0.72)"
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
