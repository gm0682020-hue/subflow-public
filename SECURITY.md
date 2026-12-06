# Security Policy

> **Language / زبان:** **English** | [**🇮🇷 نسخه فارسی (docs/fa/SECURITY.fa.md)**](./docs/fa/SECURITY.fa.md)

## Supported Versions

Only the latest release on the default branch receives security patches and dependency updates.

## Reporting a Vulnerability

**Please do NOT open public GitHub Issues for suspected security vulnerabilities.**

If you discover a security flaw (authentication bypass, SSRF, XSS, privilege escalation, secret leakage, or webhook validation issue), please report it privately to the repository maintainers via **GitHub Security Advisories** ("Report a vulnerability" in the repository **Security** tab) or via the private contact channel listed by your deployment maintainer.

Include in your report:
1. Affected component, route, or file path.
2. Reproduction steps or minimal proof-of-concept.
3. Expected vs. actual security boundary behavior.
4. Any suggested remediation.

We aim to acknowledge reports within **48 hours** and release validated patches promptly.

## Security Architecture Highlights

- **Telegram Mini App Authentication**: Strict HMAC-SHA256 `WebAppData` verification with a `<= 300s` replay window.
- **Admin Panel Authentication**: `scrypt` password hashing, optional RFC 6238 TOTP 2FA with single-use recovery codes, `HttpOnly; SameSite=Strict` cookies, per-session `X-CSRF-Token`, strict `Origin` verification, idle/absolute timeouts, and brute-force IP/account lockouts.
- **Webhook Isolation**: Secret URL path segment + constant-time `X-Telegram-Bot-Api-Secret-Token` verification + SQLite update deduplication.
- **Setup Mode Lockdown**: `/setup` activates only when required secrets are missing (or explicitly unlocked via `--unlock-setup`), writes a single-use 32-byte bootstrap token to a `0600` `.setup-token` file (validated in constant time via `POST /api/setup/auth`, with query-string `?token=` disabled in production), disables any `stdio` execution, enforces SSRF/redirect guards on HTTP probes, scrubs `BOOTSTRAP_ADMIN_PASSWORD` after admin creation, and permanently locks (`404`) once configured.
- **Zero-Leak Bundles & Logs**: Redacting structured JSON logger (`scrubSecretString`), automated pre-deploy static bundle verification, and immutable `audit_logs` database triggers.
- **Optional Zero-PII Telemetry**: Install scripts send zero telemetry by default (`SUBFLOW_TELEMETRY_URL` unset) and honor `--no-telemetry` / `SUBFLOW_NO_TELEMETRY=1`; when connected to `infra/cloudflare/install-counter-worker.js`, only daily SHA-256 salted hashes with 24h TTL are used for deduplication without storing PII or credentials.
