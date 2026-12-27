import { defineConfig, loadEnv } from 'vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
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
    // Only what is still on Fastify (apps/server/src/web-handler.ts); the rest runs in this process.
    proxy: { '^/api/v1/(menara|notifications|reminders|users)\\b': { target: apiOrigin, changeOrigin: true } },
  },
  resolve: { tsconfigPaths: true },
  environments: {
    // The dependency scan reads route files as they are, before Start removes their
    // `server` part from the browser bundle: it must not follow them into the domain.
    client: { optimizeDeps: { exclude: ['@new-reminder/domain'] } },
    // One copy of the domain per process: the server that loads this bundle and its
    // routes share the Prisma client, Redis connection, metrics and WhatsApp session.
    // shortcut: under `vite dev` each reload opens new connections and leaves the old
    // ones; restart the dev server if Postgres or Redis runs out of them.
    ssr: {
      build: {
        rolldownOptions: { external: [/^@new-reminder\/domain\//] },
      },
    },
  },
  plugins: [
    devtools(),
    tailwindcss(),
    tanstackStart({ spa: { enabled: true } }),
    viteReact(),
  ],
})

export default config
