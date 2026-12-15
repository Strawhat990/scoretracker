# Website Security Audit — 2026-12-15

## Scope and method

Reviewed the website and API routes, device-cookie authentication, local browser storage and offline service worker, security headers, Supabase schema and migration SQL, CI security checks, and npm dependency advisories. Attack cases were exercised through the local Vitest route-handler suite with mocked database services. No live site, production database, or student data was contacted.

## Findings and fixes

- **High/critical production dependency advisories — fixed.** The installed Next.js 14 line and its PostCSS dependency were covered by current advisories. Upgraded to Next.js 15.5.29 and pinned/deduplicated PostCSS to 8.5.35. The production dependency audit now reports zero vulnerabilities.
- **Critical test-runner advisories — fixed.** Updated Vitest to 4.1.12, with Vite 7 and the React plugin for TSX test imports. Existing security tests continue to pass.
- **Next.js 15 compatibility — fixed.** Moved the admin dashboard's client-only dynamic import into a client component, migrated dynamic API route parameters to async params, and awaited the async cookie API. The student device identity and login-free flow are unchanged.
- **Stale dependency waiver — removed.** CI no longer allows high/critical Next.js or PostCSS production advisories under the old Next 14 waiver.
- **Application access-control review — no additional confirmed gap found.** The reviewed routes use server-resolved device-to-profile ownership, strict request schemas, same-origin checks for mutations, body limits, rate limits, and no-store treatment for private data. Security-definer SQL functions reviewed in the migrations set a fixed search path and restrict execution to `service_role`.

## Verification and performance

- `npm test`: 92 tests passed, including session replay, IDOR, CSRF, brute-force/rate-limit, malformed input, admin authorization, and recovery invariants.
- `npx tsc --noEmit`, `npm run build`, `node scripts/audit-ci.mjs`, and `npm audit --omit=dev`: passed.
- Production build first-load JS changed from **87.8 kB to 103 kB shared** across the Next.js upgrade. The home route changed from 191 kB to 200 kB. The admin route improved from **146 kB to 116 kB first load**, and from 15 kB to 2.92 kB route code, by deferring its dashboard bundle behind the authenticated client loader. These are build-reported uncompressed bundle sizes, not Lighthouse or field measurements.

## Remaining limits

- The full development dependency tree still reports 12 advisories: 11 moderate and one high in the Electron packaging toolchain (`tar` and related packages). Electron was outside the selected audit scope; production dependencies have zero reported advisories.
- Supabase policies and functions were reviewed from checked-in SQL only. The deployed database's migration state and effective grants were not queried.
- No live penetration test, browser-based Lighthouse run, or production smoke check was performed. This audit cannot prove that every possible attack is excluded.
