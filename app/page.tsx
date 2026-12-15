import DashboardClient from "@/components/DashboardClient";
import { getStaticSubjects } from "@/lib/server/subjectsCache";

// Dynamic shell for per-request CSP nonce; curriculum data uses 1h unstable_cache + 5m memory cache
export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const initialSubjects = await getStaticSubjects();
  return <DashboardClient initialSubjects={initialSubjects} />;
}
