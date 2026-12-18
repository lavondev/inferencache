import type { MetadataRoute } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://inferencache.com";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/docs", "/docs/", "/benchmarks"],
      disallow: ["/dashboard", "/_inferencache"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
