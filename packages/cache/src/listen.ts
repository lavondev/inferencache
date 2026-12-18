import type { Server } from "node:http";

/**
 * Listens on `port`. When the port was not asked for and is taken, tries the next few, so a second dashboard or another
 * app on 8788 does not stop a first run. A port that was asked for, or no free port nearby, ends with a plain message.
 */
export function listenOn(
  server: Server,
  port: number,
  host: string,
  chosen: boolean,
  onListening: (port: number) => void,
  onFail: (message: string) => void = (message) => {
    process.stderr.write(`inferencache: ${message}\n`);
    process.exit(1);
  },
): void {
  const tries = chosen ? 1 : 10;
  let attempt = 0;
  const tryPort = (p: number): void => {
    // Each try adds its own pair of listeners and takes both off when either fires, so only the port that worked reports.
    const listening = (): void => {
      server.off("error", failed);
      onListening(p);
    };
    const failed = (err: NodeJS.ErrnoException): void => {
      server.off("listening", listening);
      if (err.code === "EADDRINUSE" && ++attempt < tries) {
        tryPort(p + 1);
        return;
      }
      const why =
        err.code === "EADDRINUSE"
          ? `port ${p} is already in use${chosen ? "" : ` (tried ${port} to ${p})`}. Pass another with --port, or stop what is using it.`
          : err.code === "EACCES"
            ? `no permission to listen on port ${p}. Pass a port above 1024 with --port.`
            : String(err.message || err);
      onFail(why);
    };
    server.once("error", failed);
    server.once("listening", listening);
    server.listen(p, host);
  };
  tryPort(port);
}
