/**
 * Blocks until TCP accepts on 127.0.0.1:$PORT (from repo-root .env).
 * Used so Vite starts after the web API is listening (avoids proxy ECONNREFUSED races).
 */
const net = require('node:net');
const path = require('node:path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const host = '127.0.0.1';
const port = Number.parseInt(process.env.PORT || '3000', 10);
const deadline = Date.now() + 60_000;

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
  while (Date.now() < deadline) {
    try {
      await tryConnect();
      console.log(`[wait-dashboard-api] ${host}:${port} accepting connections`);
      process.exit(0);
    } catch {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  console.error(
    `[wait-dashboard-api] timeout waiting for ${host}:${port} (is REMINDER_ROLE=web running?)`,
  );
  process.exit(1);
}

main();
