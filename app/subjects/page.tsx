import type { Metadata } from "next";
import SubjectEditorClient from "@/components/SubjectEditorClient";
import { getStaticSubjects } from "@/lib/server/subjectsCache";

// ISR-cached static curriculum shell (contains zero user PII or session state)
export const revalidate = 3600;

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
