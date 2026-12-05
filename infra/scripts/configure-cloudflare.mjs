#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const DRY_RUN = process.argv.includes('--dry-run');
const DOMAIN = (process.env.ROOT_DOMAIN || '').trim();
const MINIAPP_DOMAIN = (process.env.MINIAPP_DOMAIN || (DOMAIN ? `app.${DOMAIN}` : '')).trim();
const PANEL_DOMAIN = (process.env.PANEL_DOMAIN || (DOMAIN ? `panel.${DOMAIN}` : '')).trim();
const IPV4 = (process.env.ORIGIN_IPV4 || '').trim();
const IPV6 = (process.env.ORIGIN_IPV6 || '').trim();
const TOKEN = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
const APP_NAME = (process.env.APP_NAME || 'SubFlow').trim();

if (!DOMAIN) {
  console.error('Missing ROOT_DOMAIN environment variable (e.g. ROOT_DOMAIN=example.com).');
  process.exit(1);
}

if (!TOKEN && !DRY_RUN) {
  console.error('Missing CLOUDFLARE_API_TOKEN; skipping automated Cloudflare provisioning.');
  process.exit(1);
}

async function cf(method, path, body) {
  if (DRY_RUN) {
    return { dryRun: true, method, path, body };
  }
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(`Cloudflare API ${method} ${path} failed: ${JSON.stringify(data.errors)}`);
  }
  return data.result;
}

async function cfOptional(label, method, path, body) {
  try {
    await cf(method, path, body);
    return { label, ok: true };
  } catch (err) {
    return { label, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function syncCacheRules(zoneId) {
  const prefix = `${APP_NAME} `;
  const desiredRules = [
    {
      description: `${APP_NAME} Static Immutable Assets`,
      expression:
        `(http.host eq "${MINIAPP_DOMAIN}" or http.host eq "${PANEL_DOMAIN}") and starts_with(http.request.uri.path, "/assets/")`,
      action: 'set_cache_settings',
      action_parameters: {
        cache: true,
        edge_ttl: { mode: 'override_origin', default: 2592000 },
        browser_ttl: { mode: 'override_origin', default: 2592000 },
      },
      enabled: true,
    },
    {
      description: `${APP_NAME} MiniApp Neutral Shell Edge Cache`,
      expression: `http.host eq "${MINIAPP_DOMAIN}" and http.request.uri.path eq "/"`,
      action: 'set_cache_settings',
      action_parameters: {
        cache: true,
        edge_ttl: { mode: 'respect_origin' },
        browser_ttl: { mode: 'respect_origin' },
      },
      enabled: true,
    },
    {
      description: `${APP_NAME} Dynamic & Admin Panel Cache Bypass`,
      expression:
        `starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/wh/") or starts_with(http.request.uri.path, "/setup") or http.host eq "${PANEL_DOMAIN}"`,
      action: 'set_cache_settings',
      action_parameters: {
        cache: false,
      },
      enabled: true,
    },
  ];

  if (DRY_RUN) {
    return { ok: true, count: desiredRules.length, dryRun: true };
  }

  try {
    const existing = await cf(
      'GET',
      `/zones/${zoneId}/rulesets/phases/http_request_cache_settings/entrypoint`,
    );
    const preserved = (existing.rules || []).filter(
      (r) => !String(r.description || '').startsWith(prefix),
    );
    await cf(
      'PUT',
      `/zones/${zoneId}/rulesets/phases/http_request_cache_settings/entrypoint`,
      {
        description: existing.description || 'Cache rules entrypoint',
        rules: [...preserved, ...desiredRules],
      },
    );
    return { ok: true, count: desiredRules.length };
  } catch (err) {
    try {
      await cf('POST', `/zones/${zoneId}/rulesets`, {
        name: `${APP_NAME} Cache Rules`,
        kind: 'zone',
        phase: 'http_request_cache_settings',
        rules: desiredRules,
      });
      return { ok: true, count: desiredRules.length };
    } catch (createErr) {
      return {
        ok: false,
        error: createErr instanceof Error ? createErr.message : String(err),
      };
    }
  }
}

async function main() {
  let zoneId = (process.env.CLOUDFLARE_ZONE_ID || '').trim();
  if (!zoneId) {
    if (DRY_RUN) {
      zoneId = 'dry-run-zone-id';
    } else {
      const zones = await cf('GET', `/zones?name=${encodeURIComponent(DOMAIN)}`);
      if (!zones[0]?.id) {
        throw new Error(`Zone ${DOMAIN} not found in Cloudflare account`);
      }
      zoneId = zones[0].id;
    }
  }

  const targets = Array.from(new Set([DOMAIN, `www.${DOMAIN}`, MINIAPP_DOMAIN, PANEL_DOMAIN]));
  const desired = [
    ...(IPV4 ? targets.map((name) => ({ type: 'A', name, content: IPV4, proxied: true })) : []),
    ...(IPV6 ? targets.map((name) => ({ type: 'AAAA', name, content: IPV6, proxied: true })) : []),
  ];

  if (!DRY_RUN && desired.length > 0) {
    const existing = await cf('GET', `/zones/${zoneId}/dns_records?per_page=100`);
    for (const rec of desired) {
      const found = existing.find((r) => r.type === rec.type && r.name === rec.name);
      if (found) {
        await cf('PUT', `/zones/${zoneId}/dns_records/${found.id}`, {
          ...rec,
          ttl: 1,
        });
      } else {
        await cf('POST', `/zones/${zoneId}/dns_records`, {
          ...rec,
          ttl: 1,
        });
      }
    }
  }

  await cf('PATCH', `/zones/${zoneId}/settings/ssl`, { value: 'strict' });
  await cf('PATCH', `/zones/${zoneId}/settings/always_use_https`, { value: 'on' });
  await cf('PATCH', `/zones/${zoneId}/settings/min_tls_version`, { value: '1.2' });

  const speedResults = await Promise.all([
    cfOptional('http3', 'PATCH', `/zones/${zoneId}/settings/http3`, { value: 'on' }),
    cfOptional('0rtt', 'PATCH', `/zones/${zoneId}/settings/0rtt`, { value: 'on' }),
    cfOptional('brotli', 'PATCH', `/zones/${zoneId}/settings/brotli`, { value: 'on' }),
    cfOptional('early_hints', 'PATCH', `/zones/${zoneId}/settings/early_hints`, { value: 'on' }),
    cfOptional(
      'smart_tiered_cache',
      'PATCH',
      `/zones/${zoneId}/cache/tiered_cache_smart_topology_enable`,
      { value: 'on' },
    ),
  ]);

  const cacheRulesResult = await syncCacheRules(zoneId);

  console.log(
    JSON.stringify({
      ok: true,
      dryRun: DRY_RUN,
      zoneId,
      domain: DOMAIN,
      recordsSynced: desired.length,
      ssl: 'strict',
      alwaysUseHttps: 'on',
      minTls: '1.2',
      speedSettings: speedResults,
      cacheRules: cacheRulesResult,
    }),
  );

  if (!DRY_RUN && fs.existsSync(`/etc/nginx/conf.d/${MINIAPP_DOMAIN}.conf`)) {
    execFileSync('nginx', ['-t'], { stdio: 'inherit' });
  }
}

void main();
