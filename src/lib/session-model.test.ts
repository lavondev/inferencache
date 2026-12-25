import { describe, expect, it } from "vitest";
import { CAUSES, usd, wasted } from "../data/example-waste";
import { added, adviceFor, turnCost, TURNS } from "./session-model";

describe("example session", () => {
  it("prices a warm turn as cached reads plus what is new", () => {
    // Turn 2: 18k read at $0.30 and 5k stored at $3.75 per million.
    expect(turnCost(2, false)).toBeCloseTo((18 * 0.3 + 5 * 3.75) / 1000, 10);
  });

  it("stores the whole context again once the cache has expired", () => {
    expect(turnCost(28, true)).toBeCloseTo((161 * 3.75) / 1000, 10);
  });

  it("never makes an expired cache the cheaper one", () => {
    for (let turn = 1; turn <= TURNS; turn++) {
      expect(added(turn)).toBeGreaterThan(0);
      expect(turnCost(turn, true)).toBeGreaterThanOrEqual(turnCost(turn, false));
    }
  });

  it("backs up its advice on the best and worst places to stop", () => {
    const extra = (after: number) => turnCost(after + 1, true) - turnCost(after + 1, false);
    // Past the opening turns, which are cheap because nothing has happened yet.
    const later = Array.from({ length: TURNS - 9 }, (_, i) => i + 9);
    const best = later.reduce((a, b) => (extra(b) < extra(a) ? b : a));
    const worst = later.reduce((a, b) => (extra(b) > extra(a) ? b : a));
    expect(adviceFor(best)).toContain("best");
    expect(adviceFor(worst)).toContain("worst");
  });
});

describe("example waste", () => {
  it("adds up the same by agent, by cause and overall", () => {
    expect(CAUSES.reduce((sum, c) => sum + wasted({ cause: c.id }), 0)).toBe(wasted());
    expect(usd(wasted())).toBe("$141.53");
    expect(usd(wasted({ agent: "claude" }))).toBe("$97.48");
    expect(usd(wasted({ agent: "codex" }))).toBe("$25.65");
    expect(usd(wasted({ agent: "antigravity" }))).toBe("$18.40");
  });
});
