import type { Metadata } from "next";
import { Inter, Source_Serif_4, IBM_Plex_Mono } from "next/font/google";
import SwRegister from "@/components/SwRegister";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const serif = Source_Serif_4({
  subsets: ["latin"],
  variable: "--font-serif",
  display: "swap",
});

const mono = IBM_Plex_Mono({
  weight: ["400", "500", "600"],
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

const siteUrl =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL
    ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
    : process.env.NODE_ENV === "production"
    ? "https://scoretracker-lyart.vercel.app"
    : "http://localhost:3000");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "MBA Grade Tracker — CIA, End Sem & Analytics",
  description:
    "Track your MBA marks across CIAs, class participation, and end semester exams. Live grade calculation, subject-wise analytics, and cross-device sync.",
  openGraph: {
    title: "MBA Grade Tracker — CIA, End Sem & Analytics",
    description:
      "Track your MBA marks across CIAs, class participation, and end semester exams. Live grade calculation, subject-wise analytics, and cross-device sync.",
    siteName: "MBA Grade Tracker",
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${mono.variable}`}>
      <body>
        <SwRegister />
        {children}
      </body>
    </html>
  );
}
