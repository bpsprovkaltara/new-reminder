const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/db/database.ts');

test('memory reminder definitions can be added and toggled', async () => {
  await db.upsertReminderDefinition({
    id: 'laporan_harian',
    title: 'Laporan Harian',
    time: '15:30',
    days: JSON.stringify([1, 2, 3, 4, 5]),
    message_template: 'Kirim laporan harian {name}',
    target: 'all_active',
    max_followups: 2,
    is_active: true,
  });

  const active = await db.listReminderDefinitions(false);
  assert.ok(active.some((item) => item.id === 'laporan_harian'));

  const offResult = await db.setReminderDefinitionActive('laporan_harian', false);
  assert.equal(offResult, true);
  const activeAfterOff = await db.listReminderDefinitions(false);
  assert.equal(activeAfterOff.some((item) => item.id === 'laporan_harian'), false);
});

test('generic reminder completion is reflected in daily stats', async () => {
  await db.upsertUser('620000000001', 'Tester One', 'user');
  await db.confirmReminderCompletion('620000000001', 'absen_pagi', 'manual', '2026-04-25', '07:30');
  await db.confirmReminderCompletion('620000000001', 'laporan_harian', 'manual', '2026-04-25', '15:35');

  const stats = await db.getUserStatsForDate('2026-04-25');
  const byId = new Map(stats.completionSummary.map((item) => [item.reminderId, item.count]));

  assert.equal(byId.get('absen_pagi'), 1);
  assert.equal(byId.get('laporan_harian'), 1);
});
