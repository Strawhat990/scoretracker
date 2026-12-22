import { headers } from "next/headers";
import DashboardClient from "@/components/DashboardClient";
import { getGoogleAuthMode, isGoogleAuthEnabled } from "@/lib/server/env";
import { getStaticSubjects } from "@/lib/server/subjectsCache";

// Dynamic shell for per-request CSP nonce; curriculum data uses 1h unstable_cache + 5m memory cache
export const dynamic = "force-dynamic";

const EARLY_PREFETCH_SCRIPT = `(() => {
  try {
    if (localStorage.getItem("mba-tracker:pending-session-reset") === "1") return;
    var fbPending = typeof sessionStorage !== "undefined" ? Number(sessionStorage.getItem("mba-tracker:fb-redirect-pending") || "0") : 0;
    if (fbPending > 0 && Date.now() - fbPending <= 600000 && fbPending <= Date.now() + 60000) return;
    if (typeof window !== "undefined" && /(?:^|[?&])auth=/.test(window.location.search || "")) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    var deviceId = localStorage.getItem("mba-tracker:device-id");
    var profileId = localStorage.getItem("mba-tracker:profile-id");
    var secret = localStorage.getItem("mba-tracker:device-secret");
    if (deviceId || profileId) {
      var headers = {};
      if (deviceId && secret) {
        headers["x-device-id"] = deviceId;
        headers["x-device-secret"] = secret;
      }
      window.__MBA_BOOT_PREFETCH__ = {
        mode: "dashboard",
        promise: fetch("/api/dashboard", {
          method: "GET",
          cache: "no-store",
          credentials: "include",
          headers: headers
        }).catch(function () { return null; })
      };
    } else if (typeof navigator === "undefined" || !navigator.webdriver) {
      window.__MBA_BOOT_PREFETCH__ = {
        mode: "init",
        promise: fetch("/api/session/init", {
          method: "POST",
          cache: "no-store",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: '{"includeDashboard":true}'
        }).catch(function () { return null; })
      };
    }
  } catch (e) {}
})();`;

export default async function DashboardPage() {
  const [reqHeaders, initialSubjects] = await Promise.all([
    headers(),
    getStaticSubjects(),
  ]);
  const nonce = reqHeaders.get("x-nonce") ?? undefined;

  return (
    <>
      {nonce && (
        <script nonce={nonce}>{EARLY_PREFETCH_SCRIPT}</script>
      )}
      <DashboardClient
        initialSubjects={initialSubjects}
        initialGoogleAuthEnabled={isGoogleAuthEnabled()}
        initialGoogleAuthProvider={getGoogleAuthMode()}
      />
    </>
  );
}
