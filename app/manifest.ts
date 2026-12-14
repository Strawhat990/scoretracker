import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "MBA Grade Tracker",
    short_name: "Grade Tracker",
    description:
      "Track your MBA marks across CIAs, class participation, and end semester exams with live grade calculation and subject-wise analytics.",
    start_url: "/",
    display: "standalone",
    background_color: "#161618",
    theme_color: "#161618",
    icons: [
      {
        src: "/icon.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/apple-icon.png",
        sizes: "180x180",
        type: "image/png",
        purpose: "any",
      },
    ],
  };
}
