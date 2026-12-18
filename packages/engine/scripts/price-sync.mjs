// Updates prices.json and gemini-prices.json from LiteLLM's price map and writes a pull-request description.
// Exits 1 when LiteLLM's file can't be read, so the workflow reports a bad download instead of opening a PR.
//   node price-sync.mjs <litellm.json> <prices.json> <gemini-prices.json> <description.md>
// Prints the number of changes; writes the tables only when there are any.

import { readFileSync, writeFileSync } from "node:fs";
import { describeChanges, syncPrices } from "./price-sync-core.mjs";

const [litellmPath, mainPath, geminiPath, descriptionPath] = process.argv.slice(2);
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
let result;
try {
  result = syncPrices(read(litellmPath), read(mainPath), read(geminiPath), new Date().toISOString().slice(0, 10));
} catch (e) {
  console.error(`LiteLLM price map unusable: ${e.message}`);
  process.exit(1);
}
if (result.changes.some((c) => c.kind !== "skipped")) {
  writeFileSync(mainPath, JSON.stringify(result.main, null, 2) + "\n");
  writeFileSync(geminiPath, JSON.stringify(result.gemini, null, 2) + "\n");
}
writeFileSync(descriptionPath, describeChanges(result.changes) + "\n");
console.log(result.changes.length);
