// Brings our price tables up to date from LiteLLM's community price map: adds models we have no price for, and
// starts a new price period where a model's list price changed. Never deletes or rewrites a past price. The result
// goes to a pull request for a person to check against the official pricing pages, which stay the source.

const OFFICIAL = {
  anthropic: "https://platform.claude.com/docs/en/about-claude/pricing",
  openai: "https://developers.openai.com/api/docs/pricing",
  google: "https://ai.google.dev/gemini-api/docs/pricing",
};

// LiteLLM's provider names for the direct APIs, and the model ids we price for each.
const PROVIDERS = {
  anthropic: { ours: "anthropic", family: /^claude-(fable|mythos|opus|sonnet|haiku)-/ },
  openai: { ours: "openai", family: /^(gpt-[4-9]|o[1-9]|codex-)/ },
  gemini: { ours: "google", family: /^gemini-[2-9]/ },
};

// Our token-class keys and LiteLLM's per-token fields for them.
const FIELDS = {
  "input:text:none:-": "input_cost_per_token",
  "output:text:none:-": "output_cost_per_token",
  "input:text:read:-": "cache_read_input_token_cost",
  "input:text:write:5m": "cache_creation_input_token_cost",
  "input:text:write:1h": "cache_creation_input_token_cost_above_1hr",
};

/** Dated snapshots and moving aliases are priced through their base model. */
const isAlias = (id) => /-\d{4}-\d{2}-\d{2}$|-\d{8}$|-latest$/.test(id);

const round = (n) => Number(n.toPrecision(6));

/** LiteLLM's prices for one entry, per million tokens, or null when it has no input and output price. */
function perMTokOf(entry, provider) {
  const out = {};
  for (const [cls, field] of Object.entries(FIELDS)) {
    if (provider !== "anthropic" && cls.startsWith("input:text:write")) continue; // Only Anthropic bills cache writes.
    const v = entry[field];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[cls] = round(v * 1_000_000);
  }
  return out["input:text:none:-"] > 0 && out["output:text:none:-"] > 0 ? out : null;
}

/** The entry whose id the model id is, or starts with followed by "-": the longest, as the CLI looks prices up. */
function covering(models, id) {
  let best = null;
  for (const m of models) if ((id === m.id || id.startsWith(`${m.id}-`)) && (!best || m.id.length > best.id.length)) best = m;
  return best;
}

/** The period in effect on `today`: periods are in date order, and null means "from release". */
const current = (m, today) => m.prices.filter((p) => p.effectiveFrom === null || p.effectiveFrom <= today).at(-1) ?? m.prices[0];
/** True when a price change is already scheduled; such a model is left for a person to look at. */
const scheduled = (m, today) => m.prices.some((p) => p.effectiveFrom !== null && p.effectiveFrom > today);

/** True when every price both sides list is the same. */
function samePrices(ours, theirs) {
  return Object.keys(theirs).every((cls) => ours[cls] === undefined || Math.abs(ours[cls] - theirs[cls]) <= 1e-9 * Math.max(1, theirs[cls]));
}

/** A name in the style of the table's: "gpt-6.3-astra" → "GPT-6.3 Astra", "claude-opus-5-6" → "Claude Opus 5.6". */
export function displayName(id) {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id);
  if (claude) return `Claude ${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  return id
    .split("-")
    .map((part, i) => (i === 0 && /^(gpt|o\d)/.test(part) ? part.toUpperCase() : /^[a-z]/.test(part) ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ")
    .replace(/^GPT (\S+)/, "GPT-$1");
}

/**
 * Returns updated copies of the two tables and the list of changes. `main` is prices.json (Anthropic and OpenAI),
 * `gemini` is gemini-prices.json. `today` is YYYY-MM-DD.
 */
export function syncPrices(litellm, main, gemini, today) {
  if (typeof litellm !== "object" || litellm === null || Object.keys(litellm).length < 50) {
    throw new Error("LiteLLM's file has too few entries to be the real price map");
  }
  const tables = { main: structuredClone(main), gemini: structuredClone(gemini) };
  const changes = [];
  // LiteLLM files Gemini API models as "gemini/<id>"; Anthropic and OpenAI ones are bare. Base ids go before variants.
  const candidates = Object.entries(litellm)
    .map(([key, entry]) => [entry?.litellm_provider === "gemini" ? key.replace(/^gemini\//, "") : key, entry])
    .sort(([a], [b]) => a.length - b.length || a.localeCompare(b));

  for (const [id, entry] of candidates) {
    const provider = PROVIDERS[entry?.litellm_provider];
    if (!provider || !provider.family.test(id) || isAlias(id) || /[/:]/.test(id)) continue;
    if (entry.mode && !["chat", "responses"].includes(entry.mode)) continue;
    const theirs = perMTokOf(entry, entry.litellm_provider);
    if (!theirs) continue;
    const table = provider.ours === "google" ? tables.gemini : tables.main;
    const match = covering(table.models, id);
    const source = OFFICIAL[provider.ours];

    if (match && match.id === id) {
      const ours = current(match, today).perMTok;
      if (samePrices(ours, theirs)) continue;
      if (scheduled(match, today)) {
        changes.push({ kind: "skipped", id, provider: provider.ours, ours, theirs, source });
        continue;
      }
      // A tenfold jump is far more likely a bad edit upstream than a real price change: report it, don't apply it.
      const wild = Object.keys(theirs).some((cls) => ours[cls] !== undefined && (theirs[cls] >= ours[cls] * 10 || theirs[cls] <= ours[cls] / 10));
      if (wild) {
        changes.push({ kind: "skipped", id, provider: provider.ours, ours, theirs, source });
        continue;
      }
      match.prices.push({ effectiveFrom: today, source, checkedOn: today, perMTok: { ...ours, ...theirs } });
      changes.push({ kind: "changed", id, provider: provider.ours, ours, theirs, source });
      continue;
    }
    // Already priced, the same, through its base model (a "-healthcare" variant at its base model's price).
    if (match && samePrices(current(match, today).perMTok, theirs)) continue;

    const sibling = table.models.find((m) => m.provider === provider.ours && (provider.ours !== "anthropic" || m.tokenizer === "claude-current"));
    const added = {
      id,
      provider: provider.ours,
      name: displayName(id),
      tier: null,
      ...(provider.ours === "google" ? {} : { tokenizer: sibling?.tokenizer ?? (provider.ours === "openai" ? "openai" : "claude-current") }),
      minCacheable: sibling?.minCacheable ?? 1024,
      successor: null,
      smaller: null,
      note: `Added from LiteLLM's price map on ${today}. Check it against ${source}.`,
      prices: [{ effectiveFrom: null, source, checkedOn: today, perMTok: theirs }],
    };
    table.models.push(added);
    changes.push({ kind: "added", id, provider: provider.ours, theirs, source });
  }

  for (const t of Object.values(tables)) if (changes.length > 0) t.version = today;
  return { main: tables.main, gemini: tables.gemini, changes };
}

/** The pull request's description: what changed, and where to check each price. */
export function describeChanges(changes) {
  const fmt = (p) => Object.entries(p).map(([cls, v]) => `${cls.replace(/:text|:-/g, "").replace(/:none/, "")} $${v}`).join(", ");
  const section = (kind, title) => {
    const rows = changes.filter((c) => c.kind === kind);
    if (rows.length === 0) return [];
    return [`### ${title}`, "", ...rows.map((c) => `- \`${c.id}\` (${c.provider}): ${c.ours ? `${fmt(c.ours)} → ` : ""}${fmt(c.theirs)}. [Official prices](${c.source})`), ""];
  };
  return [
    "LiteLLM's price map lists prices our tables don't have. Check each against the official page before merging; LiteLLM is a second opinion, not the source.",
    "",
    ...section("added", "New models"),
    ...section("changed", "Changed prices (a new period from today; past prices stay)"),
    ...section("skipped", "Not applied: a tenfold change, or a price change already scheduled. Check by hand"),
    "Merging updates the site's engine and the CLI's tables. Users get them with the next npm release.",
  ].join("\n");
}
