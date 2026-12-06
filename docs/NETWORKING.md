# Networking, Firewall, TLS & Reverse Proxy Guide (`docs/NETWORKING.md`)

> **Language / زبان:** **English** | [**🇮🇷 راهنمای فارسی (fa/NETWORKING.fa.md)**](./fa/NETWORKING.fa.md)

SubFlow supports two production-hardened edge topologies behind Cloudflare:
1. **Public VPS Origin (Nginx + Origin CA / Let's Encrypt + UFW Cloudflare Allowlist)**
2. **Zero-Open-Port Cloudflare Tunnel (`cloudflared`)** — ideal for NAT/CGNAT VPSs, residential connections, and local workstations.

---

## 1. Port & Firewall Matrix

| Port / Proto | Direction | Public VPS (Nginx + CF) | Tunnel (`cloudflared`) | Notes |
| :--- | :--- | :--- | :--- | :--- |
| `22/tcp` | Inbound | Allow (Admin SSH IPs) | Allow if remote SSH | Never lock yourself out before enabling firewall |
| `80/tcp` | Inbound | Cloudflare IPs only (`sync-cloudflare-ips.sh`) | Closed / Blocked | Used for HTTP->HTTPS redirect & optional ACME challenge |
| `443/tcp` | Inbound | Cloudflare IPs only (`sync-cloudflare-ips.sh`) | Closed / Blocked | Terminates TLS at Nginx (`Full (Strict)`) |
| `3000/tcp` | Loopback | `127.0.0.1` only (`HOST=127.0.0.1`) | `127.0.0.1` only | Never expose Node port `3000` directly to the internet |
| `443/tcp, 7844/udp` | Outbound | Allow (`api.telegram.org`, panel APIs) | Allow (`cloudflared` edge) | Outbound only |

### Firewall Examples

- **Ubuntu UFW (Public VPS behind Cloudflare)**: By default the installer preserves detected SSH ports and allows `80,443/tcp`. To lock `80,443/tcp` strictly to Cloudflare IPv4/IPv6 ranges, run `sudo CLOUDFLARE_ONLY_UFW=true bash infra/scripts/sync-cloudflare-ips.sh` (which also maintains `/etc/nginx/conf.d/01-cloudflare-realip.inc`).
- **Windows Firewall (Local Tunnel)**: Keep inbound public traffic blocked; `cloudflared` initiates outbound-only encrypted QUIC/HTTP2 connections.

---

## 2. DNS Record Topology

| Record | Name | Target (VPS Mode) | Target (Tunnel Mode) | Cloudflare Proxy |
| :--- | :--- | :--- | :--- | :--- |
| `A` / `CNAME` | `@` (`example.com`) | `<ORIGIN_IPV4>` | `<TUNNEL_ID>.cfargotunnel.com` | **Proxied (Orange)** |
| `A` / `CNAME` | `www` | `<ORIGIN_IPV4>` | `<TUNNEL_ID>.cfargotunnel.com` | **Proxied (Orange)** |
| `A` / `CNAME` | `app` (`MINIAPP_DOMAIN`) | `<ORIGIN_IPV4>` | `<TUNNEL_ID>.cfargotunnel.com` | **Proxied (Orange)** |
| `A` / `CNAME` | `panel` (`PANEL_DOMAIN`) | `<ORIGIN_IPV4>` | `<TUNNEL_ID>.cfargotunnel.com` | **Proxied (Orange)** |

---

## 3. SSL/TLS & Edge Rules

- **SSL/TLS Encryption Mode**: **Full (Strict)** (`strict`). Never use `Flexible`.
- **Origin Certificate**: Issue a 15-year Cloudflare Origin CA certificate (`example.com, *.example.com`) at `/etc/ssl/cloudflare/<domain>.pem` (`0644`) and `/etc/ssl/cloudflare/<domain>.key` (`0600`), or use Let's Encrypt Certbot via `/.well-known/acme-challenge/`.
- **Minimum TLS Version**: `TLS 1.2` + **Always Use HTTPS**: `On`.
- **Caching Rules**:
  - Cache `/assets/*` (immutable hashed Vite bundles & fonts).
  - **Bypass cache** on `/api/*`, `/wh/*`, `/setup`, and `panel.<domain>` (so authenticated Admin/Setup sessions and webhooks are never cached at edge!).

---

## 4. Reverse Proxy Configuration

### Nginx Templates (`infra/nginx/`)

Run `./scripts/provision.sh` to generate domain-bound files into `infra/nginx/generated/`:
- `00-subflow-common.conf` — `server_tokens off`, `real_ip_header CF-Connecting-IP`, keepalive upstream `subflow_backend` (`127.0.0.1:3000`), shared-VPN-safe `limit_req_zone` rules, and default `444` catch-all dropping direct-IP scans.
- `<root-domain>.conf` — Empty `200` HTML stealth root with `frame-ancestors 'none'`.
- `<miniapp-domain>.conf` — Serves `packages/web-miniapp/dist` with `.br`/`.gz` pre-compression, SHA-256 CSP (no `'unsafe-inline'`), and proxies `/api/miniapp/*` + `/wh/*`.
- `<panel-domain>.conf` — Serves `packages/web-admin/dist`, applies strict `admin_login` (`5r/m`) rate limits, and proxies `/api/admin/*`, `/setup`, and `/api/setup/*`.

If forwarding WebSocket or SSE streaming routes behind Nginx or Caddy:
```nginx
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_buffering off;
proxy_read_timeout 300s;
```

### Alternative Caddyfile Example

```caddyfile
app.example.com {
  encode zstd gzip
  handle /api/* {
    reverse_proxy 127.0.0.1:3000
  }
  handle /wh/* {
    reverse_proxy 127.0.0.1:3000
  }
  handle {
    root * /opt/subflow/packages/web-miniapp/dist
    try_files {path} /index.html
    file_server
  }
}

panel.example.com {
  encode zstd gzip
  handle /api/* {
    reverse_proxy 127.0.0.1:3000
  }
  handle /setup* {
    reverse_proxy 127.0.0.1:3000
  }
  handle {
    root * /opt/subflow/packages/web-admin/dist
    try_files {path} /index.html
    file_server
  }
}
```

---

## 5. NAT / CGNAT Traversal via Cloudflare Tunnel

For servers behind residential routers, CGNAT, or strict enterprise NAT:
1. Install [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/).
2. Run `./scripts/provision.sh --topology tunnel` to create the tunnel and configure ingress rules (`miniappHost`, `panelHost`, `domain` -> `http://127.0.0.1:3000`).
3. Run the tunnel connector using the token from Cloudflare Zero Trust Dashboard (`cloudflared tunnel run --token <TOKEN>`).
4. Keep `HOST=127.0.0.1` so the Node server never listens on external network interfaces.
