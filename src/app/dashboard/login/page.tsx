import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";
import { getAuthMode, SESSION_COOKIE_NAME, verifySessionToken } from "../auth";
import { LoginForm } from "./LoginForm";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to access the Inferencache dashboard.",
  robots: { index: false, follow: false },
};

async function LoginGate({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; signed_out?: string }>;
}) {
  await connection();
  const headerStore = await headers();
  const mode = getAuthMode(headerStore.get("host"));

  if (mode.state === "locked") {
    notFound();
  }
  if (mode.state === "open") {
    redirect("/dashboard");
  }

  const cookieStore = await cookies();
  const sessionToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (verifySessionToken(sessionToken, mode.password)) {
    redirect("/dashboard");
  }

  const params = await searchParams;
  return (
    <LoginForm
      initialError={params.error === "1"}
      rateLimited={params.error === "rate_limited"}
      signedOut={params.signed_out === "1"}
    />
  );
}

export default function DashboardLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; signed_out?: string }>;
}) {
  return (
    <div className="flex min-h-[100dvh] flex-col bg-paper text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-cta-bg focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-cta-fg"
      >
        Skip to content
      </a>

      <SiteHeader ctaHref="/#quickstart" />

      <main id="main-content" className="flex flex-1 items-center justify-center px-5 py-20 sm:px-9 sm:py-28">
        <div className="w-full max-w-[400px]">
          <h1 className="text-[52px] font-semibold leading-[0.97] tracking-[-0.05em] sm:text-[60px]">Sign in</h1>
          <p className="mt-5 text-[16.5px] leading-relaxed text-pretty text-muted">
            This dashboard is behind a password. You stay signed in on this browser for 7 days.
          </p>

          <Suspense
            fallback={
              <div aria-hidden="true" className="mt-10 space-y-3 pt-[30px]">
                <div className="h-12 w-full rounded-[14px] bg-wash" />
                <div className="h-12 w-full rounded-full bg-wash" />
              </div>
            }
          >
            <LoginGate searchParams={searchParams} />
          </Suspense>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}
