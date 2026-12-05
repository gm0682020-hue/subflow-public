# Security Policy

> **Language / زبان:** **English** | [**🇮🇷 نسخه فارسی (SECURITY.fa.md)**](./SECURITY.fa.md)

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
- **Setup Mode Lockdown**: `/setup` activates only when required secrets are missing (or explicitly unlocked via `--unlock-setup`), requires a 32-byte constant-time bootstrap token, rate-limits probes, blocks SSRF targets, allowlists MCP `stdio` executables (`shell: false`), and permanently locks (`404`) once configured.
- **Zero-Leak Bundles & Logs**: Redacting structured JSON logger (`scrubSecretString`), automated pre-deploy static bundle verification, and immutable `audit_logs` database triggers.
