import DashboardClient from "@/components/DashboardClient";
import { getStaticSubjects } from "@/lib/server/subjectsCache";

// ISR-cached static curriculum shell (contains zero user PII or session state)
export const revalidate = 3600;

export default async function DashboardPage() {
  const initialSubjects = await getStaticSubjects();
  return <DashboardClient initialSubjects={initialSubjects} />;
}
