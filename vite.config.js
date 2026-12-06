import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
  server: {
    port: parseInt(process.env.PORT) || 5173,
    strictPort: false,
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        en: resolve(__dirname, 'en/index.html'),
        artquake: resolve(__dirname, 'werk/artquake.html'),
        reconnectBalance: resolve(__dirname, 'werk/reconnect-balance.html'),
        login: resolve(__dirname, 'login.html'),
        admin: resolve(__dirname, 'admin.html'),
      },
    },
    target: 'es2020',
    minify: 'esbuild',
  },
});
