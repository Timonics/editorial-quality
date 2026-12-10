import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      // Dev: the EQ API (watch process on :3050) serves /graphql.
      '/graphql': 'http://localhost:3050',
    },
  },
  build: {
    outDir: 'dist',
  },
});
