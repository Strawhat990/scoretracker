import type { Metadata } from "next";
import SupportClient from "@/components/SupportClient";

// Dynamic shell for per-request CSP nonce
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Support — MBA Grade Tracker",
  description:
    "Report a bug, request sync or account recovery help, ask grading questions, or suggest new features for MBA Grade Tracker.",
  alternates: {
    canonical: "/support",
  },
};

export default function SupportPage() {
  return <SupportClient />;
}
