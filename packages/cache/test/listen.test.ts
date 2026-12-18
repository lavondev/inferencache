import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { listenOn } from "../src/listen.ts";

const open: Server[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => new Promise((done) => s.close(done))));
});

/** A server holding a free port, and that port. */
async function occupy(): Promise<number> {
  const s = createServer();
  open.push(s);
  await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  return (s.address() as AddressInfo).port;
}

function start(port: number, chosen: boolean): Promise<{ ports: number[]; failure?: string; server: Server }> {
  const server = createServer();
  open.push(server);
  const ports: number[] = [];
  return new Promise((done) => {
    listenOn(
      server,
      port,
      "127.0.0.1",
      chosen,
      (p) => {
        ports.push(p);
        // Give any stray "listening" callbacks a moment to fire, so a double report would be seen.
        setTimeout(() => done({ ports, server }), 30);
      },
      (failure) => done({ ports, failure, server })
    );
  });
}

describe("listenOn", () => {
  it("moves to the next free port when the default is taken, and reports only that one", async () => {
    const taken = await occupy();
    const { ports, failure, server } = await start(taken, false);
    expect(failure).toBeUndefined();
    expect(ports).toHaveLength(1);
    expect(ports[0]).toBeGreaterThan(taken);
    expect((server.address() as AddressInfo).port).toBe(ports[0]);
  });

  it("stops with a plain message when a port that was asked for is taken", async () => {
    const taken = await occupy();
    const { ports, failure } = await start(taken, true);
    expect(ports).toEqual([]);
    expect(failure).toBe(`port ${taken} is already in use. Pass another with --port, or stop what is using it.`);
  });

  it("does not treat a later server error as a failed start", async () => {
    const taken = await occupy();
    const { server } = await start(taken, false);
    // Node's http server keeps listeners of its own; none of ours may be left beside them.
    const fresh = createServer();
    expect(server.listenerCount("error")).toBe(fresh.listenerCount("error"));
    expect(server.listenerCount("listening")).toBe(fresh.listenerCount("listening"));
  });
});
