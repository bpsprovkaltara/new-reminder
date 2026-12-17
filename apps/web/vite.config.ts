import { defineConfig, loadEnv } from 'vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'
import { fileURLToPath } from 'node:url'

const rootDir = fileURLToPath(new URL('../..', import.meta.url))
const rootEnv = loadEnv('', rootDir, '') as Partial<Record<string, string>>
const apiPort = process.env.API_PORT ?? rootEnv.API_PORT ?? '3005'
const apiOrigin = `http://127.0.0.1:${apiPort}`
const webPort = Number(process.env.WEB_PORT ?? rootEnv.WEB_PORT ?? '5175')

const config = defineConfig({
  // TanStack Start memakai URL preview ini untuk prerender shell SPA.
  preview: { host: '127.0.0.1' },
  server: {
    port: webPort,
    strictPort: true,
  },
  resolve: { tsconfigPaths: true },
  plugins: [
    devtools(),
    nitro({
      rollupConfig: { external: [/^@sentry\//] },
      // Nitro's dev handler answers every request before Vite's server.proxy, so proxy here (dev only).
      devProxy: {
        '/api/**': { target: apiOrigin, changeOrigin: true },
        '/livez': apiOrigin,
        '/readyz': apiOrigin,
        '/health': apiOrigin,
        '/metrics': apiOrigin,
      },
    }),
    tailwindcss(),
    tanstackStart({ spa: { enabled: true } }),
    viteReact(),
  ],
})

export default config
