import { defineConfig } from 'vite'
import { devtools } from '@tanstack/devtools-vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

const apiPort = process.env.API_PORT ?? '3000'
const webPort = Number(process.env.WEB_PORT ?? '5173')

const config = defineConfig({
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
