/**
 * Optional Cloudflare Worker for privacy-preserving anonymous install counting.
 * Deploy with KV binding `INSTALL_STATS_KV` and set SUBFLOW_TELEMETRY_URL / SUBFLOW_COUNTER_URL.
 * Zero PII is stored; daily IP hashes only prevent duplicate hits in the same 24h window.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const kv = env.INSTALL_STATS_KV;
    if (!kv) {
      return Response.json({ error: 'Missing INSTALL_STATS_KV binding' }, { status: 500 });
    }

    if (request.method === 'POST' && url.pathname === '/hit') {
      const ip = request.headers.get('CF-Connecting-IP') || '0.0.0.0';
      const day = new Date().toISOString().slice(0, 10);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${day}:${ip}`));
      const ipHash = Array.from(new Uint8Array(digest))
        .slice(0, 12)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      const dedupeKey = `seen:${day}:${ipHash}`;
      const already = await kv.get(dedupeKey);
      let count = Number((await kv.get('total_installs')) || '0') || 0;
      if (!already) {
        count += 1;
        await Promise.all([
          kv.put(dedupeKey, '1', { expirationTtl: 86400 }),
          kv.put('total_installs', String(count)),
        ]);
      }
      return Response.json({ ok: true, count });
    }

    const count = Number((await kv.get('total_installs')) || '0') || 0;
    return Response.json({
      schemaVersion: 1,
      label: 'installs',
      message: String(count),
      color: '0f766e',
      count,
    });
  },
};
