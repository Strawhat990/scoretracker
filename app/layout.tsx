import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import { Inter, Source_Serif_4, IBM_Plex_Mono, Figtree } from "next/font/google";
import SwRegister from "@/components/SwRegister";
import WebVitalsReporter from "@/components/WebVitalsReporter";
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

const figtree = Figtree({
  weight: ["400", "500", "600", "700", "800", "900"],
  subsets: ["latin"],
  variable: "--font-figtree",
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

export const viewport: Viewport = {
  themeColor: "#232227",
  colorScheme: "dark",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Opt into dynamic rendering so Next.js reads the middleware Content-Security-Policy
  // header and attaches its per-request nonce to internal script tags.
  await headers();

  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${mono.variable} ${figtree.variable}`}>
      <body>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-lg focus:bg-[#3B48F6] focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white focus:shadow-lg"
        >
          Skip to main content
        </a>
        <SwRegister />
        <WebVitalsReporter />
        {children}
        <BottomPillNav />
      </body>
    </html>
  );
}
