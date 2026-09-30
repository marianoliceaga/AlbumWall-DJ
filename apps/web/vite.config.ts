import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const api = 'http://127.0.0.1:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    // Loopback IP only: the server refuses other hosts (DNS rebinding guard).
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': api,
    },
  },
});
