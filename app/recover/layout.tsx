import type { Metadata } from "next";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

export const metadata: Metadata = {
  title: "Recover Account — MBA Grade Tracker",
  description:
    "Verify ownership with your Registration No. and Recovery PIN or Backup Recovery Key to restore your MBA Grade Tracker data.",
  alternates: {
    canonical: "/recover",
  },
  robots: {
    index: false,
    follow: false,
  },
};

export default function RecoverLayout({ children }: { children: React.ReactNode }) {
  return children;
}
