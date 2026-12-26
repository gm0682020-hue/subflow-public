import assert from 'node:assert/strict';
import test from 'node:test';
import { subscriptions } from '../src/db/schema.js';
import { ProviderRegistry } from '../src/providers/registry.js';
import { ResilientProviderProxy, UpstreamHttpError } from '../src/providers/resilience.js';
import { SolidLayerAdapter } from '../src/providers/solidlayer/adapter.js';
import type { ISolidLayerClient } from '../src/providers/solidlayer/client.js';
import { SubscriptionService } from '../src/services/subscription.service.js';
import { UserService } from '../src/services/user.service.js';
import { createTestDb } from './helpers/test-env.js';

function stubSolidLayerClient(
  healthCheck: ISolidLayerClient['healthCheck'],
): ISolidLayerClient {
  return {
    healthCheck,
    listServices: async () => [],
    listSubscriptions: async () => ({ items: [], total: 0 }),
    getSubscriptionByUsername: async () => null,
    createSubscription: async () => {
      throw new Error('unused');
    },
    updateSubscription: async () => {
      throw new Error('unused');
    },
    resetSubscriptionUsage: async () => {
      throw new Error('unused');
    },
    enableSubscription: async () => {
      throw new Error('unused');
    },
    disableSubscription: async () => {
      throw new Error('unused');
    },
    revokeSubscription: async () => {
      throw new Error('unused');
    },
    getSubscriptionLinks: async () => ({ links: [] }),
  } as ISolidLayerClient;
}

test('SolidLayerAdapter healthCheck preserves timeout/auth classification and proxy does not retry probes', async () => {
  let calls = 0;
  const timeoutAdapter = new SolidLayerAdapter(
    stubSolidLayerClient(async () => {
      calls += 1;
      return { ok: false, error: 'The operation was aborted due to timeout', errorCode: 'timeout' };
    }),
  );
  const proxy = new ResilientProviderProxy(timeoutAdapter);
  proxy.setMaxRetries(2);
  const res = await proxy.healthCheck();
  assert.equal(res.ok, false);
  assert.equal(calls, 1, 'healthCheck must not amplify retries on slow upstreams');
  const errs = proxy.getRecentErrors();
  assert.equal(errs[0]?.code, 'upstream_timeout');

  const authAdapter = new SolidLayerAdapter(
    stubSolidLayerClient(async () => ({
      ok: false,
      error: 'Invalid API key',
      status: 401,
      errorCode: 'auth',
    })),
  );
  const authProxy = new ResilientProviderProxy(authAdapter);
  const authRes = await authProxy.healthCheck();
  assert.equal(authRes.ok, false);
  assert.equal(authProxy.getRecentErrors()[0]?.code, 'upstream_auth_failed');
});

test('SubscriptionService skips expired trials and negative-caches upstream_not_found without polluting recentErrors', async () => {
  const conn = createTestDb();
  try {
    const userService = new UserService(conn.db);
    userService.upsertTelegramUser({ id: 5050, username: 'tester' });
    const now = Date.now();
    conn.db
      .insert(subscriptions)
      .values([
        {
          userId: 5050,
          isTrial: 1,
          providerKey: 'solidlayer',
          upstreamId: 'expired_trial_1',
          subscriptionUrl: 'https://sub.example/exp',
          label: 'Expired Trial',
          cachedStatus: 'expired',
          cachedUsedBytes: 0,
          cachedTotalBytes: 1024 ** 3,
          cachedExpiresAt: now - 3600_000,
          createdAt: now - 86_400_000,
          updatedAt: now - 3600_000,
        },
        {
          userId: 5050,
          isTrial: 1,
          providerKey: 'solidlayer',
          upstreamId: 'deleted_trial_2',
          subscriptionUrl: 'https://sub.example/del',
          label: 'Deleted Trial',
          cachedStatus: 'disabled',
          cachedUsedBytes: 0,
          cachedTotalBytes: 1024 ** 3,
          cachedExpiresAt: now - 3600_000,
          createdAt: now - 86_400_000,
          updatedAt: now - 3600_000,
        },
      ])
      .run();

    const fetchedIds: string[] = [];
    const adapter = new SolidLayerAdapter(
      stubSolidLayerClient(async () => ({ ok: true, admin: { username: 'ops' } })),
    );
    const registry = new ProviderRegistry();
    registry.register({
      ...adapter,
      capabilities: adapter.capabilities,
      healthCheck: adapter.healthCheck.bind(adapter),
      createSubscription: adapter.createSubscription.bind(adapter),
      renewSubscription: adapter.renewSubscription.bind(adapter),
      getSubscriptionStatus: async (id: string) => {
        fetchedIds.push(id);
        throw new UpstreamHttpError(404, `Subscription ${id} not found`);
      },
    });

    const subService = new SubscriptionService(conn.db, registry);
    await subService.listUserSubscriptions(5050);
    assert.deepEqual(fetchedIds, ['deleted_trial_2'], 'already-expired trial must be skipped');

    await subService.listUserSubscriptions(5050);
    assert.deepEqual(fetchedIds, ['deleted_trial_2'], '404 trial must be negative-cached');
    assert.equal(
      registry.get('solidlayer').getRecentErrors().length,
      0,
      'upstream_not_found must not pollute provider recentErrors',
    );
  } finally {
    conn.close();
  }
});
