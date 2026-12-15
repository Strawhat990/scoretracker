# Incident Response & Operations Runbook (`mba-grade-tracker`)

## 1. Emergency Triage & Attack Mitigation

1. **Enable Vercel Attack Mode** (immediately challenges abusive automated traffic while exempting verified bots):
   ```bash
   vercel firewall attack-mode enable --duration 1h --yes
   ```
2. **Inspect Firewall & Runtime Logs**:
   ```bash
   vercel firewall traffic list --since 1h --json
   vercel firewall alerts list --since 1h --json
   vercel logs -q level:error --since 1h
   ```
3. **Check Service Health**:
   ```bash
   curl -fsS https://scoretracker-lyart.vercel.app/api/health
   ```

## 2. Compromised Admin Credentials or Active Admin Session

1. Sign out active session via `/admin` (revokes `jti` in `admin_revoked_tokens`), or rotate `ADMIN_PASSWORD_HASH` via:
   ```bash
   node scripts/hash-admin-password.mjs
   ```
   Rotating `ADMIN_PASSWORD_HASH` automatically invalidates every existing `mba_admin_session` token because tokens bind to the derived credential digest (`v` claim).
2. Enable/rotate Admin 2FA (`ADMIN_TOTP_SECRET` + `REQUIRE_ADMIN_TOTP=1`):
   ```bash
   node scripts/setup-admin-totp.mjs
   ```
3. Update environment variables in Vercel Project Settings (`Production` & `Preview`), then redeploy (`vercel --prod`).

## 3. Compromised `SESSION_SIGNING_SECRET`, `RECOVERY_KEY_PEPPER`, or `SUPABASE_SERVICE_ROLE_KEY`

1. **Rotate `SUPABASE_SERVICE_ROLE_KEY`** in Supabase Dashboard -> Project Settings -> API, then update Vercel Env Vars and redeploy immediately.
2. **Rotate `SESSION_SIGNING_SECRET`** (min 32 random chars / 64 hex chars):
   - Updating `SESSION_SIGNING_SECRET` invalidates existing `mba_device_session` cookies and `mba_admin_session` cookies.
   - Student devices that still hold their `mba-tracker:device-secret` in `localStorage` will transparently re-authenticate via `/api/dashboard` / `/api/session/init` header fallback without losing marks.
   - Legacy devices carrying old cookies without `sv` that predate `devices.claimed_at` (post-rotation) are rejected automatically.
   - Re-generate any active sync codes or recovery keys if secret exposure occurred before rotation.
3. **Rotate `RECOVERY_KEY_PEPPER` safely (Zero Lockout)**:
   - RECOVERY_KEY_PEPPER separates recovery key hashing from cookie signing. Set a new `RECOVERY_KEY_PEPPER` (min 32 chars) while keeping the previous `SESSION_SIGNING_SECRET` fallback active only during migration, or encourage users to regenerate recovery keys on `/`.
   - Students recovering via `/api/recover` receive fresh per-device secret + `sv` cookies without inheriting stale secrets across profiles.

## 4. Compromised Student Device

1. Open `/admin`, locate the student profile, and click **Revoke Device** (`PATCH /api/admin/devices/[deviceId]`), or update `devices.revoked_at = now()` in Supabase SQL Editor.
2. Both `mba_device_session` cookie and `x-device-secret` header fallback immediately reject revoked devices.

## 5. Bad Deployment Rollback (Zero-Downtime)

```bash
vercel ls
vercel rollback <previous-ready-deployment-url>
```
Verify recovery with:
```bash
node scripts/security-check.mjs https://scoretracker-lyart.vercel.app
```

## 6. Database Backup & Restore Verification

Automated daily backups run via [supabase-backup.yml](../.github/workflows/supabase-backup.yml) (`02:00 UTC`).
Both `SUPABASE_DB_URL` and `BACKUP_PASSPHRASE` are mandatory when backups are enabled; runs **fail closed** if `BACKUP_PASSPHRASE` is missing (no unencrypted dumps are ever retained or uploaded), and credentials are passed via libpq environment variables inside a locked temp directory instead of CLI arguments.
Configure GitHub Repository Secrets:
- `SUPABASE_DB_URL`: Direct PostgreSQL connection string (`postgres://...`)
- `BACKUP_PASSPHRASE`: Strong passphrase for `AES-256-CBC` (`PBKDF2`, 200,000 iterations)

Decrypt and inspect/restore a downloaded backup artifact:
```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
  -in backup-YYYYMMDD-HHMMSSZ.dump.enc \
  -out restored.dump
pg_restore --list restored.dump
# Target a staging/recovery database before touching production:
pg_restore --clean --if-exists --no-owner --no-acl -d "$TARGET_DB_URL" restored.dump
```

## 7. Staged Vercel WAF Rules (Recommended)

Stage and inspect in log mode before enforcing:
```bash
vercel firewall rules add "Block exploit probes" \
  --condition '{"type":"path","op":"inc","value":["/wp-admin","/.env","/.git","/phpmyadmin"]}' \
  --action log --yes

vercel firewall rules add "Rate limit auth and recovery APIs" \
  --condition '{"type":"path","op":"inc","value":["/api/admin/login","/api/recover","/api/sync/redeem","/api/session/init"]}' \
  --action rate_limit --rate-limit-window 60 --rate-limit-requests 60 --rate-limit-keys ip --rate-limit-action log --yes

vercel firewall diff
# Review dashboard logs, then switch to preview/deny and run:
# vercel firewall publish --yes
```

## 8. Post-Migration Lockdown Checklist

- Once `/admin` shows **0 Unclaimed Legacy devices**, set `ALLOW_LEGACY_CLAIM=false` in Vercel.
- Once active device cookies have refreshed `sv` claims, set `REQUIRE_COOKIE_SV=1` in Vercel.
- Run `supabase/migrations/20261213_audit_retention_and_indexes.sql` and `supabase/migrations/20261216_atomic_rpcs_and_hardening.sql` (plus `20261217_indexes_concurrently.sql` non-transactionally) in Supabase SQL Editor and schedule periodic cleanup:
  ```sql
  SELECT * FROM public.prune_operational_tables(90);
  ```

## 9. CSP Violation & Desktop Electron Triage

- **CSP Reports (`/api/csp-report`)**: Violations emit structured JSON logs with event `csp_violation` (`violatedDirective`, `effectiveDirective`, `blockedUri`). Check Vercel runtime logs for repeated third-party script or frame injection attempts (`statusCode`, `ipTag`).
- **Desktop Electron Builds (`electron/`)**: Packaged installers enforce `@electron/fuses` (`RunAsNode=false`, `EnableCookieEncryption=true`, `EnableEmbeddedAsarIntegrityValidation=true`, `OnlyLoadAppFromAsar=true`), disable DevTools (`devTools: false`, null app menu), deny web permissions by default, and prompt users via OS dialog before opening external `https://` links.
