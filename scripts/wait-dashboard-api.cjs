/**
 * Blocks until TCP accepts on 127.0.0.1:$PORT (from repo-root .env).
 * Used so Vite starts after the web API is listening (avoids proxy ECONNREFUSED races).
 */
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const host = '127.0.0.1';
const port = Number.parseInt(process.env.PORT || '3000', 10);
const deadline = Date.now() + 60_000;
const logPath = path.join(__dirname, '..', '.cursor', 'debug-8ff4b0.log');

function appendAgentDebugLog(payload) {
  const line = JSON.stringify({ sessionId: '8ff4b0', timestamp: Date.now(), ...payload }) + '\n';
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    fs.appendFileSync(logPath, line, 'utf8');
  } catch {
    /* ignore */
  }
}

function tryConnect() {
  return new Promise((resolve, reject) => {
    const s = net.createConnection({ port, host }, () => {
      s.end();
      resolve();
    });
    s.on('error', () => reject(new Error('not_ready')));
  });
}

async function main() {
  appendAgentDebugLog({
    location: 'scripts/wait-dashboard-api.cjs:main',
    message: 'wait-dashboard-api started',
    hypothesisId: 'H3',
    runId: 'post-fix',
    data: { host, port },
  });
  while (Date.now() < deadline) {
    try {
      await tryConnect();
      appendAgentDebugLog({
        location: 'scripts/wait-dashboard-api.cjs:main',
        message: 'tcp accept on api port',
        hypothesisId: 'H3',
        runId: 'post-fix',
        data: { host, port },
      });
      console.log(`[wait-dashboard-api] ${host}:${port} accepting connections`);
      process.exit(0);
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  appendAgentDebugLog({
    location: 'scripts/wait-dashboard-api.cjs:main',
    message: 'wait-dashboard-api timeout',
    hypothesisId: 'H3',
    runId: 'post-fix',
    data: { host, port, waitedMs: 60_000 },
  });
  console.error(`[wait-dashboard-api] timeout waiting for ${host}:${port} (is REMINDER_ROLE=web running?)`);
  process.exit(1);
}

main();
