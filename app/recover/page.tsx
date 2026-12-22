import RecoverClient from "./RecoverClient";
import { isGoogleAuthEnabled } from "@/lib/server/env";

export const dynamic = "force-dynamic";

export default function RecoverPage() {
  return <RecoverClient googleAuthEnabled={isGoogleAuthEnabled()} />;
}
