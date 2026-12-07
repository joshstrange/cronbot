import { quasar, transformAssetUrls } from '@quasar/vite-plugin';
import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vitest/config';

// Standalone from quasar.config.ts: the unit tests need only Vue SFCs and Quasar components.
// Transforms read tsconfig.json, which extends .quasar/tsconfig.json from `quasar prepare`
// (the postinstall script).
export default defineConfig({
  plugins: [vue({ template: { transformAssetUrls } }), quasar()],
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.spec.ts'],
    setupFiles: ['tests/setup.ts'],
  },
});
