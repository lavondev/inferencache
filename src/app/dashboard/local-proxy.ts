// The local Inferencache proxy that the site's /dashboard reads. While developing it is the proxy's default address;
// the deployed site has no local proxy, so there it is off unless INFERENCACHE_PROXY_URL names one.
function parseProxyUrl(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export const localProxyUrl: string | null =
  parseProxyUrl(process.env.INFERENCACHE_PROXY_URL) ??
  (process.env.NODE_ENV !== "production" && !process.env.INFERENCACHE_PROXY_URL ? "http://127.0.0.1:8787" : null);
