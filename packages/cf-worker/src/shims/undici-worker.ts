/**
 * Lightweight Worker shim replacing undici inside shared provider adapters.
 * Cloudflare Workers provides native global fetch with built-in TLS and egress protection.
 */
export class Agent {
  async close(): Promise<void> {}
}

export async function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

export default { Agent, fetch };
