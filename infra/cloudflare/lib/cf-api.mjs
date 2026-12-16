import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const CF_API_BASE = 'https://api.cloudflare.com/client/v4';

export class CloudflareApiClient {
  constructor(opts = {}) {
    this.token = (opts.token || process.env.CLOUDFLARE_API_TOKEN || '').trim();
    this.accountId = (opts.accountId || process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  }

  assertAuth() {
    if (!this.token) {
      throw new Error('Missing CLOUDFLARE_API_TOKEN environment variable (or --token flag).');
    }
  }

  async request(method, reqPath, opts = {}) {
    this.assertAuth();
    const url = new URL(`${CF_API_BASE}${reqPath}`);
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
      }
    }
    const headers = new Headers(opts.headers || {});
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    let body = opts.body;
    if (
      body !== undefined &&
      body !== null &&
      typeof body !== 'string' &&
      !(body instanceof FormData) &&
      !(body instanceof Uint8Array) &&
      !(body instanceof ArrayBuffer)
    ) {
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
      body = JSON.stringify(body);
    }

    const res = await fetch(url.toString(), { method, headers, body });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    if (!res.ok || (parsed && typeof parsed === 'object' && parsed.success === false)) {
      const errDetail =
        parsed && typeof parsed === 'object' && Array.isArray(parsed.errors)
          ? parsed.errors.map((e) => `[${e.code}] ${e.message}`).join('; ')
          : text.slice(0, 400);
      throw new Error(`Cloudflare API ${method} ${reqPath} failed (${res.status}): ${errDetail}`);
    }
    return parsed && typeof parsed === 'object' && 'result' in parsed ? parsed.result : parsed;
  }

  async resolveAccountId() {
    if (this.accountId) return this.accountId;
    const accounts = await this.request('GET', '/accounts');
    if (!Array.isArray(accounts) || accounts.length === 0) {
      throw new Error('No Cloudflare accounts accessible with this API token.');
    }
    if (accounts.length > 1) {
      throw new Error(
        `Multiple Cloudflare accounts (${accounts.map((a) => `${a.name}:${a.id}`).join(', ')}); pass --account-id or set CLOUDFLARE_ACCOUNT_ID.`,
      );
    }
    this.accountId = accounts[0].id;
    return this.accountId;
  }

  async ensureD1Database(name, locationHint = 'weur') {
    const acc = await this.resolveAccountId();
    const list = await this.request('GET', `/accounts/${acc}/d1/database`);
    const existing = Array.isArray(list) ? list.find((d) => d.name === name) : null;
    if (existing) return existing;
    return this.request('POST', `/accounts/${acc}/d1/database`, {
      body: { name, primary_location_hint: locationHint },
    });
  }

  async d1Query(databaseId, sql, params) {
    const acc = await this.resolveAccountId();
    return this.request('POST', `/accounts/${acc}/d1/database/${databaseId}/query`, {
      body: params && params.length > 0 ? { sql, params } : { sql },
    });
  }

  async d1Batch(databaseId, statements) {
    const acc = await this.resolveAccountId();
    return this.request('POST', `/accounts/${acc}/d1/database/${databaseId}/query`, {
      body: { batch: statements },
    });
  }

  async d1ImportSql(databaseId, sqlText) {
    const acc = await this.resolveAccountId();
    const etag = crypto.createHash('md5').update(sqlText, 'utf8').digest('hex');
    const init = await this.request('POST', `/accounts/${acc}/d1/database/${databaseId}/import`, {
      body: { action: 'init', etag },
    });
    if (init.status === 'complete') return init;

    let filename = init.filename;
    if (init.upload_url) {
      const upRes = await fetch(init.upload_url, {
        method: 'PUT',
        body: sqlText,
      });
      if (!upRes.ok) {
        throw new Error(`D1 import R2 upload failed (${upRes.status}): ${await upRes.text()}`);
      }
      const resEtag = (upRes.headers.get('etag') || '').replace(/"/g, '');
      if (resEtag && resEtag !== etag) {
        throw new Error(`D1 import etag mismatch: expected ${etag}, got ${resEtag}`);
      }
    }

    let state = await this.request('POST', `/accounts/${acc}/d1/database/${databaseId}/import`, {
      body: { action: 'ingest', etag, filename },
    });

    while (state.status === 'active') {
      await new Promise((r) => setTimeout(r, 1200));
      state = await this.request('POST', `/accounts/${acc}/d1/database/${databaseId}/import`, {
        body: { action: 'poll', current_bookmark: state.at_bookmark },
      });
    }
    if (!state.success && state.error) {
      throw new Error(`D1 import failed: ${state.error}`);
    }
    return state;
  }

  async d1ExportSql(databaseId, opts = {}) {
    const acc = await this.resolveAccountId();
    let state = await this.request('POST', `/accounts/${acc}/d1/database/${databaseId}/export`, {
      body: {
        output_format: 'polling',
        dump_options: {
          compatibility: opts.compatibility || 'd1',
          ...(opts.noData ? { no_data: true } : {}),
          ...(opts.noSchema ? { no_schema: true } : {}),
          ...(opts.tables?.length ? { tables: opts.tables } : {}),
        },
      },
    });
    while (state.status === 'active') {
      await new Promise((r) => setTimeout(r, 1000));
      state = await this.request('POST', `/accounts/${acc}/d1/database/${databaseId}/export`, {
        body: { output_format: 'polling', current_bookmark: state.at_bookmark },
      });
    }
    const signedUrl = state?.result?.signed_url;
    if (!signedUrl) {
      throw new Error(`D1 export finished without signed_url: ${JSON.stringify(state)}`);
    }
    const dlRes = await fetch(signedUrl);
    if (!dlRes.ok) {
      throw new Error(`Failed downloading D1 export (${dlRes.status})`);
    }
    return dlRes.text();
  }

  async uploadWorkerAssets(scriptName, assetsDir) {
    const acc = await this.resolveAccountId();
    const manifest = {};
    const filesByHash = new Map();

    const walk = (dir, prefix = '') => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        const rel = `${prefix}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(abs, rel);
          continue;
        }
        // Skip pre-compressed .br/.gz siblings (Cloudflare edge applies compression automatically)
        if (entry.name.endsWith('.br') || entry.name.endsWith('.gz')) continue;
        const buf = fs.readFileSync(abs);
        const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 32);
        manifest[rel] = { hash, size: buf.byteLength };
        filesByHash.set(hash, { buf, rel });
      }
    };
    walk(assetsDir);

    const session = await this.request(
      'POST',
      `/accounts/${acc}/workers/scripts/${scriptName}/assets-upload-session`,
      { body: { manifest } },
    );

    let completionJwt = session.jwt;
    const buckets = Array.isArray(session.buckets) ? session.buckets : [];
    for (const bucket of buckets) {
      const form = new FormData();
      for (const h of bucket) {
        const fileObj = filesByHash.get(h);
        if (!fileObj) continue;
        form.append(h, new Blob([fileObj.buf.toString('base64')], { type: 'application/octet-stream' }), h);
      }
      const uploadRes = await this.request(
        'POST',
        `/accounts/${acc}/workers/assets/upload`,
        {
          query: { base64: true },
          headers: { Authorization: `Bearer ${session.jwt}` },
          body: form,
        },
      );
      if (uploadRes?.jwt) {
        completionJwt = uploadRes.jwt;
      }
    }
    return { completionJwt, assetCount: Object.keys(manifest).length, bucketsUploaded: buckets.length };
  }

  async deployWorker({ scriptName, workerJsPath, metadata, assetsJwt }) {
    const acc = await this.resolveAccountId();
    const code = fs.readFileSync(workerJsPath);
    const finalMeta = {
      ...metadata,
      ...(assetsJwt
        ? {
            assets: {
              ...(metadata.assets || {}),
              jwt: assetsJwt,
            },
          }
        : {}),
    };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(finalMeta)], { type: 'application/json' }));
    form.append(
      finalMeta.main_module || 'worker.js',
      new Blob([code], { type: 'application/javascript+module' }),
      finalMeta.main_module || 'worker.js',
    );
    const result = await this.request('PUT', `/accounts/${acc}/workers/scripts/${scriptName}`, {
      body: form,
    });
    return result;
  }

  async putWorkerSecret(scriptName, name, text) {
    const acc = await this.resolveAccountId();
    return this.request('PUT', `/accounts/${acc}/workers/scripts/${scriptName}/secrets`, {
      body: { name, text, type: 'secret_text' },
    });
  }

  async enableWorkersDevSubdomain(scriptName) {
    const acc = await this.resolveAccountId();
    await this.request('POST', `/accounts/${acc}/workers/scripts/${scriptName}/subdomain`, {
      body: { enabled: true },
    });
    const sub = await this.request('GET', `/accounts/${acc}/workers/subdomain`).catch(() => null);
    return sub?.subdomain ? `https://${scriptName}.${sub.subdomain}.workers.dev` : null;
  }
}
