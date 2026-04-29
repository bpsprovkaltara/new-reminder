const test = require('node:test');
const assert = require('node:assert/strict');
const { extractBody, getInteractivePayload, mapQuickReplyId } = require('../src/utils/messageBody.ts');

test('maps quick reply row ids to numeric replies', () => {
  assert.equal(mapQuickReplyId('qr_1'), '1');
  assert.equal(mapQuickReplyId('qr_4'), '4');
  assert.equal(mapQuickReplyId('leave_ok_12'), 'leave_ok_12');
});

test('extracts normalized selected button id', () => {
  const msg = { selectedButtonId: 'leave_ok_7', body: '' };
  assert.equal(getInteractivePayload(msg), 'leave_ok_7');
  assert.equal(extractBody(msg), 'leave_ok_7');
});

test('extracts normalized selected row id and maps quick reply', () => {
  const msg = { selectedRowId: 'qr_2', body: '' };
  assert.equal(getInteractivePayload(msg), 'qr_2');
  assert.equal(extractBody(msg), '2');
});

test('extracts native flow id from paramsJson', () => {
  const msg = {
    raw: {
      message: {
        interactiveResponseMessage: {
          nativeFlowResponseMessage: {
            name: 'fallback_name',
            paramsJson: JSON.stringify({ id: 'leave_ok_99' }),
          },
        },
      },
    },
  };

  assert.equal(getInteractivePayload(msg), 'leave_ok_99');
  assert.equal(extractBody(msg), 'leave_ok_99');
});

test('falls back to text body', () => {
  assert.equal(extractBody({ body: '  #help  ' }), '#help');
});

