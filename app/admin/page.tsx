import type { Metadata } from "next";
import dynamicImport from "next/dynamic";
import AdminLogin from "@/components/admin/AdminLogin";
import { AdminSkeleton } from "@/components/PageSkeletons";
import { getAdminSessionFromCookiesAsync } from "@/lib/server/adminAuth";
import { getAdminEnv } from "@/lib/server/env";

const AdminDashboard = dynamicImport(() => import("@/components/admin/AdminDashboard"), {
  ssr: false,
  loading: () => <AdminSkeleton />,
});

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

  return <AdminDashboard username={session.username} />;
}
