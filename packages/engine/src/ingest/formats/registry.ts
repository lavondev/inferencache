// The format registry (section 4.3). Exactly one adapter must match a file's headers; if none
// does, or more than one does, the user gets the mapping step. Every adapter here is tested
// against at least one real anonymized export in fixtures/real/ (test/registry.test.ts fails
// otherwise), which is what keeps invented formats out.

import type { FormatAdapter } from "./adapter";
import { anthropicClaudeCodeTeam, anthropicConsoleCost, anthropicConsoleUsage } from "./anthropic";
import { openaiActivity, openaiCost } from "./openai";

export const REGISTRY: readonly FormatAdapter[] = [
  anthropicConsoleUsage,
  anthropicConsoleCost,
  anthropicClaudeCodeTeam,
  openaiActivity,
  openaiCost,
];

/** Header cells as a real export writes them: trimmed, BOM removed. Case is kept. */
export function cleanHeader(cells: readonly string[]): string[] {
  return cells.map((c, i) => (i === 0 ? c.replace(/^﻿/, "") : c).trim());
}

export function matchingAdapters(headers: readonly string[], registry: readonly FormatAdapter[] = REGISTRY): FormatAdapter[] {
  const present = new Set(headers);
  return registry.filter((a) => a.required.every((h) => present.has(h)));
}
