/**
 * Lightweight Worker shim for node:dns so shared http-helpers compiles cleanly.
 * Literal IPs bypass DNS; hostnames are resolved by Cloudflare Edge fetch itself.
 */
export const promises = {
  async lookup(_hostname: string) {
    return [{ address: '1.1.1.1', family: 4 }];
  },
};

export default { promises };
