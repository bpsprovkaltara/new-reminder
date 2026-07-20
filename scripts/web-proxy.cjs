#!/usr/bin/env node
/**
 * Single-port reverse proxy for reminder-web:
 * - /api, /livez, /readyz, /health, /metrics -> Nest (API_PORT)
 * - everything else -> TanStack Start (UI_PORT)
 */
const http = require('node:http');
const { request } = require('node:http');

const listenPort = Number(process.env.PORT || 3000);
const apiPort = Number(process.env.API_INTERNAL_PORT || 3001);
const uiPort = Number(process.env.WEB_UI_PORT || 4173);

function isApi(url) {
  return (
    url.startsWith('/api') ||
    url.startsWith('/livez') ||
    url.startsWith('/readyz') ||
    url.startsWith('/health') ||
    url.startsWith('/metrics')
  );
}

const server = http.createServer((req, res) => {
  const targetPort = isApi(req.url || '/') ? apiPort : uiPort;
  const opts = {
    hostname: '127.0.0.1',
    port: targetPort,
    path: req.url,
    method: req.method,
    headers: { ...req.headers, host: `127.0.0.1:${targetPort}` },
  };
  const proxy = request(opts, (up) => {
    res.writeHead(up.statusCode || 502, up.headers);
    up.pipe(res);
  });
  proxy.on('error', (err) => {
    res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`Bad gateway: ${err.message}`);
  });
  req.pipe(proxy);
});

server.listen(listenPort, '0.0.0.0', () => {
  console.log(`[proxy] :${listenPort} -> api:${apiPort} ui:${uiPort}`);
});
