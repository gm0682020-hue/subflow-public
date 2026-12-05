# Contributing to SubFlow

> **Language / زبان:** **English** | [**🇮🇷 راهنمای فارسی (CONTRIBUTING.fa.md)**](./CONTRIBUTING.fa.md)

Contributions, bug reports, and adapter improvements are welcome!

## Local Development

```bash
git clone https://github.com/gm0682020-hue/subflow-public.git
cd subflow-public
npm ci
cp .env.example .env
npm run typecheck
npm run build
```

## Quality Gates

Before opening a Pull Request or tagging a release:
1. Work on a feature/fix branch (`feat/...`, `fix/...`, `docs/...`), never directly on `main`.
2. Use Conventional Commits (`feat(scope): summary`, `fix(scope): summary`).
3. Ensure all automated checks pass cleanly:
   - `npm run typecheck`
   - `npm run build`
   - `node infra/scripts/emit-csp-hashes.mjs --check`
   - `bash infra/scripts/scan-secrets-and-bundles.sh`
4. Keep client bundles strictly zero-leak (no localized brand/protocol literals inside `packages/web-admin` or `packages/web-miniapp` static assets).

## Security

Please report security issues privately via the contact details listed in [`SECURITY.md`](./SECURITY.md) rather than opening public issues.
