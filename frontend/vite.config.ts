import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '..', '');
  return {
    plugins: [react()],
    envDir: '..',
    server: {
      port: 5173,
      strictPort: true,
      proxy: {
        '/api': env.DEV_API_TARGET || 'http://127.0.0.1:3000',
        [env.VITE_WS_PATH || env.WS_PATH || '/socket.io']: {
          target: env.DEV_API_TARGET || 'http://127.0.0.1:3000',
          ws: true,
        },
      },
    },
  };
});
