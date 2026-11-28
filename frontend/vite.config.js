import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:5000'
    }
  },
  // The on-device Whisper worker imports transformers.js, which code-splits;
  // that needs ES-module workers.
  worker: {
    format: 'es'
  },
  build: {
    sourcemap: false,
    outDir: 'dist'
  }
})
