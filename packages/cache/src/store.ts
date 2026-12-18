import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";

/** One request that went through the proxy. Holds hashes always; prompt and answer text only when the user allows it. */
export interface RequestRow {
  ts: number;
  provider: string;
  endpoint: string;
  path: string;
  status: number;
  model: string | null;
  stream: number;
  latency_ms: number;
  ttfb_ms: number | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number | null;
  stop_reason: string | null;
  eligible: number;
  ineligible_reason: string | null;
  exact_key: string | null;
  partition_key: string | null;
  context_key: string | null;
  norm_key: string | null;
  turns: number;
  user_text: string | null;
  output_hash: string | null;
  output_text: string | null;
  tenant: string | null;
  bytes: number;
  aborted: number;
  capture_error: string | null;
}

const COLUMNS = [
  "ts",
  "provider",
  "endpoint",
  "path",
  "status",
  "model",
  "stream",
  "latency_ms",
  "ttfb_ms",
  "input_tokens",
  "output_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
  "cost_usd",
  "stop_reason",
  "eligible",
  "ineligible_reason",
  "exact_key",
  "partition_key",
  "context_key",
  "norm_key",
  "turns",
  "user_text",
  "output_hash",
  "output_text",
  "tenant",
  "bytes",
  "aborted",
  "capture_error",
] as const satisfies ReadonlyArray<keyof RequestRow>;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  provider TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  model TEXT,
  stream INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL,
  ttfb_ms INTEGER,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_usd REAL,
  stop_reason TEXT,
  eligible INTEGER NOT NULL,
  ineligible_reason TEXT,
  exact_key TEXT,
  partition_key TEXT,
  context_key TEXT,
  norm_key TEXT,
  turns INTEGER NOT NULL,
  user_text TEXT,
  output_hash TEXT,
  output_text TEXT,
  tenant TEXT,
  bytes INTEGER NOT NULL,
  aborted INTEGER NOT NULL,
  capture_error TEXT
);
CREATE INDEX IF NOT EXISTS requests_exact ON requests (exact_key);
CREATE INDEX IF NOT EXISTS requests_partition ON requests (partition_key, context_key);
CREATE INDEX IF NOT EXISTS requests_ts ON requests (ts);
`;

function restrictDbPermissions(path: string): void {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) {
    try {
      if (existsSync(file)) chmodSync(file, 0o600);
    } catch {
      // Ignore on filesystems/platforms that do not support POSIX chmod.
    }
  }
}

export class Store {
  readonly db: DatabaseSync;
  readonly path: string;
  private readonly insertStmt: StatementSync;
  private readonly hasTextStmt: StatementSync;
  private walSecured = false;

  constructor(path: string) {
    if (path !== ":memory:") {
      const dir = dirname(path);
      const existedDir = existsSync(dir);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!existedDir) {
        try {
          chmodSync(dir, 0o700);
        } catch {
          // Ignore on non-POSIX filesystems.
        }
      }
    }
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    if (path !== ":memory:") restrictDbPermissions(path);
    this.insertStmt = this.db.prepare(
      `INSERT INTO requests (${COLUMNS.join(", ")}) VALUES (${COLUMNS.map((c) => `:${c}`).join(", ")})`,
    );
    this.hasTextStmt = this.db.prepare(
      "SELECT 1 AS found FROM requests WHERE user_text IS NOT NULL OR output_text IS NOT NULL LIMIT 1",
    );
  }

  insert(row: RequestRow): void {
    const params: Record<string, string | number | null> = {};
    for (const column of COLUMNS) params[column] = row[column];
    this.insertStmt.run(params);
    if (!this.walSecured && this.path !== ":memory:") {
      restrictDbPermissions(this.path);
      this.walSecured = true;
    }
  }

  hasStoredText(): boolean {
    return this.hasTextStmt.get() !== undefined;
  }

  all(): RequestRow[] {
    return this.db.prepare(`SELECT ${COLUMNS.join(", ")} FROM requests ORDER BY ts, id`).all() as unknown as RequestRow[];
  }

  close(): void {
    this.db.close();
  }
}
