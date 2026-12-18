import type { MetadataRoute } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://inferencache.com";

export default function sitemap(): MetadataRoute.Sitemap {
  const routes = [
    { path: "/", priority: 1.0, changeFrequency: "weekly" as const },
    { path: "/features", priority: 0.95, changeFrequency: "weekly" as const },
    { path: "/docs", priority: 0.9, changeFrequency: "weekly" as const },
    { path: "/docs/diagnostics", priority: 0.9, changeFrequency: "weekly" as const },
    { path: "/docs/cli", priority: 0.85, changeFrequency: "weekly" as const },
    { path: "/docs/privacy", priority: 0.85, changeFrequency: "monthly" as const },
    { path: "/docs/faq", priority: 0.85, changeFrequency: "monthly" as const },
    { path: "/changelog", priority: 0.85, changeFrequency: "weekly" as const },
    { path: "/benchmarks", priority: 0.9, changeFrequency: "monthly" as const },
  ];

  return routes.map((r) => ({
    url: `${SITE_URL}${r.path === "/" ? "" : r.path}`,
    changeFrequency: r.changeFrequency,
    priority: r.priority,
  }));
}
