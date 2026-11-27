import { test } from 'vitest';
import assert from 'node:assert/strict';
import { extractBody, getInteractivePayload, mapQuickReplyId } from '../../src/utils/messageBody';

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

test('mapQuickReplyId returns null for empty and passthrough for non-qr ids', () => {
  assert.equal(mapQuickReplyId(null), null);
  assert.equal(mapQuickReplyId(''), null);
  assert.equal(mapQuickReplyId('qr_9'), 'qr_9');
});

test('extracts buttonsResponseMessage selectedButtonId from raw', () => {
  const msg = {
    raw: { message: { buttonsResponseMessage: { selectedButtonId: 'qr_3' } } },
  };
  assert.equal(getInteractivePayload(msg), 'qr_3');
  assert.equal(extractBody(msg), '3');
});

test('extracts listResponseMessage selectedRowId from raw', () => {
  const msg = {
    raw: {
      message: {
        listResponseMessage: { singleSelectReply: { selectedRowId: 'leave_no_4' } },
      },
    },
  };
  assert.equal(getInteractivePayload(msg), 'leave_no_4');
});

test('extracts templateButtonReplyMessage selectedId from raw', () => {
  const msg = {
    raw: { message: { templateButtonReplyMessage: { selectedId: 'qr_1' } } },
  };
  assert.equal(getInteractivePayload(msg), 'qr_1');
  assert.equal(extractBody(msg), '1');
});

test('native flow uses button_id then response_json.id then name', () => {
  assert.equal(
    getInteractivePayload({
      raw: {
        message: {
          interactiveResponseMessage: {
            nativeFlowResponseMessage: {
              name: 'flow_name',
              paramsJson: JSON.stringify({ button_id: 'btn-1' }),
            },
          },
        },
      },
    }),
    'btn-1',
  );
  assert.equal(
    getInteractivePayload({
      raw: {
        message: {
          interactiveResponseMessage: {
            nativeFlowResponseMessage: {
              name: 'flow_name',
              paramsJson: JSON.stringify({ response_json: { id: 'nested-id' } }),
            },
          },
        },
      },
    }),
    'nested-id',
  );
  assert.equal(
    getInteractivePayload({
      raw: {
        message: {
          interactiveResponseMessage: {
            nativeFlowResponseMessage: { name: 'flow_name' },
          },
        },
      },
    }),
    'flow_name',
  );
});

test('native flow invalid paramsJson falls back to name', () => {
  assert.equal(
    getInteractivePayload({
      raw: {
        message: {
          interactiveResponseMessage: {
            nativeFlowResponseMessage: { name: 'fallback', paramsJson: '{not-json' },
          },
        },
      },
    }),
    'fallback',
  );
  assert.equal(
    getInteractivePayload({
      raw: {
        message: {
          interactiveResponseMessage: {
            nativeFlowResponseMessage: { paramsJson: '{not-json' },
          },
        },
      },
    }),
    null,
  );
});

test('extractBody uses empty body when nothing is interactive', () => {
  assert.equal(extractBody({}), '');
});

