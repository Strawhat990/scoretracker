import type { Metadata } from "next";
import SubjectEditorClient from "@/components/SubjectEditorClient";
import { getStaticSubjects } from "@/lib/server/subjectsCache";

// Dynamic shell for per-request CSP nonce; curriculum data uses 1h unstable_cache + 5m memory cache
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Subjects & Split-up Editor — MBA Grade Tracker",
  description:
    "Manage trimesters, add custom subjects, customize CIA and end-semester mark split-ups, or archive subjects in your MBA Grade Tracker.",
  alternates: {
    canonical: "/subjects",
  },
};

export default async function SubjectsPage() {
  const initialSubjects = await getStaticSubjects();
  return <SubjectEditorClient initialSubjects={initialSubjects} />;
}
