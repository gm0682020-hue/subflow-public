#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECK_ONLY = process.argv.includes('--check');
const TARGET_FLAG_IDX = process.argv.indexOf('--target');
const TARGET_NGINX_CONF =
  TARGET_FLAG_IDX !== -1 && process.argv[TARGET_FLAG_IDX + 1]
    ? path.resolve(process.argv[TARGET_FLAG_IDX + 1])
    : null;

const MINIAPP_DIST = path.join(ROOT_DIR, 'packages', 'web-miniapp', 'dist');
const ADMIN_DIST = path.join(ROOT_DIR, 'packages', 'web-admin', 'dist');
const NGINX_APP_CONF = path.join(ROOT_DIR, 'infra', 'nginx', 'app.example.com.conf');
const FONT_BUDGET_BYTES = 40 * 1024;
const ENTRY_JS_BR_BUDGET_BYTES = 45 * 1024;

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

function assertCompressedPairs(distDir, label) {
  const files = walkFiles(distDir);
  const targets = files.filter((f) => /\.(js|css|html)$/i.test(f));
  for (const file of targets) {
    if (!fs.existsSync(`${file}.gz`)) {
      throw new Error(`Missing .gz pre-compressed sibling in ${label}: ${path.relative(ROOT_DIR, file)}.gz`);
    }
    if (!fs.existsSync(`${file}.br`)) {
      throw new Error(`Missing .br pre-compressed sibling in ${label}: ${path.relative(ROOT_DIR, file)}.br`);
    }
  }
}

function main() {
  const indexHtmlPath = path.join(MINIAPP_DIST, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`Missing built Mini App HTML: ${indexHtmlPath}. Run npm run build first.`);
  }

  assertCompressedPairs(MINIAPP_DIST, 'web-miniapp');
  if (fs.existsSync(ADMIN_DIST)) {
    assertCompressedPairs(ADMIN_DIST, 'web-admin');
  }

  const fontsDir = path.join(MINIAPP_DIST, 'assets', 'fonts');
  const fontFiles = fs.existsSync(fontsDir)
    ? fs.readdirSync(fontsDir).filter((f) => f.endsWith('.woff2'))
    : [];
  const totalFontBytes = fontFiles.reduce(
    (sum, f) => sum + fs.statSync(path.join(fontsDir, f)).size,
    0,
  );
  if (totalFontBytes === 0 || totalFontBytes >= FONT_BUDGET_BYTES) {
    throw new Error(
      `Mini App WOFF2 font payload (${totalFontBytes} bytes) must be non-zero and < ${FONT_BUDGET_BYTES} bytes`,
    );
  }

  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  const entryScriptMatch = html.match(/src="(\/assets\/index-[^"]+\.js)"/);
  if (!entryScriptMatch?.[1]) {
    throw new Error('Could not locate Mini App entry JS script in dist/index.html');
  }
  const entryBrPath = path.join(MINIAPP_DIST, `${entryScriptMatch[1].slice(1)}.br`);
  if (!fs.existsSync(entryBrPath)) {
    throw new Error(`Missing entry Brotli asset: ${entryBrPath}`);
  }
  const entryBrBytes = fs.statSync(entryBrPath).size;
  if (entryBrBytes > ENTRY_JS_BR_BUDGET_BYTES) {
    throw new Error(
      `Mini App entry JS .br (${entryBrBytes} bytes) exceeds ${ENTRY_JS_BR_BUDGET_BYTES} bytes`,
    );
  }

  const styleHashes = [];
  for (const match of html.matchAll(/<style>([\s\S]*?)<\/style>/g)) {
    const cssText = match[1] ?? '';
    const digest = crypto.createHash('sha256').update(cssText, 'utf8').digest('base64');
    styleHashes.push(`'sha256-${digest}'`);
  }

  if (styleHashes.length === 0) {
    throw new Error('Expected critical inline <style> in packages/web-miniapp/dist/index.html');
  }

  const styleSrcValue = `style-src 'self' ${styleHashes.join(' ')};`;
  const targetConfPath = TARGET_NGINX_CONF ?? NGINX_APP_CONF;
  const nginxConf = fs.readFileSync(targetConfPath, 'utf8');
  if (/unsafe-inline/i.test(nginxConf)) {
    throw new Error(`Forbidden 'unsafe-inline' found in ${targetConfPath}`);
  }

  const updatedConf = nginxConf.replace(/style-src 'self'(?: 'sha256-[^']+')*;/g, styleSrcValue);
  if (updatedConf === nginxConf && !nginxConf.includes(styleSrcValue)) {
    throw new Error(`Could not locate style-src directive in ${targetConfPath}`);
  }

  if (CHECK_ONLY) {
    if (updatedConf !== nginxConf) {
      throw new Error(
        `CSP style-src hash mismatch in ${targetConfPath}. Expected "${styleSrcValue}". Run: node infra/scripts/emit-csp-hashes.mjs`,
      );
    }
  } else if (updatedConf !== nginxConf) {
    fs.writeFileSync(targetConfPath, updatedConf, 'utf8');
  }

  console.log(
    JSON.stringify({
      ok: true,
      mode: CHECK_ONLY ? 'check' : 'emit',
      targetConf: targetConfPath,
      totalFontBytes,
      entryJsBrBytes: entryBrBytes,
      entryAsset: `${entryScriptMatch[1]}.br`,
      styleHashes,
    }),
  );
}

main();
