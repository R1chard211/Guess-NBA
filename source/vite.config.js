import { defineConfig } from 'vite';
// Shaper's host handles requests. Modern target browsers support modulepreload;
// avoid injecting Vite's fetch-based preload fallback into the delivered app.
export default defineConfig({ base: './', build: { modulePreload: { polyfill: false } } });
