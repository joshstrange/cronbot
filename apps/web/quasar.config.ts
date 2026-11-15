// Quasar CLI configuration: https://quasar.dev/quasar-cli-vite/quasar-config-file
import { defineConfig } from '#q-app/wrappers';

/** The daemon the dev server forwards API and login requests to. */
const DAEMON = 'http://127.0.0.1:7477';

export default defineConfig(() => ({
  // The bundled Public Sans, then the design tokens and type scale (src/css/app.scss).
  boot: ['fonts'],
  css: ['app.scss'],
  extras: ['material-icons'],

  build: {
    target: {
      browser: ['es2022', 'firefox115', 'chrome115', 'safari15'],
      node: 'node24',
    },
    typescript: {
      strict: true,
      vueShim: true,
    },
    // The daemon serves the built files under /ui/ and falls back to index.html for deep links.
    vueRouterMode: 'history',
    vueRouterBase: '/ui/',
    publicPath: '/ui/',
    // The default, spelled out: the cronbot CLI package copies the built UI from here.
    distDir: 'dist/spa',
  },

  devServer: {
    open: false,
    // Host and Origin stay the dev server's own, which the daemon's same-origin rule accepts.
    proxy: {
      '/v1': DAEMON,
      '/ui/login': DAEMON,
    },
  },

  framework: {
    config: {
      dark: 'auto',
    },
    plugins: ['Notify', 'Dialog', 'LocalStorage'],
  },
}));
