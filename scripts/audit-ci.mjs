#!/usr/bin/env node
/**
 * CI dependency vulnerability gate.
 * - Fails on any high/critical production dependency vulnerability.
 */
import { execSync } from "child_process";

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

  for (const [pkg, info] of prodVulns) {
    const sev = String(info?.severity || "").toLowerCase();
    if (sev !== "high" && sev !== "critical") continue;
    unexpectedProd.push({ pkg, sev, via: summarizeVia(info?.via) });
  }

  if (unexpectedProd.length > 0) {
    console.error("\nUnwaived high/critical advisories detected:");
    for (const item of unexpectedProd) {
      console.error(`  - ${item.pkg} [${item.sev}]: ${item.via}`);
    }
    process.exit(1);
  }

  console.log("\nDependency audit gate passed (0 production high/critical advisories).");
}

main();
