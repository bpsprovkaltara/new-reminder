const test = require('node:test');
const assert = require('node:assert/strict');
const scheduler = require('../src/modules/scheduler.ts');

test('scheduler catch-up returns skipped minutes up to current minute', () => {
  scheduler._test.resetLastCheckedMinute();
  const first = scheduler._test.getMinutesSinceLastCheck('07:25');
  assert.deepEqual(first, ['07:25']);

  const next = scheduler._test.getMinutesSinceLastCheck('07:28');
  assert.deepEqual(next, ['07:26', '07:27', '07:28']);
});

test('scheduler catch-up caps at 5 minutes', () => {
  scheduler._test.resetLastCheckedMinute();
  scheduler._test.getMinutesSinceLastCheck('10:00');
  const capped = scheduler._test.getMinutesSinceLastCheck('10:10');
  assert.deepEqual(capped, ['10:01', '10:02', '10:03', '10:04', '10:05']);
});

