import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import { Geist_Mono, Instrument_Sans } from "next/font/google";
import "./globals.css";

const instrumentSans = Instrument_Sans({
  variable: "--font-instrument",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://inferencache.com";
const SITE_TITLE = "Inferencache — Local Coding-Agent Forensics";
const SITE_DESCRIPTION =
  "Zero-dependency, read-only local forensics for Claude Code, Codex, and Antigravity transcripts. Diagnose 5m/1h TTL cache breaks, unused MCP schemas, jumbo payloads, and retry spirals with zero hooks or proxy.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_TITLE,
    template: "%s · Inferencache",
  },
  description: SITE_DESCRIPTION,
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: "/",
    siteName: "Inferencache",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

const THEME_BOOTSTRAP = `(function(){try{var k="inferencache.theme";var s=localStorage.getItem(k);var t=(s==="light"||s==="dark")?s:"dark";var el=document.documentElement;el.setAttribute("data-theme",t);el.classList.toggle("dark",t==="dark");el.classList.toggle("light",t==="light");el.style.colorScheme=t;}catch(e){var el=document.documentElement;el.setAttribute("data-theme","dark");el.classList.add("dark");el.style.colorScheme="dark";}})();`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-theme="dark"
      suppressHydrationWarning
      className={`${instrumentSans.variable} ${geistMono.variable} dark h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP }} />
      </head>
      <body className="flex min-h-svh flex-col bg-paper text-ink selection:bg-accent/25">
        {children}
        <Analytics />
      </body>
    </html>
  );
}
