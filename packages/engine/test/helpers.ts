import { readFileSync } from "node:fs";
import { join } from "node:path";
import { audit, type AuditOptions, ingest, type IngestOptions, type UploadedFile } from "../src";
import type { Dataset } from "../src/model/types";
import type { Report } from "../src/report/schema";

export const ROOT = join(__dirname, "../../..");
export const REAL = join(ROOT, "fixtures/real");
export const ADVERSARIAL = join(ROOT, "fixtures/adversarial");

export const REAL_FILES = {
  anthropicUsage: "claude_api_tokens_2026_11_02_to_2026_12_01.csv",
  anthropicCost: "claude_api_cost_2026_11_02_to_2026_12_01.csv",
  claudeCodeTeam: "claude_code_team_2026_11_02_to_2026_12_01.csv",
  openaiActivity: "openai_completions_usage_2026-11-01_2026-12-01.csv",
  openaiCost: "openai_cost_2026-11-01_2026-12-01.csv",
  openaiLineItems: "openai_cost_by_line_item_2026-11-01_2026-12-01.csv",
} as const;

export function real(name: string, as = name): UploadedFile {
  return { name: as, bytes: new Uint8Array(readFileSync(join(REAL, name))) };
}

export function adversarial(name: string, as = name): UploadedFile {
  return { name: as, bytes: new Uint8Array(readFileSync(join(ADVERSARIAL, name))) };
}

export function text(name: string, content: string): UploadedFile {
  const bytes = new Uint8Array(Buffer.from(content, "utf8"));
  return { name, bytes };
}

export function datasetOf(files: UploadedFile[], opts: IngestOptions = {}): Dataset {
  const r = ingest(files, opts);
  if (!r.ok) throw new Error(`ingest failed: ${r.problems.map((p) => p.message).join("; ")}`);
  return r.dataset;
}

export function run(files: UploadedFile[], opts: AuditOptions & IngestOptions = {}): { dataset: Dataset; report: Report } {
  const dataset = datasetOf(files, opts);
  return { dataset, report: audit(dataset, opts) };
}

export const ANTHROPIC_USAGE_HEADER =
  "usage_date_utc,model_version,api_key,workspace,usage_type,context_window,usage_input_tokens_no_cache,usage_input_tokens_cache_write_5m,usage_input_tokens_cache_write_1h,usage_input_tokens_cache_read,usage_output_tokens,web_search_count,inference_geo,speed";
export const ANTHROPIC_COST_HEADER = "usage_date_utc,model,usage_type,context_window,token_type,cost_usd,cost_type,inference_geo,speed";

export type AnthropicRow = {
  date: string;
  model: string;
  key?: string;
  workspace?: string;
  tier?: string;
  cw?: string;
  uncached?: number;
  w5?: number;
  w1?: number;
  read?: number;
  output?: number;
  searches?: number;
  geo?: string;
  speed?: string;
};

export function anthropicUsageCsv(rows: AnthropicRow[]): string {
  return [
    ANTHROPIC_USAGE_HEADER,
    ...rows.map((r) =>
      [
        r.date,
        r.model,
        r.key ?? "",
        r.workspace ?? "Default",
        r.tier ?? "standard",
        r.cw ?? "0-200k",
        r.uncached ?? 0,
        r.w5 ?? 0,
        r.w1 ?? 0,
        r.read ?? 0,
        r.output ?? 0,
        r.searches ?? 0,
        r.geo ?? "global",
        r.speed ?? "standard",
      ].join(","),
    ),
  ].join("\n") + "\n";
}

export function septemberDays(n = 30): string[] {
  return Array.from({ length: n }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`);
}

/** Every card id and its rounded range, for comparing reports. */
export function cardSummary(report: Report) {
  return {
    answer: report.answer,
    savings: report.savings.map((c) => [c.id, c.lowUsd, c.highUsd]),
    opportunities: report.opportunities.map((c) => [c.id, c.lowUsd, c.highUsd]),
    questions: report.questions.map((q) => [q.id, q.lowUsd, q.highUsd]),
    spend: Math.round(report.spend.monthlyUsd * 1e6) / 1e6,
  };
}
