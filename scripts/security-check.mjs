#!/usr/bin/env node
/**
 * Live/preview security header, health, and auth-gate smoke verification.
 * Usage: node scripts/security-check.mjs https://scoretracker-lyart.vercel.app
 */

const baseUrl = (process.argv[2] || "https://scoretracker-lyart.vercel.app").replace(/\/+$/, "");

function assert(cond, msg) {
  if (!cond) {
    throw new Error(msg);
  }
}

function getDirective(csp, name) {
  return (
    String(csp || "")
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.toLowerCase().startsWith(name.toLowerCase())) || ""
  );
}

function assertStrictPageCsp(csp, pathLabel) {
  assert(Boolean(csp), `Missing CSP header on ${pathLabel}`);
  const scriptSrc = getDirective(csp, "script-src");
  assert(Boolean(scriptSrc), `Missing script-src directive in CSP on ${pathLabel}`);
  assert(
    !scriptSrc.includes("'unsafe-inline'"),
    `script-src must not allow 'unsafe-inline' on ${pathLabel}: ${scriptSrc}`
  );
  assert(
    scriptSrc.includes("'strict-dynamic'"),
    `Expected 'strict-dynamic' in script-src on ${pathLabel}: ${scriptSrc}`
  );
  const nonceMatch = scriptSrc.match(/'nonce-([A-Za-z0-9+/=_-]+)'/);
  assert(nonceMatch && nonceMatch[1].length >= 16, `Expected valid nonce in script-src on ${pathLabel}`);
  return nonceMatch[1];
}

async function main() {
  console.log(`Checking security posture for ${baseUrl}...`);

  // 1. Root page security headers
  const rootRes = await fetch(`${baseUrl}/`, { redirect: "manual" });
  assert(rootRes.status === 200, `Expected 200 on /, got ${rootRes.status}`);
  assert(
    rootRes.headers.get("strict-transport-security")?.includes("max-age="),
    "Missing HSTS header on /"
  );
  const rootCsp1 = rootRes.headers.get("content-security-policy");
  const nonce1 = assertStrictPageCsp(rootCsp1, "/");
  const rootRes2 = await fetch(`${baseUrl}/`, { redirect: "manual" });
  assert(rootRes2.status === 200, `Expected 200 on second /, got ${rootRes2.status}`);
  const nonce2 = assertStrictPageCsp(rootRes2.headers.get("content-security-policy"), "/ (2nd request)");
  assert(nonce1 !== nonce2, "CSP nonce must rotate per request (not static/cached)");
  assert(
    rootRes.headers.get("x-frame-options")?.toUpperCase() === "DENY",
    "Expected X-Frame-Options: DENY"
  );
  assert(
    rootRes.headers.get("x-content-type-options")?.toLowerCase() === "nosniff",
    "Expected X-Content-Type-Options: nosniff"
  );
  assert(
    rootRes.headers.get("referrer-policy") === "strict-origin-when-cross-origin",
    "Unexpected Referrer-Policy"
  );
  assert(
    rootRes.headers.get("reporting-endpoints")?.includes("/api/csp-report"),
    "Missing Reporting-Endpoints header on /"
  );
  assert(
    rootRes.headers.get("cross-origin-opener-policy") === "same-origin",
    "Expected Cross-Origin-Opener-Policy: same-origin on /"
  );
  assert(
    rootRes.headers.get("cross-origin-resource-policy") === "same-origin",
    "Expected Cross-Origin-Resource-Policy: same-origin on /"
  );
  assert(!rootRes.headers.get("x-powered-by"), "x-powered-by header must be disabled");
  const rootHtml = await rootRes.text();
  assert(
    !rootHtml.includes("x-device-secret"),
    "Initial / HTML prefetch script must not send x-device-secret header"
  );

  // 1b. Sensitive routes must never be publicly cached or indexed
  for (const sensitivePath of ["/admin", "/recover"]) {
    const res = await fetch(`${baseUrl}${sensitivePath}`, { redirect: "manual" });
    assert(res.status === 200, `Expected 200 on ${sensitivePath}, got ${res.status}`);
    const cc = res.headers.get("cache-control") ?? "";
    assert(
      cc.includes("no-store") && cc.includes("private"),
      `Expected private no-store Cache-Control on ${sensitivePath}, got "${cc}"`
    );
    assert(
      res.headers.get("x-robots-tag")?.includes("noindex"),
      `Expected X-Robots-Tag noindex on ${sensitivePath}`
    );
    assert(
      res.headers.get("cross-origin-resource-policy") === "same-origin",
      `Expected Cross-Origin-Resource-Policy: same-origin on ${sensitivePath}`
    );
    assertStrictPageCsp(res.headers.get("content-security-policy"), sensitivePath);
  }

  // 1c. Service Worker headers must disallow HTTP caching
  const swRes = await fetch(`${baseUrl}/sw.js`, { redirect: "manual" });
  assert(swRes.status === 200, `Expected 200 on /sw.js, got ${swRes.status}`);
  assert(
    swRes.headers.get("cache-control")?.includes("no-store"),
    "Expected no-store Cache-Control on /sw.js"
  );
  assert(
    swRes.headers.get("service-worker-allowed") === "/",
    "Expected Service-Worker-Allowed: / on /sw.js"
  );
  const swCsp = swRes.headers.get("content-security-policy") ?? "";
  assert(
    swCsp.includes("script-src 'self'") && !swCsp.includes("'unsafe-inline'"),
    `Expected strict script-src CSP on /sw.js, got "${swCsp}"`
  );

  // 2. Health endpoint
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert(healthRes.status === 200, `Expected 200 on /api/health, got ${healthRes.status}`);
  const healthJson = await healthRes.json();
  assert(healthJson?.ok === true, "Health check returned ok !== true");
  assert(
    healthRes.headers.get("cache-control")?.includes("no-store"),
    "Expected no-store on /api/health"
  );
  const apiCsp = healthRes.headers.get("content-security-policy") ?? "";
  assert(
    apiCsp.includes("default-src 'none'") && !apiCsp.includes("'unsafe-inline'"),
    `Expected strict API CSP on /api/health, got "${apiCsp}"`
  );

  // 3. Unauthenticated admin access must fail closed (401)
  const adminOverviewRes = await fetch(`${baseUrl}/api/admin/overview`);
  assert(
    adminOverviewRes.status === 401,
    `Expected 401 on unauthenticated /api/admin/overview, got ${adminOverviewRes.status}`
  );

  // 4. Cross-origin mutation must be blocked (403)
  const csrfRes = await fetch(`${baseUrl}/api/session/init`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://evil.example.com",
    },
    body: JSON.stringify({}),
  });
  assert(csrfRes.status === 403, `Expected 403 on cross-origin POST, got ${csrfRes.status}`);

  // 4b. Strict same-origin check rejects admin login without Origin/Referer/Sec-Fetch-Site (403)
  const adminStrictRes = await fetch(`${baseUrl}/api/admin/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ password: "not-used-must-fail-origin-first" }),
  });
  assert(
    adminStrictRes.status === 403,
    `Expected 403 on originless POST /api/admin/login, got ${adminStrictRes.status}`
  );

  // 4c. Session reset clears session cookies with empty JSON body + valid Origin
  const resetRes = await fetch(`${baseUrl}/api/session/reset`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
    },
    body: "{}",
  });
  assert(resetRes.status === 200, `Expected 200 on POST /api/session/reset, got ${resetRes.status}`);
  const resetSetCookies =
    typeof resetRes.headers.getSetCookie === "function"
      ? resetRes.headers.getSetCookie().join("; ")
      : resetRes.headers.get("set-cookie") ?? "";
  assert(
    resetSetCookies.includes("Max-Age=0") || resetSetCookies.includes("1970"),
    `Expected expired Set-Cookie on /api/session/reset, got "${resetSetCookies}"`
  );

  // 5. Form-encoded CSRF attempt must be rejected (415 or 403)
  const formRes = await fetch(`${baseUrl}/api/recover`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Origin: baseUrl,
    },
    body: "mode=key&recoveryKey=MBA-AAAA-BBBB-CCCC-DDDD",
  });
  assert(formRes.status === 415, `Expected 415 on form-encoded POST, got ${formRes.status}`);

  // 5b. Optional Google OAuth routes must fail closed when disabled/unauthenticated
  const gStartRes = await fetch(`${baseUrl}/api/auth/google/start`, {
    redirect: "manual",
    headers: { "Sec-Fetch-Site": "cross-site" },
  });
  assert(
    [302, 403, 503].includes(gStartRes.status),
    `Expected 302/403/503 on cross-site GET /api/auth/google/start, got ${gStartRes.status}`
  );
  for (const gPost of [
    "/api/auth/google/complete",
    "/api/auth/google/preview",
    "/api/auth/google/resolve",
    "/api/auth/google/unlink",
    "/api/devices/revoke-others",
  ]) {
    const res = await fetch(`${baseUrl}${gPost}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example.com",
      },
      body: JSON.stringify({}),
    });
    assert(res.status === 403, `Expected 403 on cross-origin POST ${gPost}, got ${res.status}`);
  }
  const gStartSameSite = await fetch(`${baseUrl}/api/auth/google/start`, {
    redirect: "manual",
    headers: { "Sec-Fetch-Site": "same-site" },
  });
  assert(
    [302, 403, 503].includes(gStartSameSite.status),
    `Expected 302/403/503 on same-site GET /api/auth/google/start, got ${gStartSameSite.status}`
  );
  const devicesRes = await fetch(`${baseUrl}/api/devices`);
  assert(
    devicesRes.status === 401,
    `Expected 401 on unauthenticated GET /api/devices, got ${devicesRes.status}`
  );
  const completeNoCookieRes = await fetch(`${baseUrl}/api/auth/google/complete`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
    },
    body: "{}",
  });
  assert(
    [400, 401, 503].includes(completeNoCookieRes.status),
    `Expected 400/401/503 on /api/auth/google/complete without mba_oauth_done cookie, got ${completeNoCookieRes.status}`
  );

  // 6. security.txt present
  const secTxtRes = await fetch(`${baseUrl}/.well-known/security.txt`);
  assert(secTxtRes.status === 200, `Expected 200 on security.txt, got ${secTxtRes.status}`);

  console.log("All security smoke checks passed.");
}

main().catch((err) => {
  console.error("Security check failed:", err.message);
  process.exit(1);
});
