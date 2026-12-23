import Link from "next/link";
import { GITHUB_URL, NPM_URL } from "@/lib/links";
import { Logo } from "./Logo";

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-rule">
      <div className="mx-auto w-full max-w-6xl px-5 py-14 sm:px-8 sm:py-16">
        <div className="grid gap-10 md:grid-cols-[1.5fr_repeat(3,1fr)]">
          <div className="max-w-xs">
            <Logo />
            <p className="mt-3 text-[14px] leading-relaxed text-muted">
              Zero-dependency, read-only local forensics for Claude Code, Codex, and Antigravity.
              Inspect disk logs without hooks, proxies, or uploads.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Link
                href="/#quickstart"
                className="btn-primary h-9 px-4 text-[13.5px]"
              >
                Run via npx
              </Link>
              <Link
                href="/docs"
                className="btn-quiet h-9 px-4 text-[13.5px]"
              >
                Read docs
              </Link>
            </div>
          </div>

          <div>
            <h3 className="text-[13px] font-medium text-faint">Product</h3>
            <ul className="mt-3 space-y-2 text-[14px] text-muted">
              <li>
                <Link href="/features" className="transition-colors hover:text-ink">
                  Features
                </Link>
              </li>
              <li>
                <Link href="/docs" className="transition-colors hover:text-ink">
                  Docs
                </Link>
              </li>
              <li>
                <Link href="/benchmarks" className="transition-colors hover:text-ink">
                  Benchmarks
                </Link>
              </li>
              <li>
                <Link href="/changelog" className="transition-colors hover:text-ink">
                  Changelog
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-[13px] font-medium text-faint">Guides</h3>
            <ul className="mt-3 space-y-2 text-[14px] text-muted">
              <li>
                <Link href="/docs/diagnostics" className="transition-colors hover:text-ink">
                  Local Diagnostics
                </Link>
              </li>
              <li>
                <Link href="/docs/cli" className="transition-colors hover:text-ink">
                  CLI Reference
                </Link>
              </li>
              <li>
                <Link href="/docs/faq" className="transition-colors hover:text-ink">
                  FAQ
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-[13px] font-medium text-faint">Project</h3>
            <ul className="mt-3 space-y-2 text-[14px] text-muted">
              <li>
                <a
                  href={GITHUB_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-colors hover:text-ink"
                >
                  GitHub
                </a>
              </li>
              <li>
                <Link href="/docs/privacy" className="transition-colors hover:text-ink">
                  Privacy &amp; Security
                </Link>
              </li>
              <li>
                <a
                  href={`${GITHUB_URL}/blob/main/LICENSE`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-colors hover:text-ink"
                >
                  Apache-2.0 License
                </a>
              </li>
              <li>
                <a
                  href={NPM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="transition-colors hover:text-ink"
                >
                  npm package
                </a>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col justify-between gap-3 border-t border-rule pt-6 text-[13px] text-faint sm:flex-row sm:items-center">
          <p>Inferencache · v0.3.4 · Apache-2.0 · Node &gt;= 20</p>
          <div className="flex items-center gap-5">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-ink"
            >
              GitHub
            </a>
            <Link href="/docs/privacy" className="transition-colors hover:text-ink">
              Privacy
            </Link>
            <Link href="/changelog" className="transition-colors hover:text-ink">
              Releases
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
