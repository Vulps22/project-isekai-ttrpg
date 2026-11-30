import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Relative asset paths so the build can sit in any folder on the Apache VPS.
  base: './',
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
});
