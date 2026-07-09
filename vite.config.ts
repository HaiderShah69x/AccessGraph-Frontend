import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  server: {
    headers: {
      'Content-Security-Policy': "frame-ancestors 'none';",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'geolocation=(), camera=(), microphone=(), payment=()',
    },
  },
  worker: {
    format: 'es',
  },
  // Force Vite to pre-bundle 3d-force-graph and ALL its CJS sub-dependencies
  // into a single ESM chunk. Without this, ngraph.* CJS packages crash at runtime.
  optimizeDeps: {
    include: [
      '3d-force-graph',
      'ngraph.forcelayout',
      'ngraph.graph',
      'ngraph.events',
      'ngraph.merge',
      'ngraph.random',
    ],
  },
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('three')) {
            return 'three'
          }
          if (id.includes('zustand')) {
            return 'zustand'
          }
        },
      },
    },
  },
})
