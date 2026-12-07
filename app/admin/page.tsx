import type { Metadata } from "next";
import AdminDashboard from "@/components/admin/AdminDashboard";
import AdminLogin from "@/components/admin/AdminLogin";
import { getAdminSessionFromCookies } from "@/lib/server/adminAuth";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Admin Console — MBA Grade Tracker",
  robots: {
    index: false,
    follow: false,
  },
};

export default function AdminPage() {
  const session = getAdminSessionFromCookies();

  if (!session) {
    return <AdminLogin />;
  }

  return <AdminDashboard username={session.username} />;
}
