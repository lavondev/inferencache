import { DocsMobileNav, DocsPager, DocsSidebarNav } from "@/components/DocsNav";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col text-ink">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-[7px] focus:bg-cta-bg focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-cta-fg"
      >
        Skip to content
      </a>

      <SiteHeader ctaHref="/docs" />

      <div className="mx-auto w-full max-w-[1160px] flex-1 px-5 pt-6 pb-12 sm:px-10 sm:pt-10 sm:pb-16">
        <DocsMobileNav />

        <div className="flex gap-12">
          <DocsSidebarNav />
          <main id="main-content" className="min-w-0 max-w-[780px] flex-1">
            {children}
            <DocsPager />
          </main>
        </div>
      </div>

      <SiteFooter />
    </div>
  );
}
