import zlib from 'node:zlib';
import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';
import { compression, defineAlgorithm } from 'vite-plugin-compression2';

function injectEntryModulePreload(): Plugin {
  return {
    name: 'inject-entry-modulepreload',
    enforce: 'post',
    transformIndexHtml(html) {
      const match = html.match(/<script\s+type="module"[^>]*src="(\/assets\/index-[^"]+\.js)"/);
      if (!match?.[1]) return html;
      const linkTag = `    <link rel="modulepreload" crossorigin href="${match[1]}" />\n`;
      if (html.includes(linkTag.trim())) return html;
      return html.replace('</head>', `${linkTag}  </head>`);
    },
  };
}

export default defineConfig({
  plugins: [
    preact(),
    injectEntryModulePreload(),
    compression({
      algorithms: [
        defineAlgorithm('gzip', { level: 9 }),
        defineAlgorithm('brotliCompress', {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
          },
        }),
      ],
      include: /\.(js|css|html|svg|json)$/i,
      threshold: 128,
      skipIfLargerOrEqual: false,
    }),
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
