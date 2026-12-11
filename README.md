<a id="top"></a>
<div align="center">

<img src="docs/banner.svg" alt="MBA Grade Tracker Banner" width="100%" />

<br /><br />

<!-- Primary Action Buttons -->
<p align="center">
  <a href="https://scoretracker-lyart.vercel.app"><img src="https://img.shields.io/badge/Launch_Live_App-scoretracker-60A5FA?style=for-the-badge&logo=vercel&logoColor=white" alt="Launch Live App" /></a>&nbsp;
  <a href="#screenshots"><img src="https://img.shields.io/badge/View-Screenshots-C084FC?style=for-the-badge&logo=googlechrome&logoColor=white" alt="View Screenshots" /></a>&nbsp;
  <a href="#desktop-app"><img src="https://img.shields.io/badge/Desktop_App-Electron-2DD4BF?style=for-the-badge&logo=electron&logoColor=0A0E1A" alt="Desktop App" /></a>&nbsp;
  <a href="#getting-started"><img src="https://img.shields.io/badge/Setup-Quick_Start-4ADE80?style=for-the-badge&logo=rocket&logoColor=0A0E1A" alt="Quick Start" /></a>
</p>

<br />

<!-- Tech Stack Badges -->
<p align="center">
  <img src="https://img.shields.io/badge/Next.js_14-App_Router-0A0E1A?style=flat-square&logo=nextdotjs&logoColor=white" alt="Next.js" />
  <img src="https://img.shields.io/badge/React_18-Client_%2B_RSC-38BDF8?style=flat-square&logo=react&logoColor=0A0E1A" alt="React" />
  <img src="https://img.shields.io/badge/TypeScript-5.x-60A5FA?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-Glassmorphism-2DD4BF?style=flat-square&logo=tailwindcss&logoColor=0A0E1A" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/Supabase-PostgreSQL_%2B_RLS-4ADE80?style=flat-square&logo=supabase&logoColor=0A0E1A" alt="Supabase" />
  <img src="https://img.shields.io/badge/Recharts-Bar_%26_Radar-FB923C?style=flat-square" alt="Recharts" />
  <img src="https://img.shields.io/badge/Vitest-30_Passing-FBBF24?style=flat-square&logo=vitest&logoColor=0A0E1A" alt="Vitest" />
</p>

<p>
  <a href="#features">Features</a> •
  <a href="#screenshots">Screenshots</a> •
  <a href="#scoring">Scoring &amp; Subjects</a> •
  <a href="#architecture">Architecture</a> •
  <a href="#desktop-app">Desktop App</a> •
  <a href="#getting-started">Getting Started</a> •
  <a href="#structure">Project Structure</a>
</p>

</div>

---

<a id="features"></a>
## ✨ Features

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>📊 Multi-Trimester Dashboard</h3>
      <ul>
        <li>Tracks <b>Trimester 1 &amp; Trimester 2</b> subjects dynamically from Supabase.</li>
        <li>Signature per-subject SVG progress rings (<code>ProgressSeal</code>) with distinct accent colors.</li>
        <li>Live <b>evaluated-so-far</b> percentages before all exams are completed.</li>
        <li>Automatic <b>5-MCQ Class Participation</b> averaging for <code>MBA134</code> &amp; <code>MBA236</code>.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>⚡ Offline-First &amp; Crash-Safe</h3>
      <ul>
        <li>Production Service Worker (<code>public/sw.js</code>) caches the app shell for offline launch.</li>
        <li>Full dashboard snapshot cache + per-keystroke local draft queue in <code>localStorage</code>.</li>
        <li>Decimal-safe <code>MarkInput</code> preserves <code>.5</code> / <code>12.</code> typing and blocks scroll-wheel mistakes.</li>
        <li>Automatic retry backoff, <code>beforeunload</code> flush, and multi-tab <code>storage</code> sync.</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📈 Interactive Analytics</h3>
      <ul>
        <li>Filter by <b>ALL</b> or multi-select <code>CIA1</code>, <code>CIA2</code>, <code>CP</code>, <code>CIA3</code>, <code>END</code>.</li>
        <li><b>Table view</b> with progress bars and class-average deltas (<code>+</code> / <code>-</code>).</li>
        <li><b>Bar chart</b> (stacked &amp; per-component) and <b>Radar chart</b> via Recharts.</li>
        <li>Instant <b>Avg Total</b>, <b>Highest</b>, and <b>Lowest</b> subject highlights.</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>🔐 Sync, Recovery &amp; Admin</h3>
      <ul>
        <li>Account-less device identity with <b>6-digit single-use sync codes</b> (10-min TTL).</li>
        <li>Restore sessions via <code>/recover</code> using a <b>4–6 digit PIN</b> or <code>MBA-XXXX-...</code> key.</li>
        <li>Protected <code>/admin</code> console with KPIs, CSV export, student editor &amp; audit logs.</li>
        <li>Hardened BFF API: zero direct anon DB access, CSRF protection &amp; rate limiting.</li>
      </ul>
    </td>
  </tr>
</table>

---

<a id="screenshots"></a>
## 📸 Screenshots

<div align="center">

### Desktop Dashboard & Live Sidebar
<img src="docs/screenshots/dashboard-desktop.png" alt="MBA Grade Tracker Desktop Dashboard" width="96%" />

<br /><br />

<table>
  <tr>
    <td align="center" width="50%">
      <b>📊 Component Breakdown (Bar Chart)</b><br /><br />
      <img src="docs/screenshots/analytics-bar.png" alt="Analytics Bar Chart" width="100%" />
    </td>
    <td align="center" width="50%">
      <b>🕸️ Subject Balance (Radar Chart)</b><br /><br />
      <img src="docs/screenshots/analytics-radar.png" alt="Analytics Radar Chart" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <b>🔗 Cross-Device 6-Digit Sync &amp; Recovery Key</b><br /><br />
      <img src="docs/screenshots/sync-modal.png" alt="Sync Device Modal" width="100%" />
    </td>
    <td align="center" width="50%">
      <b>📱 Responsive Mobile Layout (390px)</b><br /><br />
      <img src="docs/screenshots/mobile-view.png" alt="Mobile Responsive View" width="52%" />
    </td>
  </tr>
</table>

</div>

---

<a id="scoring"></a>
## 🎯 Scoring & Subjects

All grade math is centralized in [`lib/grading.ts`](lib/grading.ts).

### Component Breakdown (`/100`)

| Component | Max Marks | Weight / Role |
| :--- | :---: | :--- |
| ![CIA1](https://img.shields.io/badge/CIA_1-15_marks-A78BFA?style=flat-square) | **15** | Continuous Internal Assessment 1 |
| ![CIA2](https://img.shields.io/badge/CIA_2_(Mid_Sem)-25_marks-34D399?style=flat-square) | **25** | Mid-Semester Examination |
| ![CP](https://img.shields.io/badge/Class_Participation-15_marks-FBBF24?style=flat-square) | **15** | Direct score, or 5-MCQ average (`/15` each) on `MBA134` &amp; `MBA236` |
| ![CIA3](https://img.shields.io/badge/CIA_3-15_marks-F87171?style=flat-square) | **15** | Continuous Internal Assessment 3 |
| ![EndSem](https://img.shields.io/badge/End_Sem-30_marks-FB923C?style=flat-square) | **30** | End-Semester Examination |
| **Grand Total** | **100** | `70` Internals + `30` End Sem |

> **Trimester 1 Extra Marks** *(excluded from subject analytics)*:
> ![Mentoring](https://img.shields.io/badge/Mentoring-50_marks-E879F9?style=flat-square)
> ![AIM](https://img.shields.io/badge/Applied_Immersion_in_Management_(AIM)-100_marks-38BDF8?style=flat-square)

### Subject Palette & Curriculum

<details>
<summary><b>📘 Trimester 1 &amp; 📙 Trimester 2 Subject List (with Signature Colors)</b></summary>

<br />

| Trimester | Code | Short | Subject Name | Accent |
| :---: | :---: | :---: | :--- | :--- |
| **1** | `MBA131` | `A/C` | Financial Accounting for Managers | ![#60A5FA](https://img.shields.io/badge/-Blue-60A5FA?style=flat-square) |
| **1** | `MBA132` | `ME` | Managerial Economics | ![#C084FC](https://img.shields.io/badge/-Violet-C084FC?style=flat-square) |
| **1** | `MBA133` | `MM` | Marketing Management | ![#F472B6](https://img.shields.io/badge/-Pink-F472B6?style=flat-square) |
| **1** | `MBA134` | `SFB` | Statistics for Business *(5 MCQs)* | ![#2DD4BF](https://img.shields.io/badge/-Teal-2DD4BF?style=flat-square) |
| **1** | `MBA135` | `OB` | Organizational Behaviour | ![#FBBF24](https://img.shields.io/badge/-Amber-FBBF24?style=flat-square) |
| **1** | `MBA136` | `MDBS` | Management of Digital Business Systems | ![#4ADE80](https://img.shields.io/badge/-Green-4ADE80?style=flat-square) |
| **2** | `MBA231` | `AMM` | Advanced Marketing Management | ![#FB923C](https://img.shields.io/badge/-Orange-FB923C?style=flat-square) |
| **2** | `MBA232` | `MHR` | Management of Human Resources | ![#38BDF8](https://img.shields.io/badge/-Sky-38BDF8?style=flat-square) |
| **2** | `MBA234` | `FM` | Financial Management | ![#F87171](https://img.shields.io/badge/-Rose-F87171?style=flat-square) |
| **2** | `MBA235` | `OM` | Operations Management | ![#A3E635](https://img.shields.io/badge/-Lime-A3E635?style=flat-square) |
| **2** | `MBA236` | `BA&AI` | Business Analytics and Artificial Intelligence *(5 MCQs)* | ![#818CF8](https://img.shields.io/badge/-Indigo-818CF8?style=flat-square) |
| **2** | `MBA238` | `MS` | Management Science | ![#22D3EE](https://img.shields.io/badge/-Cyan-22D3EE?style=flat-square) |

</details>

---

<a id="architecture"></a>
## 🛡️ Architecture & Security

All database calls run exclusively through Next.js App Router BFF handlers using Supabase's server-side service role — browser clients have **zero direct database privileges** (locked down in Stage 2 RLS).

```mermaid
flowchart LR
    A["Web / Electron Client<br/>(Service Worker + localStorage Cache)"] -->|HTTPS + HttpOnly Cookie| B["Next.js BFF (/api/*)<br/>Origin Check · Zod · Rate Limit"]
    B -->|HMAC-SHA256 / 2 MiB scrypt| C["Auth & Audit<br/>(mba_device_session / mba_admin_session)"]
    B -->|service_role only| D[("Supabase PostgreSQL<br/>profiles · marks · devices · security_events")]
```

- **Device Authentication**: Server-generated UUIDs paired with `HttpOnly` HMAC-SHA256 cookies (`mba_device_session`) plus backup device-secret headers.
- **Low-Memory Secret Hashing**: Recovery PINs and admin passwords use tuned `scrypt` (`N=2048, r=8, p=1` — 2 MiB) while remaining backward-compatible with legacy `N=16384` hashes.
- **Hashed Single-Use Tokens**: 6-digit sync codes and backup recovery keys are stored solely as domain-separated HMAC-SHA256 digests (`sync_code`, `recovery_key`).
- **Rate Limiting & Audit Logs**: Atomic PostgreSQL fixed-window rate limits (`consume_rate_limit`) and security event logging (`security_events`) protect recovery, sync, and admin login routes.

---

<a id="desktop-app"></a>
## 💻 Desktop App (Electron)

<img src="app/icon.png" alt="MBA Grade Tracker Desktop Icon" width="64" align="left" />

The Electron wrapper (`electron/main.ts`) loads the hosted app inside a sandboxed `BrowserWindow` (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, origin allow-list) using a persistent session partition (`persist:mba-tracker`) so cookies, cached snapshots, and offline drafts survive restarts.

<br clear="left" />

- Persists window bounds (`window-state.json`) with responsive resizing down to `380x540`.
- Flushes Chromium storage (`flushStorageData()`) on window close and app quit.
- Displays an offline fallback (`electron/offline.html`) that auto-retries once network connectivity returns.

```bash
# Run desktop shell locally
npm run electron:dev

# Package desktop installer (Windows NSIS / macOS DMG / Linux AppImage)
npm run electron:build
```

---

<a id="getting-started"></a>
## 🚀 Getting Started

### 1. Configure Supabase

Create a project at [supabase.com](https://supabase.com) and run the SQL scripts in the SQL Editor in order:

1. [`supabase/schema.sql`](supabase/schema.sql) — base tables, Trimester 1 & 2 subject seeds, and zero-anon lockdown.
2. [`supabase/migrations/20261125_stage1_security_hardening_additive.sql`](supabase/migrations/20261125_stage1_security_hardening_additive.sql) — hash columns, check constraints, `rate_limits`, `security_events`.
3. [`supabase/migrations/20261125_stage2_rls_lockdown.sql`](supabase/migrations/20261125_stage2_rls_lockdown.sql) — revokes direct `anon`/`authenticated` access.
4. [`supabase/migrations/20261207_performance_and_indexes.sql`](supabase/migrations/20261207_performance_and_indexes.sql) — query indexes, rate-limit auto-pruning, full zero-anon lockdown.
5. [`supabase/migrations/20261208_security_perf_indexes_upgrade.sql`](supabase/migrations/20261208_security_perf_indexes_upgrade.sql) — concurrent indexes and `find_recovery_pin_candidates` RPC.
6. [`supabase/migrations/20261211_security_revocation_and_cleanup.sql`](supabase/migrations/20261211_security_revocation_and_cleanup.sql) — server-side `admin_revoked_tokens` table and legacy RPC cleanup.
7. [`supabase/migrations/20261212_security_lockout_and_hygiene.sql`](supabase/migrations/20261212_security_lockout_and_hygiene.sql) — `rate_limits.expires_at` support for long PIN lockouts and `expires_at` pruning.

> **Backups:** Enable Supabase Pro daily backups / PITR in the Supabase Dashboard, or configure the `SUPABASE_DB_URL` repository secret for [`.github/workflows/supabase-backup.yml`](.github/workflows/supabase-backup.yml) and verify a test restore regularly.

### 2. Set Environment Variables

```bash
cp .env.local.example .env.local
node scripts/hash-admin-password.mjs   # generates ADMIN_PASSWORD_HASH
```

<details>
<summary><b>🔑 Required Environment Variables</b></summary>

<br />

| Variable | Scope | Purpose |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public | Supabase anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Privileged BFF database access |
| `SESSION_SIGNING_SECRET` | Server-only | Min 32-char secret for HMAC signatures |
| `ADMIN_USERNAME` | Server-only | Admin console username (`/admin`) |
| `ADMIN_PASSWORD_HASH` | Server-only | Output from `node scripts/hash-admin-password.mjs` |

</details>

### 3. Install, Test & Run

```bash
npm install
npm test        # runs Vitest suite (30 tests across grading, security & UX)
npm run dev     # starts http://localhost:3000
```

<details>
<summary><b>📜 All npm Scripts</b></summary>

<br />

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Build production Next.js bundle |
| `npm start` | Start production Next.js server |
| `npm test` | Run Vitest unit, security & UX tests |
| `npm run electron:compile` | Compile Electron TypeScript to `dist-electron/` |
| `npm run electron:dev` | Compile & launch Electron desktop app |
| `npm run electron:build` | Build installer for current OS (`dist-installer/`) |
| `npm run electron:build:win` | Build Windows x64 NSIS installer |

</details>

---

<a id="structure"></a>
## 📁 Project Structure

<details>
<summary><b>View Full File Map</b></summary>

```text
app/
  page.tsx                        Student dashboard, offline snapshot cache & auto-save queue
  layout.tsx                      Fonts (Inter, Source Serif 4, IBM Plex Mono) + SW registration
  globals.css                     Dark glassmorphism tokens, animations & responsive rules
  recover/page.tsx                PIN & Backup Recovery Key flow
  admin/page.tsx                  Server-gated admin console entry
  api/
    dashboard/route.ts            Authenticated single-round-trip dashboard payload
    session/init/ & recovery-key/ Device session allocation & backup recovery key generation
    marks/[subjectCode]/          Student subject marks upsert
    extra-marks/[type]/           Mentoring & AIM upsert
    profile/route.ts              Profile & Recovery PIN update
    sync/create/ & sync/redeem/   6-digit cross-device linking
    recover/route.ts              PIN / Recovery Key restoration
    admin/**                      Admin login, overview, student editor, device & sync endpoints
components/
  SubjectCard.tsx                 Expandable subject card with 5-MCQ CP calculation
  ExtraMarkCard.tsx               Mentoring & AIM score card
  MarkInput.tsx                   Decimal-safe numeric input with scroll-wheel guard
  ProgressSeal.tsx                Circular SVG progress ring
  AnalyticsModal.tsx              Table, Bar & Radar visualizations
  ProfileModal.tsx                Profile & PIN modal with local draft persistence
  SyncModal.tsx                   6-digit sync code & backup recovery key modal
  SwRegister.tsx                  Production Service Worker registration
  admin/                          AdminLogin, AdminDashboard & AdminProfileDrawer
electron/
  main.ts                         Sandboxed BrowserWindow, storage flush & window state
  preload.ts                      Minimal contextBridge API
  offline.html                    Offline fallback with auto-reconnect
lib/
  grading.ts                      Scoring math, clamping & decimal draft parser
  device.ts                       Client BFF fetch wrapper, timeouts & offline snapshot cache
  subjectColors.ts                Per-subject color palette
  server/                         Auth, low-memory crypto, marksHelpers, rateLimit, validation, audit
public/
  sw.js                           Network-first shell & static asset Service Worker
scripts/
  hash-admin-password.mjs         CLI helper for scrypt admin password hashes
supabase/
  schema.sql & migrations/        Schema, subject seeds, RLS lockdown & performance indexes
tests/
  grading.test.ts                 Grading calculation tests
  security.test.ts                Auth, scrypt, CSRF, rate-limit & validation tests
  ux.test.ts                      Decimal draft, offline cache & error normalization tests
```

</details>

---

<div align="center">

Developed by **Philip Samuel Rajan A Y** · `1MBA J`

<br />

<a href="#top"><img src="https://img.shields.io/badge/Back_to_Top-↑-93C5FD?style=flat-square" alt="Back to Top" /></a>

</div>
