import { defineConfig, loadEnv } from 'vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'
import { fileURLToPath } from 'node:url'

const rootDir = fileURLToPath(new URL('../..', import.meta.url))
const rootEnv = loadEnv('', rootDir, '') as Partial<Record<string, string>>
const apiPort = process.env.API_PORT ?? rootEnv.PORT ?? '3000'
const webPort = Number(process.env.WEB_PORT ?? '5173')

const config = defineConfig({
  // TanStack Start memakai URL preview ini untuk prerender shell SPA.
  preview: { host: '127.0.0.1' },
  server: {
    port: webPort,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${apiPort}`,
        changeOrigin: true,
      },
      '/livez': { target: `http://127.0.0.1:${apiPort}` },
      '/readyz': { target: `http://127.0.0.1:${apiPort}` },
      '/health': { target: `http://127.0.0.1:${apiPort}` },
      '/metrics': { target: `http://127.0.0.1:${apiPort}` },
    },
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    devtools(),
    nitro({ rollupConfig: { external: [/^@sentry\//] } }),
    tailwindcss(),
    tanstackStart({ spa: { enabled: true } }),
    viteReact(),
  ],
})

export default config
