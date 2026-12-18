export interface PriceChange {
  kind: "added" | "changed" | "skipped";
  id: string;
  provider: string;
  ours?: Record<string, number>;
  theirs: Record<string, number>;
  source: string;
}
export function displayName(id: string): string;
export function syncPrices<M, G>(litellm: unknown, main: M, gemini: G, today: string): { main: M; gemini: G; changes: PriceChange[] };
export function describeChanges(changes: PriceChange[]): string;
