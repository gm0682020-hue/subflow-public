import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(PKG_ROOT, '../..');
const DIST_DIR = path.join(PKG_ROOT, 'dist');
const ASSETS_DIR = path.join(PKG_ROOT, 'dist-assets');

fs.mkdirSync(DIST_DIR, { recursive: true });
fs.rmSync(ASSETS_DIR, { recursive: true, force: true });
fs.mkdirSync(path.join(ASSETS_DIR, 'assets'), { recursive: true });

// 1. Bundle Worker entrypoint with esbuild + Workers Node.js compatibility
const result = await esbuild.build({
  entryPoints: [path.join(PKG_ROOT, 'src/index.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['workerd', 'worker', 'browser', 'module', 'import', 'default'],
  target: 'es2022',
  outfile: path.join(DIST_DIR, 'worker.js'),
  minify: true,
  sourcemap: false,
  metafile: true,
  external: [
    'node:crypto',
    'node:buffer',
    'node:stream',
    'node:util',
    'node:events',
    'node:net',
    'node:string_decoder',
    'node:assert',
    'node:path',
    'node:url',
    'node:async_hooks',
    'cloudflare:workers',
  ],
  alias: {
    undici: path.join(PKG_ROOT, 'src/shims/undici-worker.ts'),
    'node:dns': path.join(PKG_ROOT, 'src/shims/node-dns-worker.ts'),
    dns: path.join(PKG_ROOT, 'src/shims/node-dns-worker.ts'),
    qrcode: path.join(REPO_ROOT, 'node_modules/qrcode/lib/browser.js'),
  },
});

const outBytes = fs.statSync(path.join(DIST_DIR, 'worker.js')).size;

// 2. Stage unified Cloudflare Static Assets from built @subflow/web-miniapp and @subflow/web-admin
const miniappDist = path.join(REPO_ROOT, 'packages/web-miniapp/dist');
const adminDist = path.join(REPO_ROOT, 'packages/web-admin/dist');
if (!fs.existsSync(path.join(adminDist, 'index.html'))) {
  throw new Error('packages/web-admin/dist/index.html missing; run workspace build first.');
}

if (fs.existsSync(path.join(miniappDist, 'index.html'))) {
  fs.copyFileSync(path.join(miniappDist, 'index.html'), path.join(ASSETS_DIR, 'index.html'));
} else {
  fs.copyFileSync(path.join(adminDist, 'index.html'), path.join(ASSETS_DIR, 'index.html'));
}
fs.copyFileSync(path.join(adminDist, 'index.html'), path.join(ASSETS_DIR, 'panel-shell.html'));

const copyAssetsDir = (srcAssetsDir) => {
  if (!fs.existsSync(srcAssetsDir)) return 0;
  let copied = 0;
  for (const name of fs.readdirSync(srcAssetsDir)) {
    if (name.endsWith('.br') || name.endsWith('.gz')) continue;
    const srcFile = path.join(srcAssetsDir, name);
    if (!fs.statSync(srcFile).isFile()) continue;
    fs.copyFileSync(srcFile, path.join(ASSETS_DIR, 'assets', name));
    copied += 1;
  }
  return copied;
};

const miniAssets = copyAssetsDir(path.join(miniappDist, 'assets'));
const adminAssets = copyAssetsDir(path.join(adminDist, 'assets'));

console.log(
  JSON.stringify({
    ok: true,
    workerBundle: path.join(DIST_DIR, 'worker.js'),
    workerBytes: outBytes,
    assetsDir: ASSETS_DIR,
    miniappAssets: miniAssets,
    adminAssets: adminAssets,
    inputsCount: Object.keys(result.metafile.inputs).length,
  }),
);
