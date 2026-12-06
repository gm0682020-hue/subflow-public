#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const ARG_ALIASES = {
  '-help': '--help',
  '/?': '--help',
  '-dryrun': '--dry-run',
  '-noninteractive': '--non-interactive',
  '-yes': '--yes',
  '-verify': '--verify',
  '-destroy': '--destroy',
  '-envfile': '--env-file',
  '-targetenv': '--target-env',
  '-domain': '--domain',
  '-miniapphost': '--miniapp-host',
  '-panelhost': '--panel-host',
  '-topology': '--topology',
  '-originip': '--origin-ip',
  '-originipv6': '--origin-ipv6',
};
const args = process.argv.slice(2).map((a) => ARG_ALIASES[a.toLowerCase()] || a);
const hasFlag = (f) => args.includes(f);
const getArg = (f, fb = '') => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fb;
};

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(`SubFlow Interactive Cloud, Edge & Network Provisioning Wizard

Usage:
  node tools/provision/index.mjs [options]

Options:
  --target-env <path>        Target .env file (default: ./.env)
  --domain <root-domain>     Target Cloudflare zone/root domain
  --miniapp-host <fqdn>      Mini App hostname (default: app.<domain>)
  --panel-host <fqdn>        Admin Panel hostname (default: panel.<domain>)
  --topology <vps|tunnel>    Public VPS Origin (Nginx+DNS) or Cloudflare Tunnel (zero-open-port)
  --origin-ip <ipv4>         Public origin IPv4 (for vps topology)
  --origin-ipv6 <ipv6>       Public origin IPv6 (optional, for vps topology)
  --non-interactive          Run without prompts (requires explicit --yes for mutations)
  --yes                      Explicitly consent to planned cloud mutations in non-interactive mode
  --dry-run                  Print provisioning plan without mutating Cloudflare or local files
  --verify                   Verify DNS/HTTPS health for configured hosts
  --destroy                  Remove tracked Cloudflare resources from .deploy-state.json (double-confirmed)
  --help, -h                 Show this help
`);
  process.exit(0);
}

const DRY_RUN = hasFlag('--dry-run');
const NON_INTERACTIVE = hasFlag('--non-interactive');
const AUTO_YES = hasFlag('--yes');
const VERIFY_ONLY = hasFlag('--verify');
const DESTROY_MODE = hasFlag('--destroy');
const ENV_FILE = path.resolve(
  getArg('--target-env', '') ||
    getArg('--env-file', '') ||
    process.env.ENV_FILE ||
    '.env',
);
const STATE_FILE = path.resolve('.deploy-state.json');

function loadEnvMap(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    let v = t.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    map.set(k, v);
  }
  return map;
}

function saveState(state) {
  if (DRY_RUN) return;
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600, encoding: 'utf8' });
}

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function createPrompter() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q, fb = '') =>
    new Promise((resolve) => {
      const suffix = fb ? ` [${fb}]` : '';
      rl.question(`${q}${suffix}: `, (ans) => resolve(ans.trim() || fb));
    });
  const confirm = async (q) => {
    if (NON_INTERACTIVE) return AUTO_YES;
    const ans = await ask(`${q} [y/N]`, 'N');
    return /^(y|yes)$/i.test(ans);
  };
  const close = () => rl.close();
  return { ask, confirm, close };
}

function detectWranglerAuth() {
  for (const cmd of ['cf', 'wrangler']) {
    try {
      const res = spawnSync(cmd, ['--version'], { encoding: 'utf8', timeout: 3000 });
      if (res.status === 0) return cmd;
      if (process.platform === 'win32') {
        const where = spawnSync('where.exe', [cmd], { encoding: 'utf8', timeout: 2000 });
        const candidates = (where.stdout || '')
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        const exeTarget = candidates.find((p) => /\.exe$/i.test(p));
        if (exeTarget && spawnSync(exeTarget, ['--version'], { encoding: 'utf8', timeout: 3000 }).status === 0) {
          return exeTarget;
        }
        const cmdTarget = candidates.find((p) => /\.(cmd|bat)$/i.test(p));
        if (cmdTarget && spawnSync('cmd.exe', ['/d', '/c', cmdTarget, '--version'], { encoding: 'utf8', timeout: 3000 }).status === 0) {
          return cmdTarget;
        }
      }
    } catch {
      // ignore
    }
  }
  return null;
}

async function cfRequest(token, method, apiPath, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${apiPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json();
  if (!res.ok || !data?.success) {
    const errs = Array.isArray(data?.errors) ? data.errors.map((e) => e.message).join('; ') : `HTTP ${res.status}`;
    throw new Error(`Cloudflare API ${method} ${apiPath} failed: ${errs}`);
  }
  return data.result;
}

async function cfOptional(token, label, method, apiPath, body) {
  try {
    await cfRequest(token, method, apiPath, body);
    return { label, ok: true };
  } catch (err) {
    return { label, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function syncCacheRules(token, zoneId, opts) {
  const appName = opts.appName || 'SubFlow';
  const prefix = `${appName} `;
  const desiredRules = [
    {
      description: `${appName} Static Immutable Assets`,
      expression:
        `(http.host eq "${opts.miniappHost}" or http.host eq "${opts.panelHost}") and starts_with(http.request.uri.path, "/assets/")`,
      action: 'set_cache_settings',
      action_parameters: {
        cache: true,
        edge_ttl: { mode: 'override_origin', default: 2592000 },
        browser_ttl: { mode: 'override_origin', default: 2592000 },
      },
      enabled: true,
    },
    {
      description: `${appName} MiniApp Neutral Shell Edge Cache`,
      expression: `http.host eq "${opts.miniappHost}" and http.request.uri.path eq "/"`,
      action: 'set_cache_settings',
      action_parameters: {
        cache: true,
        edge_ttl: { mode: 'respect_origin' },
        browser_ttl: { mode: 'respect_origin' },
      },
      enabled: true,
    },
    {
      description: `${appName} Dynamic & Admin Panel Cache Bypass`,
      expression:
        `starts_with(http.request.uri.path, "/api/") or starts_with(http.request.uri.path, "/wh/") or starts_with(http.request.uri.path, "/setup") or http.host eq "${opts.panelHost}"`,
      action: 'set_cache_settings',
      action_parameters: {
        cache: false,
      },
      enabled: true,
    },
  ];

  try {
    const existing = await cfRequest(
      token,
      'GET',
      `/zones/${zoneId}/rulesets/phases/http_request_cache_settings/entrypoint`,
    );
    const preserved = (existing.rules || []).filter(
      (r) => !String(r.description || '').startsWith(prefix),
    );
    await cfRequest(
      token,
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
      await cfRequest(token, 'POST', `/zones/${zoneId}/rulesets`, {
        name: `${appName} Cache Rules`,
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

async function verifyDomainHealth(hosts) {
  const results = [];
  for (const h of hosts) {
    if (h.endsWith('example.com')) {
      results.push({ host: h, ok: true, detail: 'placeholder domain skipped' });
      continue;
    }
    try {
      const res = await fetch(`https://${h}`, { signal: AbortSignal.timeout(6000) });
      results.push({ host: h, ok: res.status < 500, status: res.status });
    } catch (err) {
      results.push({ host: h, ok: false, error: err instanceof Error ? err.message : 'unreachable' });
    }
  }
  return results;
}

function renderNginxConfigs(params) {
  const outDir = path.resolve('infra', 'nginx', 'generated');
  const templates = [
    ['00-subflow-common.conf', '00-subflow-common.conf'],
    ['example.com.conf', `${params.domain}.conf`],
    ['app.example.com.conf', `${params.miniappHost}.conf`],
    ['panel.example.com.conf', `${params.panelHost}.conf`],
  ];
  if (DRY_RUN) {
    return templates.map(([, dst]) => path.join(outDir, dst));
  }
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const [srcName, dstName] of templates) {
    const srcPath = path.resolve('infra', 'nginx', srcName);
    if (!fs.existsSync(srcPath)) continue;
    let txt = fs.readFileSync(srcPath, 'utf8');
    txt = txt
      .replaceAll('app.example.com', params.miniappHost)
      .replaceAll('panel.example.com', params.panelHost)
      .replaceAll('www.example.com', `www.${params.domain}`)
      .replaceAll('example.com', params.domain);
    const dstPath = path.join(outDir, dstName);
    fs.writeFileSync(dstPath, txt, 'utf8');
    written.push(dstPath);
  }
  return written;
}

async function handleDestroy(token, prompter) {
  const state = loadState();
  if (!state || !state.zoneId) {
    console.log('No .deploy-state.json found; nothing tracked to destroy.');
    return;
  }
  console.log('=== Provisioned State Summary ===');
  console.log(JSON.stringify({ domain: state.domain, zoneId: state.zoneId, dnsRecordIds: state.dnsRecordIds?.length || 0, tunnelId: state.tunnelId || null }, null, 2));

  if (DRY_RUN) {
    console.log('[dry-run] Would delete tracked Cloudflare DNS records/tunnel upon double confirmation.');
    return;
  }
  if (!token) {
    console.error('CLOUDFLARE_API_TOKEN required for --destroy.');
    process.exit(1);
  }

  const c1 = await prompter.confirm(`Destroy tracked Cloudflare resources for ${state.domain}?`);
  if (!c1) {
    console.log('Aborted.');
    return;
  }
  if (!NON_INTERACTIVE) {
    const typed = await prompter.ask(`Type the exact domain (${state.domain}) to confirm destruction`);
    if (typed !== state.domain) {
      console.log('Confirmation domain mismatch. Aborted.');
      return;
    }
  }

  for (const recId of state.dnsRecordIds || []) {
    try {
      await cfRequest(token, 'DELETE', `/zones/${state.zoneId}/dns_records/${recId}`);
      console.log(`Deleted DNS record: ${recId}`);
    } catch (err) {
      console.warn(`Could not delete DNS record ${recId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (state.tunnelId && state.accountId) {
    try {
      await cfRequest(token, 'DELETE', `/accounts/${state.accountId}/cfd_tunnel/${state.tunnelId}`);
      console.log(`Deleted Cloudflare Tunnel: ${state.tunnelId}`);
    } catch (err) {
      console.warn(`Could not delete Tunnel ${state.tunnelId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  fs.unlinkSync(STATE_FILE);
  console.log('Destroy complete and .deploy-state.json removed.');
}

async function main() {
  const envMap = loadEnvMap(ENV_FILE);
  const prompter = createPrompter();
  try {
    let token = (process.env.CLOUDFLARE_API_TOKEN || envMap.get('CLOUDFLARE_API_TOKEN') || '').trim();

    if (VERIFY_ONLY) {
      const domain = getArg('--domain', envMap.get('ROOT_DOMAIN') || 'example.com');
      const miniappHost = getArg('--miniapp-host', envMap.get('MINIAPP_DOMAIN') || `app.${domain}`);
      const panelHost = getArg('--panel-host', envMap.get('PANEL_DOMAIN') || `panel.${domain}`);
      const res = await verifyDomainHealth([domain, miniappHost, panelHost]);
      console.log(JSON.stringify({ ok: res.every((r) => r.ok), checks: res }, null, 2));
      return;
    }

    if (DESTROY_MODE) {
      await handleDestroy(token, prompter);
      return;
    }

    if (DRY_RUN) {
      const domain = getArg('--domain', envMap.get('ROOT_DOMAIN') || 'example.com');
      const miniappHost = getArg('--miniapp-host', envMap.get('MINIAPP_DOMAIN') || `app.${domain}`);
      const panelHost = getArg('--panel-host', envMap.get('PANEL_DOMAIN') || `panel.${domain}`);
      const topology = getArg('--topology', 'vps');
      const originIp = getArg('--origin-ip', process.env.ORIGIN_IPV4 || '203.0.113.10');
      const plan = {
        dryRun: true,
        topology,
        domain,
        hosts: [domain, `www.${domain}`, miniappHost, panelHost],
        dnsAction: topology === 'tunnel' ? 'CNAME -> <tunnel_id>.cfargotunnel.com (proxied)' : `A -> ${originIp} (proxied)`,
        ssl: 'strict',
        alwaysUseHttps: true,
        minTls: '1.2',
        cacheRules: 3,
        nginxGeneratedDir: 'infra/nginx/generated',
      };
      console.log(JSON.stringify({ ok: true, plan }, null, 2));
      return;
    }

    // Step 1: Cloudflare Authentication
    console.log('=== Step 1: Cloudflare Authentication ===');
    if (!token) {
      const cliTool = detectWranglerAuth();
      if (!NON_INTERACTIVE) {
        if (cliTool) {
          console.log(`Detected Cloudflare CLI (${cliTool}).`);
          const runOauth = await prompter.confirm(`Run '${cliTool} login' to authenticate via browser OAuth?`);
          if (runOauth) {
            if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cliTool)) {
              spawnSync('cmd.exe', ['/d', '/c', cliTool, 'login'], { stdio: 'inherit' });
            } else {
              spawnSync(cliTool, ['login'], { stdio: 'inherit' });
            }
          }
        }
        console.log('\nCreate a Scoped API Token at: https://dash.cloudflare.com/profile/api-tokens');
        console.log('Required minimal permissions:');
        console.log('  - Zone: Zone (Read), DNS (Edit), Zone Settings (Edit), Cache Rules (Edit), Firewall Services (Edit)');
        console.log('  - Account (for Tunnel): Cloudflare Tunnel (Edit)\n');
        token = await prompter.ask('Paste Cloudflare API Token (CLOUDFLARE_API_TOKEN)');
      }
    }

    if (!token) {
      console.error('Missing CLOUDFLARE_API_TOKEN. Re-run interactively or set CLOUDFLARE_API_TOKEN.');
      process.exit(1);
    }

    // Step 2: Account & Domain Discovery
    console.log('\n=== Step 2: Cloudflare Account & Zone Discovery ===');
    const [accounts, zones] = await Promise.all([
      cfRequest(token, 'GET', '/accounts?per_page=20').catch(() => []),
      cfRequest(token, 'GET', '/zones?per_page=50'),
    ]);
    if (!Array.isArray(zones) || zones.length === 0) {
      throw new Error('No active Cloudflare zones found for this API token.');
    }

    let selectedZone = zones.find((z) => z.name === getArg('--domain', envMap.get('ROOT_DOMAIN') || ''));
    if (!selectedZone) {
      if (NON_INTERACTIVE) {
        selectedZone = zones[0];
      } else {
        console.log('Available Cloudflare Domains:');
        zones.forEach((z, idx) => console.log(`  [${idx + 1}] ${z.name} (status: ${z.status})`));
        const choice = Number(await prompter.ask('Select the domain to configure for this project', '1'));
        selectedZone = zones[Math.max(0, Math.min(zones.length - 1, (Number.isFinite(choice) ? choice : 1) - 1))];
      }
    }

    const domain = selectedZone.name;
    const zoneId = selectedZone.id;
    const accountId = selectedZone.account?.id || accounts?.[0]?.id || '';
    const miniappHost = NON_INTERACTIVE
      ? getArg('--miniapp-host', `app.${domain}`)
      : await prompter.ask('Mini App Subdomain FQDN', getArg('--miniapp-host', `app.${domain}`));
    const panelHost = NON_INTERACTIVE
      ? getArg('--panel-host', `panel.${domain}`)
      : await prompter.ask('Admin Panel Subdomain FQDN', getArg('--panel-host', `panel.${domain}`));

    let topology = getArg('--topology', '');
    if (!topology && !NON_INTERACTIVE) {
      const tChoice = await prompter.ask('Deployment Topology: [1] Public VPS Origin (Nginx+DNS) | [2] Cloudflare Tunnel (NAT/Local PC)', '1');
      topology = tChoice === '2' ? 'tunnel' : 'vps';
    }
    topology = topology || 'vps';

    let originIp = getArg('--origin-ip', process.env.ORIGIN_IPV4 || '');
    let originIpv6 = getArg('--origin-ipv6', process.env.ORIGIN_IPV6 || '');
    if (topology === 'vps' && !originIp && !NON_INTERACTIVE) {
      originIp = await prompter.ask('Origin Server Public IPv4');
      originIpv6 = await prompter.ask('Origin Server Public IPv6 (optional)', '');
    }

    const hosts = Array.from(new Set([domain, `www.${domain}`, miniappHost, panelHost]));

    // Step 3: Explicit Consent Plan Gate
    console.log('\n=== Step 3: Provisioning Plan (Consent Gate) ===');
    console.log(`  Account ID : ${accountId || 'n/a'}`);
    console.log(`  Zone       : ${domain} (${zoneId})`);
    console.log(`  Topology   : ${topology}`);
    console.log(`  Hostnames  : ${hosts.join(', ')}`);
    console.log(`  Origin     : ${topology === 'tunnel' ? 'Cloudflare Tunnel (*.cfargotunnel.com)' : `${originIp}${originIpv6 ? ` / ${originIpv6}` : ''}`}`);
    console.log('  Edge Rules : SSL Full (Strict), Always HTTPS, TLS >= 1.2, HTTP/3, Brotli, Cache Rules (3)\n');

    const consentDns = await prompter.confirm(`Create/update DNS records for ${hosts.join(', ')}?`);
    const consentEdge = await prompter.confirm('Apply Cloudflare SSL/TLS Full (Strict), Speed Settings & Cache Rules?');
    const consentTunnel = topology === 'tunnel' ? await prompter.confirm(`Create Cloudflare Tunnel "subflow-${domain}"?`) : false;
    const consentLocal = await prompter.confirm(`Render Nginx configs into infra/nginx/generated/ for ${domain}?`);

    // Step 4: Execute consented provisioning 0-to-100%
    const state = {
      updatedAt: new Date().toISOString(),
      accountId,
      zoneId,
      domain,
      miniappHost,
      panelHost,
      topology,
      dnsRecordIds: [],
      tunnelId: null,
    };

    let tunnelCnameTarget = '';
    if (consentTunnel && accountId) {
      const existingTunnels = await cfRequest(token, 'GET', `/accounts/${accountId}/cfd_tunnel?name=subflow-${encodeURIComponent(domain)}&is_deleted=false`).catch(() => []);
      if (Array.isArray(existingTunnels) && existingTunnels[0]?.id) {
        state.tunnelId = existingTunnels[0].id;
        console.log(`Reusing existing Cloudflare Tunnel: ${state.tunnelId}`);
      } else {
        const tunnelSecret = crypto.randomBytes(32).toString('base64');
        const createdTunnel = await cfRequest(token, 'POST', `/accounts/${accountId}/cfd_tunnel`, {
          name: `subflow-${domain}`,
          tunnel_secret: tunnelSecret,
          config_src: 'cloudflare',
        });
        state.tunnelId = createdTunnel.id;
        console.log(`Created Cloudflare Tunnel: ${state.tunnelId}`);
      }
      tunnelCnameTarget = `${state.tunnelId}.cfargotunnel.com`;

      const port = envMap.get('PORT') || '3000';
      await cfRequest(token, 'PUT', `/accounts/${accountId}/cfd_tunnel/${state.tunnelId}/configurations`, {
        config: {
          ingress: [
            { hostname: miniappHost, service: `http://127.0.0.1:${port}` },
            { hostname: panelHost, service: `http://127.0.0.1:${port}` },
            { hostname: domain, service: `http://127.0.0.1:${port}` },
            { service: 'http_status:404' },
          ],
        },
      });
      console.log('Configured Cloudflare Tunnel ingress routing.');
      try {
        const tunnelToken = await cfRequest(token, 'GET', `/accounts/${accountId}/cfd_tunnel/${state.tunnelId}/token`);
        if (typeof tunnelToken === 'string' && tunnelToken.trim()) {
          if (!NON_INTERACTIVE && process.stdout.isTTY) {
            console.log('\nConnect this machine to your Cloudflare Tunnel by running:');
            console.log(`  cloudflared tunnel run --token "${tunnelToken.trim()}"`);
            console.log(`  (Or install as service: cloudflared service install "${tunnelToken.trim()}")\n`);
          } else {
            console.log('Cloudflare Tunnel token ready; run `cloudflared tunnel run --token <TOKEN>` from Zero Trust or an interactive terminal.');
          }
        }
      } catch {
        console.log('NOTE: Retrieve your Cloudflare Tunnel run token from Cloudflare Zero Trust -> Tunnels to start cloudflared.');
      }
    }

    if (consentDns) {
      const existingRecs = await cfRequest(token, 'GET', `/zones/${zoneId}/dns_records?per_page=100`);
      const desiredRecs = [];
      if (topology === 'tunnel' && tunnelCnameTarget) {
        for (const h of hosts) desiredRecs.push({ type: 'CNAME', name: h, content: tunnelCnameTarget, proxied: true });
      } else {
        if (originIp) {
          for (const h of hosts) desiredRecs.push({ type: 'A', name: h, content: originIp, proxied: true });
        }
        if (originIpv6) {
          for (const h of hosts) desiredRecs.push({ type: 'AAAA', name: h, content: originIpv6, proxied: true });
        }
      }
      for (const rec of desiredRecs) {
        const match = existingRecs.find((r) => r.type === rec.type && r.name === rec.name);
        if (match) {
          const updated = await cfRequest(token, 'PUT', `/zones/${zoneId}/dns_records/${match.id}`, { ...rec, ttl: 1 });
          state.dnsRecordIds.push(updated.id);
        } else {
          const created = await cfRequest(token, 'POST', `/zones/${zoneId}/dns_records`, { ...rec, ttl: 1 });
          state.dnsRecordIds.push(created.id);
        }
      }
      console.log(`Synced ${desiredRecs.length} DNS records.`);
    }

    if (consentEdge) {
      await cfRequest(token, 'PATCH', `/zones/${zoneId}/settings/ssl`, { value: 'strict' });
      await cfRequest(token, 'PATCH', `/zones/${zoneId}/settings/always_use_https`, { value: 'on' });
      await cfRequest(token, 'PATCH', `/zones/${zoneId}/settings/min_tls_version`, { value: '1.2' });
      const speedResults = await Promise.all([
        cfOptional(token, 'http3', 'PATCH', `/zones/${zoneId}/settings/http3`, { value: 'on' }),
        cfOptional(token, '0rtt', 'PATCH', `/zones/${zoneId}/settings/0rtt`, { value: 'on' }),
        cfOptional(token, 'brotli', 'PATCH', `/zones/${zoneId}/settings/brotli`, { value: 'on' }),
        cfOptional(token, 'early_hints', 'PATCH', `/zones/${zoneId}/settings/early_hints`, { value: 'on' }),
        cfOptional(token, 'smart_tiered_cache', 'PATCH', `/zones/${zoneId}/cache/tiered_cache_smart_topology_enable`, { value: 'on' }),
      ]);
      const cacheRes = await syncCacheRules(token, zoneId, {
        appName: envMap.get('APP_NAME') || 'SubFlow',
        miniappHost,
        panelHost,
      });
      console.log('Applied Cloudflare SSL/TLS Strict, speed settings & cache rules:', {
        speedOk: speedResults.filter((r) => r.ok).length,
        cacheRules: cacheRes,
      });
    }

    if (consentLocal) {
      const files = renderNginxConfigs({ domain, miniappHost, panelHost });
      console.log(`Rendered Nginx templates (${files.length} files) in infra/nginx/generated/.`);
    }

    saveState(state);
    const checks = await verifyDomainHealth(hosts);
    console.log('\n=== Provisioning Complete ===');
    console.log(JSON.stringify({ ok: true, stateFile: STATE_FILE, verification: checks }, null, 2));
  } finally {
    prompter.close();
  }
}

void main();
