import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Delivery } from '../src/model.js';
import { Slack } from '../src/slack.js';

const delivery: Delivery = {
  id: 'send-1',
  recipient: 'UOWNER',
  channel: 'DTEST',
  localDate: '2030-01-01',
  variant: 0,
  reservedAt: '2030-01-01T08:00:00Z',
};
const response = (body: object, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
test('human tokens and another bot cannot send as the helper', async () => {
  assert.throws(() => new Slack('xoxp-user'));
  const slack = new Slack('xoxb-test', async () =>
    response({ ok: true, user_id: 'UWRONG', bot_id: 'BWRONG' }),
  );
  await assert.rejects(() => slack.verifyIdentity('UBOT'), /does not belong/);
});
test('posting errors are never automatically retried', async () => {
  let calls = 0;
  const slack = new Slack('xoxb-test', async () => {
    calls++;
    return response({}, 500);
  });
  await assert.rejects(() => slack.send('test', delivery));
  assert.equal(calls, 1);
});
test('only bufo-ok acknowledges a message', async () => {
  const slack = new Slack('xoxb-test', async () =>
    response({ ok: true, message: { reactions: [{ name: 'thumbsup', count: 1 }] } }),
  );
  assert.equal(await slack.acknowledged('DTEST', '1.1'), false);
});
test('posting uses the bot identity and opaque metadata without username override', async () => {
  const slack = new Slack('xoxb-test', async (_url, init) => {
    const body = new URLSearchParams(String(init!.body));
    assert.equal(body.get('channel'), 'DTEST');
    assert.equal(JSON.parse(body.get('metadata')!).event_payload.send_id, 'send-1');
    assert.equal(body.has('username'), false);
    assert.equal(body.has('as_user'), false);
    return response({ ok: true, channel: 'DTEST', ts: '1.1' });
  });
  assert.equal((await slack.send('test', delivery)).ts, '1.1');
});
test('delivery recovery follows history pagination', async () => {
  let calls = 0;
  const slack = new Slack('xoxb-test', async () => {
    calls++;
    return response(
      calls === 1
        ? { ok: true, messages: [], response_metadata: { next_cursor: 'next' } }
        : {
            ok: true,
            messages: [
              {
                ts: '2.2',
                metadata: {
                  event_type: 'ventilation_reminder',
                  event_payload: { send_id: 'send-1' },
                },
              },
            ],
          },
    );
  });
  assert.equal((await slack.findDelivery(delivery))?.ts, '2.2');
  assert.equal(calls, 2);
});
