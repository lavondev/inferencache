// Whole-word name matching for the batch check (section 7.3). Names are split into words:
// `nightly-enrichment` becomes `nightly`, `enrichment`; camelCase is split too. Words are
// matched exactly, so `job-board-search` doesn't count "job" as background without also
// counting "board" and "search" as interactive.

import { BACKGROUND_WORDS, INTERACTIVE_WORDS } from "./assumptions";

export function nameWords(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+|(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/)
    .filter((w) => w.length > 0);
}

/** Words that say nothing about a job: default workspace and project names, environments. */
const GENERIC = new Set(["default", "project", "projects", "workspace", "main", "prod", "production", "dev", "development", "staging", "test", "testing", "my", "new", "key", "keys", "org", "personal"]);

/** The words of a name that could say what the job does. */
export function meaningfulWords(name: string): string[] {
  return nameWords(name).filter((w) => !GENERIC.has(w) && !/^\d+$/.test(w));
}

export type NameSignal = { background: string[]; interactive: string[] };

export function nameSignal(words: readonly string[]): NameSignal {
  const bg = new Set(BACKGROUND_WORDS.value);
  const live = new Set(INTERACTIVE_WORDS.value);
  return {
    background: [...new Set(words.filter((w) => bg.has(w)))],
    interactive: [...new Set(words.filter((w) => live.has(w)))],
  };
}

/** Looks like a provider id rather than a name a person chose. */
export function isIdLike(value: string): boolean {
  return /^(apikey_|key_|key-|sk-|sk_|proj_|org-)/i.test(value);
}

/** `key_anon0004` → `key …0004`; names stay as they are. */
export function shortId(value: string): string {
  if (!isIdLike(value) || value.length <= 12) return value;
  return `${value.slice(0, value.indexOf("_") + 1 || 4)}…${value.slice(-4)}`;
}
