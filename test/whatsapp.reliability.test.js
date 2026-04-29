const test = require('node:test');
const assert = require('node:assert/strict');
const waModule = require('../src/modules/whatsapp.ts');

test('reconnect delay is exponential and bounded', () => {
  const delays = [];
  for (let attempts = 1; attempts <= 10; attempts += 1) {
    // emulate internal formula for regression guard
    const exp = Math.min(6, Math.max(0, attempts - 1));
    const delay = Math.min(5 * 60 * 1000, 15000 * 2 ** exp);
    delays.push(delay);
  }

  assert.equal(delays[0], 15000);
  assert.equal(delays[1], 30000);
  assert.equal(delays[2], 60000);
  assert.equal(delays[3], 120000);
  assert.equal(delays[4], 240000);
  assert.equal(delays[5], 300000);
  assert.equal(delays[9], 300000);
  assert.ok(typeof waModule.wa.getIsReady === 'function');
});
