import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const root = path.dirname(fileURLToPath(import.meta.url));
/** Monorepo root (`.env` lives here); `dashboard/` is `root`. */
const repoRoot = path.join(root, '..');
const AGENT_DEBUG_LOG = path.join(repoRoot, '.cursor', 'debug-8ff4b0.log');

function appendAgentDebugLog(payload: Record<string, unknown>): void {
  const line = JSON.stringify({ sessionId: '8ff4b0', timestamp: Date.now(), ...payload }) + '\n';
  try {
    fs.mkdirSync(path.dirname(AGENT_DEBUG_LOG), { recursive: true });
    fs.appendFileSync(AGENT_DEBUG_LOG, line, 'utf8');
  } catch {
    /* ignore */
  }
}

function createApiLivezProbePlugin(apiPort: string): Plugin {
  return {
    name: 'agent-debug-api-livez-probe',
    configureServer(server) {
      server.httpServer?.once('listening', () => {
        const url = `http://127.0.0.1:${apiPort}/livez`;
        void fetch(url)
          .then(async (r) => {
            const body = await r.text().catch(() => '');
            appendAgentDebugLog({
              location: 'dashboard/vite.config.ts:livez-probe',
              message: 'livez reachable',
              hypothesisId: 'H1',
              runId: 'post-fix',
              data: { url, httpStatus: r.status, bodyPreview: body.slice(0, 120) },
            });
          })
          .catch((err: unknown) => {
            const errMsg = err instanceof Error ? err.message : String(err);
            appendAgentDebugLog({
              location: 'dashboard/vite.config.ts:livez-probe',
              message: 'livez unreachable',
              hypothesisId: 'H1',
              runId: 'post-fix',
              data: { url, err: errMsg },
            });
            console.warn(
              `\n[new-reminder] Dashboard API not reachable at ${url} (${errMsg}).\n` +
                `  Start the web server from the repo root, e.g.  npm run start:web  (uses PORT from .env, currently ${apiPort}).\n`,
            );
          });
      });
    },
  };
}

function withProxyDebug(target: string): ProxyOptions {
  return {
    target,
    changeOrigin: true,
    configure(proxy) {
      proxy.on('error', (err) => {
        const payload = {
          location: 'dashboard/vite.config.ts:proxy.on(error)',
          message: 'vite dev proxy upstream error',
          hypothesisId: 'H1',
          runId: 'post-fix',
          data: {
            proxyTarget: target,
            errCode: (err as NodeJS.ErrnoException).code,
            errMessage: (err as Error).message,
          },
        };
        appendAgentDebugLog(payload);
        // #region agent log
        void fetch('http://127.0.0.1:7265/ingest/f2a0efde-ccfa-47b4-8115-bb8fe703d466', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': '8ff4b0' },
          body: JSON.stringify({ sessionId: '8ff4b0', timestamp: Date.now(), ...payload }),
        }).catch(() => {});
        // #endregion
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const loaded = loadEnv(mode, repoRoot, '');
  const apiPort = loaded.PORT || process.env.PORT || '3000';
  const apiProxyTarget = `http://127.0.0.1:${apiPort}`;

  const resolvePayload = {
    location: 'dashboard/vite.config.ts:defineConfig',
    message: 'resolved vite api proxy target',
    hypothesisId: 'H2',
    runId: 'post-fix',
    data: { apiPort, apiProxyTarget, loadedHasPort: Boolean(loaded.PORT) },
  };
  appendAgentDebugLog(resolvePayload);
  // #region agent log
  void fetch('http://127.0.0.1:7265/ingest/f2a0efde-ccfa-47b4-8115-bb8fe703d466', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': '8ff4b0' },
    body: JSON.stringify({ sessionId: '8ff4b0', timestamp: Date.now(), ...resolvePayload }),
  }).catch(() => {});
  // #endregion

  return {
    plugins: [react(), tailwindcss(), createApiLivezProbePlugin(apiPort)],
    root,
    resolve: {
      dedupe: ['react', 'react-dom'],
    },
    build: {
      outDir: path.join(root, 'dist'),
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
              return 'vendor-react';
            }
            if (id.includes('@bpsprovkaltara/design-system')) {
              return 'vendor-ui';
            }
            if (id.includes('node_modules/lucide-react/')) {
              return 'vendor-icons';
            }
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': withProxyDebug(apiProxyTarget),
        '/livez': withProxyDebug(apiProxyTarget),
        '/readyz': withProxyDebug(apiProxyTarget),
      },
    },
  };
});
