import { scrubSecretString } from '../core/logging/logger.js';

export interface RegisterTelegramWebhookOptions {
  botToken: string;
  miniappDomain?: string;
  publicUrl?: string;
  webhookPathSecret: string;
  webhookSecret?: string;
  menuLabel?: string;
  maxConnections?: number;
  fetchImpl?: typeof fetch;
}

export interface RegisterTelegramWebhookResult {
  ok: boolean;
  skipped?: boolean;
  webhookUrl?: string;
  detail: string;
}

export function resolveTelegramTargetHost(opts: { miniappDomain?: string; publicUrl?: string }): string {
  const mini = (opts.miniappDomain ?? '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (mini && mini !== 'app.example.com') {
    return mini;
  }
  const pub = (opts.publicUrl ?? '').trim();
  if (pub) {
    try {
      const host = new URL(pub).host;
      if (host && host !== 'app.example.com') {
        return host;
      }
    } catch {
      // Ignore malformed PUBLIC_URL fallback
    }
  }
  return mini || '';
}

export async function registerTelegramWebhookAndMenu(
  opts: RegisterTelegramWebhookOptions,
): Promise<RegisterTelegramWebhookResult> {
  const botToken = opts.botToken.trim();
  const pathSecret = opts.webhookPathSecret.trim();
  const webhookSecret = (opts.webhookSecret ?? '').trim();
  const targetHost = resolveTelegramTargetHost({
    miniappDomain: opts.miniappDomain,
    publicUrl: opts.publicUrl,
  });

  if (!botToken || botToken.includes('PENDING_')) {
    return { ok: false, skipped: true, detail: 'TELEGRAM_BOT_TOKEN is not configured.' };
  }
  if (!pathSecret) {
    return { ok: false, skipped: true, detail: 'WEBHOOK_PATH_SECRET is missing.' };
  }
  if (!targetHost || targetHost === 'app.example.com' || targetHost === 'example.com') {
    return {
      ok: false,
      skipped: true,
      detail:
        'Webhook skipped because MINIAPP_DOMAIN is still set to example.com. Configure a real HTTPS domain and sync Nginx + webhook.',
    };
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const apiBase = `https://api.telegram.org/bot${botToken}`;
  const webhookUrl = `https://${targetHost}/wh/${pathSecret}`;
  const redactedUrl = `https://${targetHost}/wh/[REDACTED]`;

  try {
    const whRes = await doFetch(`${apiBase}/setWebhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: webhookUrl,
        ...(webhookSecret ? { secret_token: webhookSecret } : {}),
        max_connections: opts.maxConnections ?? 30,
        drop_pending_updates: false,
        allowed_updates: ['message', 'callback_query'],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const whJson = (await whRes.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (!whRes.ok || !whJson?.ok) {
      const errMsg = scrubSecretString(whJson?.description || `setWebhook HTTP ${whRes.status}`);
      return { ok: false, webhookUrl: redactedUrl, detail: errMsg };
    }

    const menuLabel = (opts.menuLabel ?? '').trim() || 'فروشگاه';
    await doFetch(`${apiBase}/setChatMenuButton`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        menu_button: {
          type: 'web_app',
          text: menuLabel,
          web_app: { url: `https://${targetHost}` },
        },
      }),
      signal: AbortSignal.timeout(8_000),
    }).catch(() => null);

    return {
      ok: true,
      webhookUrl: redactedUrl,
      detail: `Webhook & WebApp menu registered for https://${targetHost}`,
    };
  } catch (err) {
    return {
      ok: false,
      webhookUrl: redactedUrl,
      detail: scrubSecretString(err instanceof Error ? err.message : 'Telegram setWebhook request failed'),
    };
  }
}
