import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Context } from 'hono';

export interface StaticFrontendsOptions {
  mode: 'auto' | 'true' | 'false';
  miniappDomain?: string;
  panelDomain: string;
  miniappDistDir?: string;
  adminDistDir?: string;
  hasNginxSiteConfigs?: () => boolean;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

function resolveWorkspaceDist(pkgName: string): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const fromDist = path.resolve(here, '../../../', pkgName, 'dist');
  if (fs.existsSync(fromDist)) return fromDist;
  return path.resolve('packages', pkgName, 'dist');
}

export function defaultHasSubflowNginxConfigs(): boolean {
  if (process.platform === 'win32') return false;
  try {
    return fs.existsSync('/etc/nginx/conf.d/00-subflow-common.conf');
  } catch {
    return false;
  }
}

function normalizeHost(rawHost?: string): string {
  const s = (rawHost ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    return end > 0 ? s.slice(0, end + 1) : s;
  }
  const idx = s.indexOf(':');
  return idx >= 0 ? s.slice(0, idx) : s;
}

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

function resolveSafeFile(rootDir: string, reqRelPath: string): string | null {
  const cleanRel = reqRelPath.replace(/^\/+/, '');
  if (!cleanRel || cleanRel.includes('..') || cleanRel.includes('\\') || cleanRel.includes('\0')) {
    return null;
  }
  const absRoot = path.resolve(rootDir);
  const target = path.resolve(absRoot, cleanRel);
  if (target !== absRoot && !target.startsWith(absRoot + path.sep)) {
    return null;
  }
  try {
    const st = fs.statSync(target);
    return st.isFile() ? target : null;
  } catch {
    return null;
  }
}

function serveFileResponse(c: Context, filePath: string, isImmutableAsset: boolean): Response {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
  const body = fs.readFileSync(filePath);
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Length': String(body.byteLength),
    'Cache-Control': isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-store, private',
    'X-Content-Type-Options': 'nosniff',
  };
  return new Response(c.req.method === 'HEAD' ? null : body, { status: 200, headers });
}

export function createStaticFrontendHandler(opts: StaticFrontendsOptions) {
  const miniappDistDir = opts.miniappDistDir ?? resolveWorkspaceDist('web-miniapp');
  const adminDistDir = opts.adminDistDir ?? resolveWorkspaceDist('web-admin');
  const panelHost = opts.panelDomain.trim().toLowerCase();
  const miniappHost = (opts.miniappDomain ?? '').trim().toLowerCase();
  const hasNginx = opts.hasNginxSiteConfigs ?? defaultHasSubflowNginxConfigs;

  return (c: Context): Response | null => {
    if (opts.mode === 'false') return null;
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return null;

    const reqPath = c.req.path;
    if (
      reqPath.startsWith('/api/') ||
      reqPath.startsWith('/wh/') ||
      reqPath.startsWith('/internal/') ||
      reqPath.startsWith('/setup')
    ) {
      return null;
    }

    if (
      /(?:\.\.|%2e|\\|%5c|%00)/i.test(c.req.url) ||
      reqPath.includes('..') ||
      reqPath.includes('\\')
    ) {
      return null;
    }

    const reqHost = normalizeHost(c.req.header('host'));
    const loopback = isLoopbackHost(reqHost);
    if (opts.mode === 'auto') {
      const enabled = process.platform === 'win32' || loopback || !hasNginx();
      if (!enabled) return null;
    }

    const tryDirs: string[] = [];
    let strippedPath = reqPath;
    let spaFallbackDir: string | null = null;

    if (reqHost && reqHost === panelHost) {
      tryDirs.push(adminDistDir);
      spaFallbackDir = adminDistDir;
    } else if (reqHost && miniappHost && reqHost === miniappHost) {
      tryDirs.push(miniappDistDir);
      spaFallbackDir = miniappDistDir;
    } else if (loopback || !reqHost) {
      const isPanelPath = reqPath === '/panel' || reqPath.startsWith('/panel/');
      let refererIsPanel = false;
      const refHeader = c.req.header('referer');
      if (refHeader) {
        try {
          const refPath = new URL(refHeader).pathname;
          refererIsPanel = refPath === '/panel' || refPath.startsWith('/panel/');
        } catch {
          refererIsPanel = false;
        }
      }
      if (isPanelPath) {
        strippedPath = reqPath === '/panel' ? '/' : reqPath.slice('/panel'.length) || '/';
        tryDirs.push(adminDistDir);
        spaFallbackDir = adminDistDir;
      } else if (refererIsPanel && (reqPath.startsWith('/assets/') || reqPath.startsWith('/fonts/'))) {
        tryDirs.push(adminDistDir, miniappDistDir);
        spaFallbackDir = null;
      } else if (reqPath.startsWith('/assets/') || reqPath.startsWith('/fonts/')) {
        tryDirs.push(miniappDistDir, adminDistDir);
        spaFallbackDir = null;
      } else {
        tryDirs.push(miniappDistDir);
        spaFallbackDir = miniappDistDir;
      }
    } else {
      return null;
    }

    const isImmutable = strippedPath.startsWith('/assets/') || strippedPath.startsWith('/fonts/');
    if (strippedPath !== '/' && !strippedPath.endsWith('/')) {
      for (const dir of tryDirs) {
        const file = resolveSafeFile(dir, strippedPath);
        if (file) {
          return serveFileResponse(c, file, isImmutable);
        }
      }
    }

    if (isImmutable || path.posix.extname(strippedPath)) {
      return null;
    }

    if (spaFallbackDir) {
      const indexFile = resolveSafeFile(spaFallbackDir, 'index.html');
      if (indexFile) {
        return serveFileResponse(c, indexFile, false);
      }
    }

    return null;
  };
}
