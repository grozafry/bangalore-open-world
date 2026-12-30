import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// data/generated is served as static files: data/generated/world/* -> /world/*
export default defineConfig({
  plugins: [react()],
  publicDir: 'data/generated',
  server: { port: 5199 },
  optimizeDeps: { entries: ['index.html'] },
});
