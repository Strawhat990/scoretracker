import type { Metadata } from "next";
import AdminLogin from "@/components/admin/AdminLogin";
import AdminDashboardLoader from "@/components/admin/AdminDashboardLoader";
import { getAdminSessionFromCookiesAsync } from "@/lib/server/adminAuth";
import { getAdminEnv } from "@/lib/server/env";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Admin Console — MBA Grade Tracker",
  alternates: {
    canonical: "/admin",
  },
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AdminPage() {
  const session = await getAdminSessionFromCookiesAsync();

  if (!session) {
    return <AdminLogin configured={Boolean(getAdminEnv())} />;
  }

  return <AdminDashboardLoader username={session.username} />;
}
