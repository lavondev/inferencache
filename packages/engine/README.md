# @inferencache/engine

Usage exports in, audit report out. Pure TypeScript with no I/O: the same code runs in a browser worker, in a CLI/nightly job, and in tests.

```ts
import { audit, canonicalFacts, ingest } from "@inferencache/engine";

const result = ingest([{ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }]);
if (result.ok) {
  const report = audit(result.dataset, { answers, labels, inputFingerprint });
} else {
  // result.problems: a column mapping or date format to confirm, or why the audit stopped
}
```

## Layout

| Folder | What it does |
| --- | --- |
| `src/ingest` | Decode bytes, parse CSV rows with Papa Parse (streaming), pick exactly one format adapter, detect date and number formats per column, aggregate facts |
| `src/ingest/formats` | One adapter per confirmed export format, each tested against a real file in `fixtures/real/` |
| `src/pricing` | `prices.json` (by token class, with effective dates), unit prices (billed rates first), reconciliation against billed cost |
| `src/cost` | The starting state as slices, and fixes as slice transforms |
| `src/checks` | One file per check; every number is a named assumption in `assumptions.ts` |
| `src/combine` | Applies fixes in stage order, savings before opportunities |
| `src/report` | The Zod report contract, $10 rounding, wording |

## Rules the compiler and tests enforce

- `tsconfig.json` uses `lib: ["ES2023"]` and `types: []`: `fetch`, `document`, `window`, `process` and `fs` don't compile (`test/compile-guard.test.ts` proves it).
- ESLint bans network globals in `src/`, and `test/no-network.test.ts` runs full audits with them replaced by globals that throw.
- `test/golden.test.ts` asserts every fact in `fixtures/real/README.md`; an adapter with no real fixture fails `test/ingest-units.test.ts`.

## Commands (from the repo root)

```bash
npm test                 # all tests, including the engine's
npm run typecheck        # app, engine source (strict, no platform types) and engine tests
npm run mutate           # StrykerJS on cost/, checks/ and combine/
node packages/engine/scripts/make-adversarial-fixtures.mjs   # rewrite fixtures/adversarial/
```
