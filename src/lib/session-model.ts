/**
 * An example coding session, turn by turn, and what each turn costs to send. It covers input only, at the Sonnet 4.x
 * list rates the pause slider also uses: reading cached context is cheap, storing it is not.
 */

/** Dollars per million tokens. */
export const READ_RATE = 0.3;
export const WRITE_RATE = 3.75;

/** Thousands of tokens in context when each turn is sent. */
export const CONTEXT: readonly number[] = [
  18, 23, 27, 33, 38, 42, 49, 54, 67, 71, 76, 83, 88, 92, 98, 103, 109, 114, 119, 124, 129, 135, 139, 144, 148, 153, 157, 161,
  34, 39, 45, 49, 56, 61, 66, 70, 77, 81, 86, 90,
];
export const TURNS = CONTEXT.length;
/** The first turn sent after the agent compacted. */
export const COMPACTED = 29;
/** System prompt and tools. They survive compaction, so they stay cached. */
const BASE = CONTEXT[0];

/** Thousands of tokens a turn adds to what is already cached. Turns count from 1. */
export function added(turn: number) {
  if (turn === 1) return CONTEXT[0];
  return CONTEXT[turn - 1] - (turn === COMPACTED ? BASE : CONTEXT[turn - 2]);
}

/** Dollars to send a turn. Once the cache has expired, all of it is stored again. */
export function turnCost(turn: number, expired: boolean) {
  const all = CONTEXT[turn - 1];
  const fresh = expired ? all : added(turn);
  return ((all - fresh) * READ_RATE + fresh * WRITE_RATE) / 1000;
}

/** What to know about pausing after a given turn. */
export function adviceFor(after: number) {
  if (after === COMPACTED - 1) return "The best place to stop. The agent has just compacted, so there is little to store again.";
  if (after >= COMPACTED - 5 && after < COMPACTED) return "The worst place to stop. The context is at its fullest, and all of it is stored again.";
  if (after > COMPACTED) return "The context is building up again. The longer you wait, the more a break costs.";
  if (after <= 8) return "An early break is cheap. There is not much context to store again yet.";
  return "Every turn adds context, so the same break costs more the later you take it.";
}
