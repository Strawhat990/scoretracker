# GEMINI.md — MBA Grade Tracker

Project-level instructions and architecture rules for `mba-grade-tracker`.

## 1. Project Overview

- **App:** MBA Grade Tracker — tracks CIA, Class Participation, End-Sem, and extra marks across MBA trimesters, with interactive analytics, cross-device sync, recovery, and admin console.
- **Stack:** Next.js 15 (App Router), React 18, TypeScript (`strict: true`), Tailwind CSS, Supabase (PostgreSQL + RLS), Recharts, Zod, Vitest.
- **Path alias:** `@/*` maps to repo root (`./*`).

## 2. Commands

```bash
npm run dev                 # Start Next.js dev server (http://localhost:3000)
npm run build               # Production Next.js build
npm run lint                # Next.js ESLint check
npm test                    # Run Vitest suite (tests/**/*.test.ts)
node scripts/hash-admin-password.mjs  # Generate ADMIN_PASSWORD_HASH (scrypt)
node scripts/setup-admin-totp.mjs     # Generate ADMIN_TOTP_SECRET for admin 2FA
node scripts/security-check.mjs <url> # Smoke-check security headers, /api/health, and CSRF
```

## 3. Architecture & Security Rules

### Backend-for-Frontend (BFF) Only
- **Zero direct client DB access:** All Supabase reads/writes MUST go through Next.js App Router handlers in `app/api/*` using `lib/server/supabaseAdmin.ts` (`SUPABASE_SERVICE_ROLE_KEY`).
- Browser/client code must NEVER query Supabase directly (`anon` and `authenticated` roles are locked down via RLS in `supabase/migrations/`).

### Server-Only Boundaries
- Modules in `lib/server/*` use `import "server-only"`. Never import them into client components (`"use client"`) or shared `lib/` files.
- Vitest mocks `server-only` via `tests/mocks/server-only.ts` (`vitest.config.ts`).

### Auth, Crypto & API Hardening
- **Device identity:** Account-less sessions use server-generated UUIDs, `HttpOnly` HMAC-SHA256 cookies (`mba_device_session`), and backup device-secret headers (`lib/server/auth.ts`).
- **Optional Google sign-in (dual-mode):** Supports Firebase Auth (`GOOGLE_AUTH_PROVIDER=firebase`, client-only lazy `firebase/auth` + server `jose` JWKS verification via `securetoken` + `POST /api/auth/google/firebase` + `/__/auth/*` rewrite keeping prod `COOP: same-origin`; one-shot identity proof cleared via `signOut`) and legacy server-side Authorization Code + PKCE (`GOOGLE_AUTH_PROVIDER=oauth`, `app/api/auth/google/start` & `callback`). Both share `reconcileGoogleIdentityForDevice` and link immutable Google `sub` in `auth_identities` without adding a second session system. All handoff routes (`firebase`, `complete`, `preview`, `resolve`, `unlink`) use cookie-only auth (`authenticateDeviceCookieOnly`).
- **Admin auth:** Protected `/admin` routes use `mba_admin_session` (`lib/server/adminAuth.ts`), `scrypt` password hashes, and optional TOTP 2FA (`lib/server/totp.ts`, `ADMIN_TOTP_SECRET`).
- **Secrets & tokens:** PINs and admin passwords use low-memory `scrypt` (`N=2048, r=8, p=1`, backward-compatible with `N=16384`). Single-use 6-digit sync codes and recovery keys are stored only as domain-separated HMAC-SHA256 digests (`lib/server/crypto.ts`).
- **Route guards:** Keep origin/CSRF checks & JSON MIME enforcement (`lib/server/origin.ts`), Zod input validation (`lib/server/validation.ts`), PostgreSQL fixed-window rate limiting (`lib/server/rateLimit.ts`), structured JSON logging (`lib/server/logger.ts`), and security audit logging (`lib/server/audit.ts`) intact on API routes.
- **Security headers & CSP:** Configured in `next.config.js`. Do not weaken CSP or `no-store` cache headers on `/api/*` and `/admin/*`.

### Environment Secrets
- Never read, print, or commit `.env.local`, `SUPABASE_SERVICE_ROLE_KEY`, `SESSION_SIGNING_SECRET`, or `ADMIN_PASSWORD_HASH`.
- Never prefix server secrets with `NEXT_PUBLIC_`.

## 4. Domain Logic & UI Conventions

- **Centralized grading math:** All mark clamping, totals, evaluated-so-far percentages, and decimal draft parsing live in `lib/grading.ts` and `lib/extraMarks.ts`. Do not duplicate grade math in components or API routes.
- **Component weights (`/100`):** `CIA1` (15) + `CIA2` (25) + `CP` (15) + `CIA3` (15) + `EndSem` (30).
- **5-MCQ CP averaging:** `MBA134` and `MBA236` compute `CP` from 5 MCQs (`/15` each).
- **Extra marks:** `Mentoring` (`/50`) and `AIM` (`/100`) belong to Trimester 1 and are excluded from subject analytics (`lib/analytics.ts`).
- **Subject palette:** Keep subject colors and metadata centralized in `lib/subjectColors.ts`.
- **Offline-first & input UX:**
  - `app/page.tsx` and `lib/device.ts` maintain `localStorage` dashboard snapshots, per-keystroke draft queues, retry backoff, `beforeunload` flush, and multi-tab `storage` sync. Preserve these guarantees when editing dashboard state.
  - `components/MarkInput.tsx` must preserve incomplete decimal drafts (e.g., `.5`, `12.`) and block accidental scroll-wheel changes.
  - Service Worker (`public/sw.js` via `components/SwRegister.tsx`) is production-only.

## 5. Database & Migrations

- Base schema & subject seeds: `supabase/schema.sql`.
- Ordered migrations live in `supabase/migrations/`. Any schema or RLS change must be added as a new migration preserving zero-anon lockdown and existing indexes.

## 6. Verification Expectations

- Run `npm test` after any change to `lib/`, `app/api/`, `components/`, or `types/`.
- Run `npm run lint` and `npm run build` after route, config, or TypeScript changes.
- Add or update Vitest specs in `tests/` (`grading.test.ts`, `analytics.test.ts`, `security.test.ts`, `ux.test.ts`) when changing scoring, analytics, auth/crypto/validation, or offline/input behavior.

## 7. Code Reading & Graph Navigation

- **Query `graphify-out/` first:** Check `graphify-out/GRAPH_REPORT.md` or run `graphify query` / `def` / `callers` / `outline` before raw repo searches or opening multiple files. Keep the graph current with `graphify update .` (the git post-commit hook also triggers background rebuilds).
- **Targeted reads only:** Use `rg -n` (or `Select-String`) to locate exact symbols and line numbers first, then read only the needed `StartLine`–`EndLine` slice. Never read full large files (e.g., `components/DashboardClient.tsx`, `components/SubjectEditorClient.tsx`, `tests/security.test.ts`) unless strictly necessary.
