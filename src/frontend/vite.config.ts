import vue from '@vitejs/plugin-vue';
import { defineConfig, loadEnv } from 'vite';
import { apiConfigurationElementId, configuredApiBaseUrl } from './src/core/api-configuration.ts';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['FITNESS_', 'VITE_']);
  const apiBaseUrl = configuredApiBaseUrl(env.VITE_API_BASE_URL ?? '');
  const proxy = {
    '/api/v1': {
      target: env.FITNESS_API_PROXY_TARGET || 'http://127.0.0.1:8000',
      changeOrigin: true,
    },
  };
  return {
    plugins: [vue(), {
      name: 'fitness-api-configuration',
      transformIndexHtml() {
        return [{
          tag: 'script',
          attrs: { id: apiConfigurationElementId, type: 'application/json' },
          children: JSON.stringify({ apiBaseUrl }).replace(/</g, '\\u003c'),
          injectTo: 'head-prepend',
        }];
      },
    }],
    define: {
      'import.meta.env.VITE_FEEDBACK_PAGE_VERSION': JSON.stringify(env.VITE_FEEDBACK_PAGE_VERSION ?? '38'),
    },
    build: { target: ['chrome111', 'edge111', 'firefox114', 'safari15', 'ios15'] },
    server: { proxy },
    preview: { proxy },
  };
});
