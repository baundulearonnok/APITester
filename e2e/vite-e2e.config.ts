import { defineConfig, mergeConfig } from 'vite';
import baseConfig from '../apps/web/vite.config.js';

export default mergeConfig(
  baseConfig,
  defineConfig({
    server: {
      host: '127.0.0.1',
      port: 5273,
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:3241',
          changeOrigin: true,
        },
        '/health': {
          target: 'http://127.0.0.1:3241',
          changeOrigin: true,
        },
      },
    },
  }),
);
