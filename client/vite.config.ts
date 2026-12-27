import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export function createProxyTargets(port: string | undefined) {
  const parsedPort = port ? Number(port) : 4000;
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    throw new Error(`Invalid backend PORT for Vite proxy: ${port}`);
  }
  return {
    api: `http://127.0.0.1:${parsedPort}`,
    websocket: `ws://127.0.0.1:${parsedPort}`,
  };
}

export default defineConfig(({ mode }) => {
  const { PORT } = loadEnv(mode, projectRoot, 'PORT');
  const targets = createProxyTargets(PORT);

  return {
    plugins: [react(), tailwindcss()],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: targets.api,
          changeOrigin: true,
        },
        '/ws': {
          target: targets.websocket,
          ws: true,
        },
      },
    },
  };
});
