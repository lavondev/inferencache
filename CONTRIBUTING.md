# Contributing to Inferencache

Thanks for helping. Bug reports, log-format fixes and small focused pull requests are the most useful contributions.

## Report a bug

Open an issue with:

- the command you ran (`dashboard` or `usage`) and its output;
- your OS and `node --version`;
- which agent's logs were involved (Claude Code, Codex or Antigravity);
- the parse-health line from `npx @inferencache/cache usage --json` (the `parseHealth` object), which shows whether lines in your logs were skipped.

**Never paste transcript contents.** Agent logs hold your prompts, code and file paths. If a log line is needed to reproduce a bug, rewrite it with made-up values first.

Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Set up

Node 22.18 or newer is needed to develop (the published package runs on Node 20 and newer).

```bash
npm install
npm run build -w @inferencache/cache
```

Try the dashboard on made-up logs instead of your own:

```bash
node packages/cache/scripts/demo-logs.mjs /tmp/inferencache-demo
HOME=/tmp/inferencache-demo node packages/cache/dist/cli.js dashboard --open
```

## Before you open a pull request

Run the same checks CI runs:

```bash
npm run lint
npm run typecheck
npm test
npm run build -w @inferencache/cache
node packages/cache/scripts/demo-logs.mjs /tmp/inferencache-demo
node packages/cache/scripts/smoke.mjs packages/cache/dist/cli.js /tmp/inferencache-demo
```

- Keep a pull request to one change, and add or update a test for it.
- A fix for a changed log format needs a test fixture with the new shape (made-up content only).
- Price changes go in `packages/engine/src/pricing/prices.json`, then `npm run sync-prices -w @inferencache/cache`. A daily workflow proposes list-price updates automatically.
- Note anything a user would notice in [CHANGELOG.md](CHANGELOG.md).

## Ground rules

Inferencache reads logs and never writes to them, never sends data off the machine, and has no runtime dependencies. Changes that break any of those won't be merged.

By contributing you agree that your work is licensed under [Apache-2.0](LICENSE), and to follow the [Code of Conduct](CODE_OF_CONDUCT.md).
