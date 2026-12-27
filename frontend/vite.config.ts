import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const acceptanceBuild = mode === 'wasm-acceptance'

  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 3000,
    },
    build: {
      target: 'esnext',
      rollupOptions: acceptanceBuild
        ? {
            input: {
              main: path.resolve(__dirname, 'index.html'),
              wasmAcceptance: path.resolve(
                __dirname,
                'tests/browser/wasm-client-acceptance.html',
              ),
            },
          }
        : undefined,
    },
  }
})
