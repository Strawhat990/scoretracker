#!/usr/bin/env node
/**
 * CI dependency vulnerability gate.
 * - Fails on any high/critical production dependency vulnerability outside the
 *   explicitly tracked Next.js 14.2.x / nested postcss baseline waiver.
 * - Fails on any new critical advisory in `electron` / `electron-builder` desktop packaging deps.
 */
import { execSync } from "child_process";

const PROD_WAIVED_PACKAGES = new Set(["next", "postcss"]);
const ELECTRON_CRITICAL_PACKAGES = new Set(["electron", "electron-builder", "@electron/fuses"]);

function runAuditJson(args) {
  try {
    const out = execSync(`npm audit --json ${args}`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(out);
  } catch (err) {
    if (err && typeof err.stdout === "string" && err.stdout.trim()) {
      return JSON.parse(err.stdout);
    }
    throw err;
  }
}

function summarizeVia(via) {
  if (!Array.isArray(via)) return "";
  return via
    .map((entry) => (typeof entry === "string" ? entry : entry?.title || entry?.name || "advisory"))
    .slice(0, 3)
    .join("; ");
}

function main() {
  const prodReport = runAuditJson("--omit=dev --audit-level=high");
  const prodVulns = Object.entries(prodReport.vulnerabilities ?? {});

  const unexpectedProd = [];
  const waivedProd = [];

  for (const [pkg, info] of prodVulns) {
    const sev = String(info?.severity || "").toLowerCase();
    if (sev !== "high" && sev !== "critical") continue;
    if (PROD_WAIVED_PACKAGES.has(pkg)) {
      waivedProd.push({ pkg, sev, via: summarizeVia(info?.via) });
    } else {
      unexpectedProd.push({ pkg, sev, via: summarizeVia(info?.via) });
    }
  }

  const fullReport = runAuditJson("--audit-level=critical");
  const unexpectedElectron = [];
  for (const [pkg, info] of Object.entries(fullReport.vulnerabilities ?? {})) {
    const sev = String(info?.severity || "").toLowerCase();
    if (sev === "critical" && ELECTRON_CRITICAL_PACKAGES.has(pkg)) {
      unexpectedElectron.push({ pkg, sev, via: summarizeVia(info?.via) });
    }
  }

  console.log(`Waived Next.js 14.2.x baseline advisories (${waivedProd.length}):`);
  for (const item of waivedProd) {
    console.log(`  - ${item.pkg} [${item.sev}]: ${item.via}`);
  }

  const failures = [...unexpectedProd, ...unexpectedElectron];
  if (failures.length > 0) {
    console.error("\nUnwaived high/critical advisories detected:");
    for (const item of failures) {
      console.error(`  - ${item.pkg} [${item.sev}]: ${item.via}`);
    }
    process.exit(1);
  }

  console.log("\nDependency audit gate passed (0 unwaived production high/critical or Electron critical advisories).");
}

main();
