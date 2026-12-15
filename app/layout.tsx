import type { Metadata } from "next";
import { headers } from "next/headers";
import { Inter, Source_Serif_4, IBM_Plex_Mono } from "next/font/google";
import SwRegister from "@/components/SwRegister";
import WebVitalsReporter from "@/components/WebVitalsReporter";
import AppBackdrop from "@/components/AppBackdrop";
import BottomPillNav from "@/components/BottomPillNav";
import { getSiteUrl } from "@/lib/siteUrl";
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
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

const siteUrl = getSiteUrl();

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: "MBA Grade Tracker — CIA, End Sem & Analytics",
  description:
    "Track your MBA marks across CIAs, class participation, and end semester exams. Live grade calculation, subject-wise analytics, and cross-device sync.",
  alternates: {
    canonical: "/",
  },
  robots: {
    index: true,
    follow: true,
  },
  openGraph: {
    type: "website",
    url: "/",
    title: "MBA Grade Tracker — CIA, End Sem & Analytics",
    description:
      "Track your MBA marks across CIAs, class participation, and end semester exams. Live grade calculation, subject-wise analytics, and cross-device sync.",
    siteName: "MBA Grade Tracker",
  },
  twitter: {
    card: "summary_large_image",
    title: "MBA Grade Tracker — CIA, End Sem & Analytics",
    description:
      "Track your MBA marks across CIAs, class participation, and end semester exams. Live grade calculation, subject-wise analytics, and cross-device sync.",
  },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Opt into dynamic rendering so Next.js reads the middleware Content-Security-Policy
  // header and attaches its per-request nonce to internal script tags.
  await headers();

  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${mono.variable}`}>
      <body>
        <SwRegister />
        <WebVitalsReporter />
        <AppBackdrop />
        {children}
        <BottomPillNav />
      </body>
    </html>
  );
}
