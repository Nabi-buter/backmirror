import { defineConfig } from 'vite';

// base: './' keeps every asset path relative so the dist/ folder can be
// zipped and uploaded as-is to itch.io, Newgrounds, CrazyGames, Poki, etc.
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    outDir: 'dist',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1200,
  },
  server: { host: true },
});
