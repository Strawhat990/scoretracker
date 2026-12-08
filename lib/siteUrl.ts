const DEFAULT_PROD_URL = "https://scoretracker-lyart.vercel.app";

/** Returns the canonical origin URL for metadata, robots.txt, and sitemap.xml. */
export function getSiteUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_SITE_URL ||
    (process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : process.env.NODE_ENV === "production"
      ? DEFAULT_PROD_URL
      : "http://localhost:3000");

  try {
    return new URL(raw).origin;
  } catch {
    return DEFAULT_PROD_URL;
  }
}
