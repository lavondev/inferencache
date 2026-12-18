// @inferencache/engine: usage exports in, audit report out.
//
//   const ingested = ingest([{ name, bytes }]);
//   if (ingested.ok) {
//     const report = audit(ingested.dataset, { answers, labels, inputFingerprint });
//   }
//
// Ingest and the engine are pure: no network, no storage, no clock. The browser worker, the
// nightly job and the tests all run the same code on the same facts.

export { audit, canonicalFacts, CHECKS, ENGINE_VERSION, type AuditOptions } from "./audit";
export { ingest, periodFromFileName, MAX_REJECTED_ROW_SHARE, MAX_REJECTED_TOKEN_SHARE } from "./ingest/ingest";
export type { FileProblem, IngestOptions, IngestResult, UploadedFile } from "./ingest/ingest";
export { MAX_FILE_BYTES, type Utf8Decoder } from "./ingest/decode";
export { DATE_FORMAT_LABELS, type DateFormat } from "./ingest/date-format";
export { MAPPING_FIELDS, type ColumnMapping, type MappingField } from "./ingest/formats/mapping";
export { REGISTRY } from "./ingest/formats/registry";
export { defaultPrices, Prices, loadPriceTable, type PriceTable } from "./pricing/table";
export { ReportSchema, reportJsonSchema, type Card, type Change, type Question, type Report } from "./report/schema";
export type { Answer } from "./checks/types";
export type { Dataset, Provider } from "./model/types";
