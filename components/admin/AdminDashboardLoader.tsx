"use client";

import dynamic from "next/dynamic";
import { AdminSkeleton } from "@/components/PageSkeletons";

const AdminDashboard = dynamic(() => import("@/components/admin/AdminDashboard"), {
  ssr: false,
  loading: () => <AdminSkeleton />,
});

export default function AdminDashboardLoader({ username }: { username: string }) {
  return <AdminDashboard username={username} />;
}
