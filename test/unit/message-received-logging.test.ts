import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactInboundMessageLog } from '../../src/services/log-redaction.service';

test('redacted log field never contains message body or full phone', () => {
  const out = redactInboundMessageLog(
    'corr-1',
    '6281234567890@s.whatsapp.net',
    '6281234567890',
    '6281234567890',
    'absen pagi pakai mobil',
    true,
  );
  const serialized = JSON.stringify(out);
  assert.ok(!serialized.includes('absen'), 'body content leaked');
  assert.ok(!serialized.includes('6281234567890'), 'full phone leaked');
  assert.equal(out.correlationId, 'corr-1');
  assert.equal(out.interactive, true);
  assert.equal(out.bodyLength, 'absen pagi pakai mobil'.length);
});

test('from kind is classified as lid or jid', () => {
  const lid = redactInboundMessageLog('c', '123456@lid', '628111', '628111', 'x', false);
  assert.equal(lid.fromKind, 'lid');
  const jid = redactInboundMessageLog('c', '628111@s.whatsapp.net', '628111', '628111', 'x', false);
  assert.equal(jid.fromKind, 'jid');
});

test('short phone is fully masked', () => {
  const out = redactInboundMessageLog('c', '123@lid', '123', '123', 'x', false);
  assert.equal(out.phoneMasked, '****');
});
