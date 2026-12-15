import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

// Alternative build that leaves three.js out of the bundle and loads it from the
// jsDelivr CDN through an import map. Used for hosting the game as a claude.ai artifact,
// whose content-security policy only allows scripts from a few CDNs plus the page's own files.
const threeVersion = JSON.parse(readFileSync(new URL('./node_modules/three/package.json', import.meta.url))).version;
const cdn = `https://cdn.jsdelivr.net/npm/three@${threeVersion}`;

export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    outDir: 'dist-artifact',
    assetsInlineLimit: 0,
    rollupOptions: { external: [/^three(\/.*)?$/] },
  },
  plugins: [{
    name: 'three-importmap',
    transformIndexHtml(html) {
      const map = { imports: { three: `${cdn}/build/three.module.js`, 'three/addons/': `${cdn}/examples/jsm/` } };
      return html.replace('<head>', `<head>\n  <script type="importmap">${JSON.stringify(map)}</script>`);
    },
  }],
});
