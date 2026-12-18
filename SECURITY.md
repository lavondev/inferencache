# Security Policy

## Supported Versions

Security fixes are applied to the latest release on `main`:

| Version | Supported |
| ------- | --------- |
| `0.2.x` (`main`) | Yes |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, report vulnerabilities privately via GitHub Security Advisories:

- Open a private report at **https://github.com/lavondev/inferencache/security/advisories/new**

Please include:
- A clear description of the vulnerability and its impact
- Reproduction steps or a minimal proof of concept
- Affected files, endpoints, or CLI flags

We aim to acknowledge reports within **48 hours** and provide an initial assessment or remediation timeline within **5 business days**.

## Local Security & Privacy Model

Inferencache is designed to run locally on your workstation:

- **Zero-proxy diagnostics (`inferencache dashboard`, `inferencache usage`)** read local coding-agent logs (`~/.claude`, `~/.gemini/antigravity/brain`, `~/.codex`) without making network calls. Raw prompts, tool outputs, error messages, and sensitive dotfile/key paths are not emitted.
- **Local dashboard server** binds to `127.0.0.1` by default, rejects non-loopback `Host` headers (DNS rebinding) and cross-site fetches (`Sec-Fetch-Site: cross-site`), and sends a strict Content Security Policy. It opens no database and writes nothing to disk.
- **Web dashboard (`/dashboard`):** Disabled (`404`) in production unless `DASHBOARD_PASSWORD` and `INFERENCACHE_PROXY_URL` are explicitly configured.
