# Real provider exports (anonymized)

Downloaded from real Anthropic and OpenAI accounts on Dec 1, 2026. IDs are replaced one to one across all files (`key_anon0001` and so on), so usage and cost files still join. Token counts, amounts, dates and formatting are exactly as the providers wrote them. Do not "clean up" these files: their quirks are the point.

| File | Provider export | Rows |
| --- | --- | --- |
| `claude_api_tokens_2026_11_02_to_2026_12_01.csv` | Anthropic Console → API usage → download | header only (no usage that month) |
| `claude_api_cost_2026_11_02_to_2026_12_01.csv` | Anthropic Console → Cost → download | header only |
| `claude_code_team_2026_11_02_to_2026_12_01.csv` | Anthropic Console → Claude Code usage → download | header only |
| `openai_completions_usage_2026-11-01_2026-12-01.csv` | OpenAI Usage → Export → Activity (Responses and Chat Completions), grouped by project, user, key, model, batch, service tier, 1 day | 31 day buckets, 11 with usage |
| `openai_cost_2026-11-01_2026-12-01.csv` | OpenAI Usage → Export → Cost, no grouping | 31 day buckets, 8 with spend |
| `openai_cost_by_line_item_2026-11-01_2026-12-01.csv` | OpenAI Usage → Export → Cost, grouped by line item, project, API key | 36 line items |

The original file names had no `openai_` prefix, and the line-item file was `cost_2026-11-01_2026-12-01 (1).csv`. Detection must use headers, never file names, except to read the period.

## Ground truth these files must reproduce

These were checked by hand on Dec 1, 2026. Golden tests must assert them.

- **Period:** both OpenAI files cover 2026-11-01 to 2026-12-01, which is 31 daily buckets. Empty days are rows with only the four time columns filled. The prototype engine wrongly said "13 days."
- **Daily reconciliation:** list-price cost from the activity file equals `amount_value` in the ungrouped cost file to 8 decimal places on 2026-11-07, -08, -09, -13, -16, -17 and -18. On 2026-11-19 billed is $0.98945460, and models other than `gpt-image-1.5` account for $0.14165760. The $0.84779700 gap is `gpt-image-1.5`.
- **Line-item join:** all 36 line items match the activity file's token counts exactly, joined on (day, api_key_id, model snapshot, modality, class). Image-model rows split as text/image × input/cached input/output.
- **Billed rates** (amount ÷ quantity, per million tokens): gpt-4.1-mini 0.4 in / 1.6 out; gpt-4o-mini 0.15 / 0.6; gpt-5-mini 0.25 / 2; gpt-5.4-mini 0.75 / 0.075 cached / 4.5; gpt-image-1.5 text 5 in / 10 out, image 8 in / 32 out. All equal list price.
- **Month total billed:** $1.22377 (sum of the ungrouped cost file). `gpt-image-1.5` is 69% of it.
- **Formats:** `0E-6176` means zero; counts are written as decimals (`16.0`); `batch` is `False`; `service_tier` is `default`; the ISO date column mixes `…T00:00:00` and `…T00:00:00+00:00` inside one file.
- **Project names:** `Default project` and `Project B` (anonymized) appear only in the line-item cost file.
- **Anthropic files:** a header-only file is a valid export meaning "no usage between the dates in the file name," not an error.
