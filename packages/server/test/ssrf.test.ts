import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isSafeProviderHttpUrl,
  resolveAndValidateSafeUrl,
  safeFetchWithRedirectGuard,
} from '../src/providers/http-helpers.js';

test('SSRF URL syntax guard blocks private IPv4, IPv6, IPv4-mapped IPv6, NAT64, and loopback by default', () => {
  const blockedUrls = [
    'http://127.0.0.1:2053',
    'http://10.0.0.1:8080',
    'http://172.16.5.4/api',
    'http://192.168.1.10/api',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.10/api',
    'http://224.0.0.1/api',
    'http://[::1]:8080',
    'http://[::ffff:127.0.0.1]/api',
    'http://[::ffff:10.0.0.5]/api',
    'http://[0:0:0:0:0:ffff:192.168.1.1]/api',
    'http://[::ffff:7f00:1]/api',
    'http://[64:ff9b::10.0.0.1]/api',
    'http://[64:ff9b::127.0.0.1]/api',
    'http://[fe80::1]/api',
    'http://[fc00::1]/api',
    'http://[ff02::1]/api',
    'https://user:pass@panel.example.com',
    'file:///etc/passwd',
  ];

  for (const url of blockedUrls) {
    assert.equal(isSafeProviderHttpUrl(url), false, `Expected blocked SSRF URL: ${url}`);
  }

  assert.equal(isSafeProviderHttpUrl('https://panel.example.com:2053'), true);
  assert.equal(isSafeProviderHttpUrl('http://127.0.0.1:2053', { allowLoopback: true, blockedPorts: [3000] }), true);
  assert.equal(isSafeProviderHttpUrl('http://127.0.0.1:3000', { allowLoopback: true, blockedPorts: [3000] }), false);
});

test('resolveAndValidateSafeUrl rejects DNS rebinding to private or mapped IPv6 addresses', async () => {
  await assert.rejects(
    resolveAndValidateSafeUrl('https://rebind.attacker.example/api', {
      lookup: async () => [{ address: '10.10.1.5', family: 4 }],
    }),
    /شبکه خصوصی|غیرمجاز/,
  );

  await assert.rejects(
    resolveAndValidateSafeUrl('https://rebind6.attacker.example/api', {
      allowLoopback: true,
      lookup: async () => [{ address: '::ffff:127.0.0.1', family: 6 }],
    }),
    /شبکه خصوصی|غیرمجاز/,
  );

  await assert.rejects(
    resolveAndValidateSafeUrl('https://dual.attacker.example/api', {
      lookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '64:ff9b::192.168.1.1', family: 6 },
      ],
    }),
    /شبکه خصوصی|غیرمجاز/,
  );

  const ok = await resolveAndValidateSafeUrl('https://panel.example.com/api', {
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  assert.deepEqual(ok.addresses, [{ address: '93.184.216.34', family: 4 }]);
});

test('safeFetchWithRedirectGuard strips sensitive credentials across cross-origin redirects and blocks internal targets', async () => {
  const seenCalls: Array<{ url: string; headers: Record<string, string> }> = [];

  const mockFetch = async (url: string, init: RequestInit): Promise<Response> => {
    const hdrObj: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => {
      hdrObj[k.toLowerCase()] = v;
    });
    seenCalls.push({ url, headers: hdrObj });

    if (seenCalls.length === 1) {
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://cdn.other-origin.example/public' },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await safeFetchWithRedirectGuard(
    'https://panel.origin.example/api/info',
    {
      method: 'GET',
      headers: {
        Authorization: 'Bearer super-secret',
        Cookie: 'sid=secret',
        'X-API-Key': 'api-key-secret',
        'X-CSRF-Token': 'csrf-secret',
        'X-Panel-Custom-Secret': 'custom-secret',
        Accept: 'application/json',
      },
    },
    3,
    {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: mockFetch,
      extraSensitiveHeaders: ['X-Panel-Custom-Secret'],
    },
  );

  assert.equal(res.status, 200);
  assert.equal(seenCalls.length, 2);
  assert.equal(seenCalls[0]!.headers['authorization'], 'Bearer super-secret');
  assert.equal(seenCalls[1]!.headers['authorization'], undefined);
  assert.equal(seenCalls[1]!.headers['cookie'], undefined);
  assert.equal(seenCalls[1]!.headers['x-api-key'], undefined);
  assert.equal(seenCalls[1]!.headers['x-csrf-token'], undefined);
  assert.equal(seenCalls[1]!.headers['x-panel-custom-secret'], undefined);
  assert.equal(seenCalls[1]!.headers['accept'], 'application/json');

  // Redirect into internal metadata IP must be blocked
  await assert.rejects(
    safeFetchWithRedirectGuard(
      'https://panel.origin.example/api/info',
      { method: 'GET' },
      3,
      {
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest' } }),
      },
    ),
    /مسدود/,
  );
});
