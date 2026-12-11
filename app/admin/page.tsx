import type { Metadata } from "next";
import dynamicImport from "next/dynamic";
import { getAdminSessionFromCookiesAsync } from "@/lib/server/adminAuth";

const AdminDashboard = dynamicImport(() => import("@/components/admin/AdminDashboard"), {
  ssr: false,
});
const AdminLogin = dynamicImport(() => import("@/components/admin/AdminLogin"));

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
    return <AdminLogin />;
  }

  return <AdminDashboard username={session.username} />;
}
