import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { loadEnv, searchForWorkspaceRoot } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  const mainSiteOrigin =
    loadEnv(mode, process.cwd(), 'VITE_').VITE_MAIN_SITE_ORIGIN || 'http://127.0.0.1:3000';
  return {
    base: '/development/',
    plugins: [
      react(),
      {
        name: 'organization-showcase-public-assets',
        configureServer(server) {
          server.middlewares.use((request, response, next) => {
            if (request.url?.startsWith('/development/organization-showcase/')) {
              response.setHeader('Access-Control-Allow-Origin', '*');
              response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
            }
            next();
          });
        },
      },
    ],
    server: {
      fs: {
        allow: [
          searchForWorkspaceRoot(process.cwd()),
          fileURLToPath(new URL('../../../public/shell/request-runtime.js', import.meta.url)),
          fileURLToPath(new URL('../../../public/shell/typography-preferences.js', import.meta.url)),
          fileURLToPath(new URL('../../../public/shell/actions.css', import.meta.url)),
        ],
      },
      proxy: {
        '/api/development/v1': {
          target: 'http://127.0.0.1:3100',
          changeOrigin: false,
        },
        '/api/auth/me': {
          target: mainSiteOrigin,
          changeOrigin: false,
        },
        '/api/checkin': {
          target: mainSiteOrigin,
          changeOrigin: false,
        },
        '/api/notifications': {
          target: mainSiteOrigin,
          changeOrigin: false,
        },
        '/api/surveys': {
          target: mainSiteOrigin,
          changeOrigin: false,
        },
      },
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      css: true,
    },
  };
});
