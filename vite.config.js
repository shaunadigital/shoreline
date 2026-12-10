import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';
import fs from 'fs';

// Start every model download from the page itself (2026-12-10), so they come in alongside the game code
// instead of waiting for it to load and run first (they used to start about 3 s late).
const preloadModels = () => ({
  name: 'preload-models',
  transformIndexHtml: () => fs.readdirSync('public/models').filter((f) => f.endsWith('.glb')).sort()
    .map((f) => ({ tag: 'link', attrs: { rel: 'preload', as: 'fetch', href: `./models/${f}`, crossorigin: '' }, injectTo: 'head' })),
});

// Relative asset paths so the game works both at its own domain root
// and when mounted at games.shauna.digital/shoreline/.
// The physics engine's WebAssembly is its own file (vite-plugin-wasm); es2022 allows the top-level
// await it uses to start up.
export default defineConfig({
  base: './',
  plugins: [wasm(), preloadModels()],
  build: { target: 'es2022' },
  optimizeDeps: { exclude: ['@dimforge/rapier3d'] },
});
