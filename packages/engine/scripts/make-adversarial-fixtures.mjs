// Writes the synthetic adversarial fixtures in fixtures/adversarial/ (section 10, layer 5).
// They are synthetic on purpose: each one reproduces a failure found on Dec 1, 2026, in the
// real Anthropic Console usage layout. Run: node packages/engine/scripts/make-adversarial-fixtures.mjs
//
// Nothing here is copied from real exports.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "../../../fixtures/adversarial");
mkdirSync(out, { recursive: true });

const ANTHROPIC_HEADER =
  "usage_date_utc,model_version,api_key,workspace,usage_type,context_window,usage_input_tokens_no_cache,usage_input_tokens_cache_write_5m,usage_input_tokens_cache_write_1h,usage_input_tokens_cache_read,usage_output_tokens,web_search_count,inference_geo,speed";

const iso = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

function row({ date, model, key, workspace = "Default", tier = "standard", uncached = 0, w5 = 0, w1 = 0, read = 0, output = 0 }) {
  return [date, model, key, workspace, tier, "0-200k", uncached, w5, w1, read, output, 0, "global", "standard"].join(",");
}

function write(name, lines, eol = "\n") {
  writeFileSync(join(out, name), lines.join(eol) + eol);
}

// 1. D/M/Y dates. The prototype read 13/09/2026 as month 13, got NaN, and said "No avoidable spend".
{
  const lines = [ANTHROPIC_HEADER];
  for (let d = 1; d <= 20; d++) {
    lines.push(row({ date: `${d}/09/2026`, model: "claude-opus-4-8", key: "nightly-sync", uncached: 8_000_000, output: 800_000 }));
  }
  write("probe-dmy-dates.csv", lines);
}

// 2. Partly batched: ~89% already on batch. The prototype claimed $610–810; at most ~$90 is real.
{
  const lines = [ANTHROPIC_HEADER];
  for (let d = 1; d <= 30; d++) {
    const date = iso(2026, 9, d);
    lines.push(row({ date, model: "claude-opus-5-5", key: "nightly-enrichment", tier: "batch", uncached: 8_000_000, output: 800_000 }));
    lines.push(row({ date, model: "claude-opus-5-5", key: "nightly-enrichment", tier: "standard", uncached: 1_000_000, output: 100_000 }));
  }
  write("probe-partly-batched.csv", lines);
}

// 3. Coding agent with heavy caching. The prototype told it to use a smaller model and counted it.
{
  const lines = [ANTHROPIC_HEADER];
  for (let d = 1; d <= 30; d++) {
    lines.push(
      row({ date: iso(2026, 9, d), model: "claude-opus-5-5", key: "claude-code-agent", uncached: 2_000_000, read: 60_000_000, w5: 3_000_000, output: 900_000 }),
    );
  }
  write("probe-coding-agent.csv", lines);
}

// 4. Live endpoints whose names contain background words. The prototype flagged them for batch.
{
  const lines = [ANTHROPIC_HEADER];
  const keys = ["job-board-search", "search-index-api", "customer-reports-api", "data-sync-agent"];
  for (let d = 1; d <= 30; d++) {
    for (const key of keys) {
      lines.push(row({ date: iso(2026, 9, d), model: "claude-sonnet-4-6", key, uncached: 5_000_000, output: 500_000 }));
    }
  }
  write("probe-live-endpoints.csv", lines);
}

// 5. Excel in a European locale: BOM, `;` delimiter, decimal commas, grouped thousands with
//    dots, D.M.Y dates and CRLF line endings. Same usage as the partly-batched standard slice.
{
  const lines = [ANTHROPIC_HEADER.replaceAll(",", ";")];
  for (let d = 1; d <= 30; d++) {
    const date = `${String(d).padStart(2, "0")}.09.2026`;
    lines.push(
      [date, "claude-opus-5-5", "nightly-enrichment", "Default", "standard", "0-200k", "1.000.000", "0", "0", "0", "100.000", "0", "global", "standard"].join(";"),
    );
  }
  writeFileSync(join(out, "excel-semicolon-eu.csv"), "﻿" + lines.join("\r\n") + "\r\n");
}

// 6. Truncated download: the last row stops mid-way, with no final line break.
{
  const lines = [ANTHROPIC_HEADER];
  for (let d = 1; d <= 30; d++) {
    lines.push(row({ date: iso(2026, 9, d), model: "claude-sonnet-4-6", key: "support-chat", uncached: 3_000_000, output: 300_000 }));
  }
  const text = lines.join("\n") + "\n" + "2026-10-01,claude-sonnet-4-6,support-chat,Default,stan";
  writeFileSync(join(out, "truncated.csv"), text);
}

// 7. Header only, OpenAI activity layout, with no period in the file name.
writeFileSync(
  join(out, "header-only-openai-activity.csv"),
  "start_time,end_time,start_time_iso,end_time_iso,project_id,num_model_requests,user_id,api_key_id,model,batch,service_tier,input_tokens,output_tokens,input_cached_tokens,input_cache_write_tokens,input_cache_write_30m_tokens,input_cache_write_12h_tokens,input_uncached_tokens,input_text_tokens,output_text_tokens,input_cached_text_tokens,input_audio_tokens,input_cached_audio_tokens,output_audio_tokens,input_image_tokens,input_cached_image_tokens,output_image_tokens,api_source\n",
);

// 8. Impossible dates in every row (month 13): the audit must stop, never report NaN.
{
  const lines = [ANTHROPIC_HEADER];
  for (let d = 1; d <= 5; d++) lines.push(row({ date: `2026-13-${String(d).padStart(2, "0")}`, model: "claude-opus-5-5", key: "etl", uncached: 1_000_000, output: 1 }));
  write("impossible-dates.csv", lines);
}

// 9. Too many bad rows: 3 of 60 rows have negative or fractional token counts (5% > 2%).
{
  const lines = [ANTHROPIC_HEADER];
  for (let d = 1; d <= 30; d++) {
    const date = iso(2026, 9, d);
    lines.push(row({ date, model: "claude-haiku-4-5", key: "tagger", uncached: 1_000_000, output: 10_000 }));
    lines.push(row({ date, model: "claude-haiku-4-5", key: "summarizer", uncached: d <= 3 ? -5 : 2_000_000, output: 20_000 }));
  }
  write("too-many-rejected.csv", lines);
}

// 10. Ambiguous dates: every day is 12 or less and neither reading is a continuous run.
{
  const lines = [ANTHROPIC_HEADER];
  for (const date of ["01/02/2026", "03/04/2026", "05/06/2026"]) {
    lines.push(row({ date, model: "claude-opus-5-5", key: "weekly-digest", uncached: 1_000_000, output: 10_000 }));
  }
  write("ambiguous-dates.csv", lines);
}

console.log(`Wrote fixtures to ${out}`);
