// Published numbers M1 tries to reproduce, with where each comes from. "Within a few points" is the bar in the plan.

/** semantic-cache-audit README, Stage 0 table: QQP validation (40,430 pairs), threshold 0.80. */
export const AUDIT_QQP_AT_080: Record<string, { hitRate: number; wrongAmongHits: number; duplicatesCaught: number }> = {
  minilm: { hitRate: 0.41, wrongAmongHits: 0.32, duplicatesCaught: 0.77 },
  bge: { hitRate: 0.58, wrongAmongHits: 0.4, duplicatesCaught: 0.94 },
};

/** semantic-cache-audit README: "Even at 0.99, 6–8% of Quora hits are wrong, while only 4–12% of duplicates are caught" (range across its three models). */
export const AUDIT_QQP_AT_099 = { wrongAmongHits: [0.06, 0.08], duplicatesCaught: [0.04, 0.12] } as const;

/** vCache paper (arXiv 2502.03771v4), Table 3: E5-large-v2, GPT-4o mini, SemCacheLmArena, GPTCache global static threshold. */
export const VCACHE_TABLE3_STATIC: Array<{ threshold: number; errorRate: number; hitRate: number }> = [
  { threshold: 0.99, errorRate: 0.025, hitRate: 0.37 },
  { threshold: 0.98, errorRate: 0.041, hitRate: 0.53 },
  { threshold: 0.97, errorRate: 0.052, hitRate: 0.67 },
];

/** vCache paper (arXiv 2502.03771v4), Table 3: LD3 (vCache per-entry learned thresholds with confidence bounds), SemCacheLmArena. */
export const VCACHE_TABLE3_LEARNED: Array<{ delta: number; errorRate: number; hitRate: number }> = [
  { delta: 0.02, errorRate: 0.005, hitRate: 0.41 },
  { delta: 0.03, errorRate: 0.011, hitRate: 0.46 },
  { delta: 0.05, errorRate: 0.02, hitRate: 0.54 },
];

/** RedisVL SemanticCache default cosine distance thresholds (distance = 1 - cosine_similarity; default 0.10 => similarity 0.90). */
export const REDISVL_DISTANCE_THRESHOLDS = [0.05, 0.1, 0.15, 0.2] as const;

/** semantic-cache-audit README, Stage 1 table: share of adversarial edits passing as cache hits on MiniLM at 0.80 / 0.95 / 0.99. */
export const AUDIT_STAGE1_MINILM: Record<string, { at080: number; at095: number; at099: number }> = {
  number: { at080: 0.98, at095: 0.58, at099: 0.14 },
  unit: { at080: 1.0, at095: 0.78, at099: 0.19 },
  role_swap: { at080: 1.0, at095: 1.0, at099: 0.96 },
  entity: { at080: 0.5, at095: 0.04, at099: 0.0 },
  negation: { at080: 1.0, at095: 0.93, at099: 0.14 },
  antonym: { at080: 0.96, at095: 0.35, at099: 0.05 },
  word_sense: { at080: 0.08, at095: 0.0, at099: 0.0 },
};

/** "Closing the Operational Gap", Appendix H: MiniLM cross-encoder, 50 candidate pairs, 17 ms mean, 22 ms p95. */
export const CROSS_ENCODER_50_PAIRS = { meanMs: 17, p95Ms: 22 } as const;

/** Eviction-policy study, Section 5.1: HNSW at ~500K vectors, 0.52 ms median, recall 0.989; brute force 17.4 ms. */
export const HNSW_500K = { p50Ms: 0.52, recall: 0.989, bruteForceMs: 17.4 } as const;
