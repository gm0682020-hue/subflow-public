## Summary

Describe the changes implemented in this pull request and which issue(s) it addresses.

## Verification Checklist

- [ ] `npm run typecheck` passes with zero errors
- [ ] `npm run build` succeeds across all workspaces
- [ ] `npm test` passes with all unit and security tests green
- [ ] `bash infra/scripts/scan-secrets-and-bundles.sh` passes (zero bundle leaks, valid CSP hashes)
- [ ] All `.sh` / `.mjs` scripts have LF endings and pass `bash -n`
- [ ] Documentation updated for any changed CLI flags, env vars, or workflows (no broken links)
