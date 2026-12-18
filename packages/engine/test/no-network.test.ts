// The code behind "your file never leaves your browser" (section 3): network globals are
// replaced with ones that throw, a full audit runs, and the test passes only if none of them
// was touched. compile-guard.test.ts proves the compiler rejects platform APIs.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { audit, ingest } from "../src";
import { REAL_FILES, adversarial, real } from "./helpers";

const NETWORK_GLOBALS = ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "navigator", "importScripts"] as const;

describe("no network during a full audit", () => {
  const touched: string[] = [];
  const saved = new Map<string, PropertyDescriptor | undefined>();

  beforeEach(() => {
    touched.length = 0;
    for (const name of NETWORK_GLOBALS) {
      saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, {
        configurable: true,
        get() {
          touched.push(name);
          throw new Error(`The engine touched ${name}`);
        },
      });
    }
  });

  afterEach(() => {
    for (const name of NETWORK_GLOBALS) {
      const d = saved.get(name);
      if (d) Object.defineProperty(globalThis, name, d);
      else delete (globalThis as Record<string, unknown>)[name];
    }
  });

  it("ingests and audits real and adversarial files without touching a network global", () => {
    const files = [
      [real(REAL_FILES.openaiActivity), real(REAL_FILES.openaiLineItems)],
      [adversarial("probe-partly-batched.csv")],
      [adversarial("probe-live-endpoints.csv")],
    ];
    for (const set of files) {
      const r = ingest(set);
      expect(r.ok).toBe(true);
      if (r.ok) audit(r.dataset);
    }
    expect(touched).toEqual([]);
  });
});
