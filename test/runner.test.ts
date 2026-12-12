import assert from 'node:assert/strict';
import { test } from 'node:test';

import { eventWhen, renderMessage } from '../src/messages.js';
import type { Booking, CalendarEvent, Config, Delivery } from '../src/model.js';
import { bookingKey, readConfig } from '../src/model.js';
import { run } from '../src/runner.js';
import type { SlackPort } from '../src/slack.js';
import type { StateStore } from '../src/store.js';

const config: Config = {
  projectId: 'test',
  calendarId: 'room@resource.calendar.google.com',
  calendarServiceAccount: 'runner@example.com',
  mode: 'live',
  namespace: 'live',
  timeZone: 'Europe/Oslo',
  lookaheadDays: 60,
  helenId: 'UHELEN',
  christofferId: 'UCHRISTOFFER',
  expectedBotUserId: 'UBOT',
  ownerOverrides: {},
  aliases: {},
  previewVariants: false,
};
const now = new Date('2030-01-01T08:00:00Z');
const event: CalendarEvent = {
  id: 'booking',
  summary: 'Testarrangement',
  status: 'confirmed',
  organizer: { email: 'owner@example.com' },
  start: { dateTime: '2030-01-16T17:00:00+01:00' },
  end: { dateTime: '2030-01-16T23:00:00+01:00' },
  attendees: [{ email: config.calendarId, resource: true, responseStatus: 'accepted' }],
};

class MemoryStore implements StateStore {
  bookings = new Map<string, Booking>();
  lock?: string;
  async claimRun(id: string) {
    if (this.lock) return false;
    this.lock = id;
    return true;
  }
  async releaseRun(id: string) {
    if (this.lock === id) this.lock = undefined;
  }
  async list() {
    return [...this.bookings.values()].map((booking) => structuredClone(booking));
  }
  async save(booking: Booking) {
    this.bookings.set(booking.key, structuredClone(booking));
  }
  async reserve(key: string, delivery: Delivery) {
    const current = this.bookings.get(key)!;
    if (
      current.acknowledgedAt ||
      current.pending ||
      current.lastSentLocalDate === delivery.localDate
    )
      return false;
    current.pending = structuredClone(delivery);
    return true;
  }
  async finishRun() {}
}
function setup(events: CalendarEvent[] = [structuredClone(event)]) {
  const store = new MemoryStore();
  const sent: { text: string; delivery: Delivery; ts: string }[] = [];
  const reacted = new Set<string>();
  const checked: string[] = [];
  const slack: SlackPort = {
    verifyIdentity: async (id) => {
      assert.equal(id, 'UBOT');
    },
    lookupUser: async (email) => (email === 'owner@example.com' ? 'UOWNER' : undefined),
    openDM: async (user) => `D${user}`,
    acknowledged: async (_channel, ts) => {
      checked.push(ts);
      return reacted.has(ts);
    },
    send: async (text, delivery) => {
      const ts = `${sent.length + 1}.000001`;
      sent.push({ text, delivery: structuredClone(delivery), ts });
      return { channel: delivery.channel, ts };
    },
    findDelivery: async (delivery) => {
      const found = sent.find((message) => message.delivery.id === delivery.id);
      return found ? { channel: found.delivery.channel, ts: found.ts } : undefined;
    },
  };
  const calendar = {
    list: async () => events,
    get: async (id: string) => events.find((event) => event.id === id),
  };
  const invoke = (date = now, settings = config) =>
    run(settings, calendar, slack, store, date, () => {});
  return { store, slack, calendar, events, sent, reacted, checked, invoke };
}

test('one initial message per local day, including after reload', async () => {
  const s = setup();
  assert.equal((await s.invoke()).sent, 1);
  assert.equal((await s.invoke()).sent, 0);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0]!.delivery.recipient, 'UOWNER');
});
test('daily reminders rotate through all three versions', async () => {
  const s = setup();
  for (let day = 1; day <= 5; day++) await s.invoke(new Date(`2030-01-0${day}T08:00:00Z`));
  assert.deepEqual(
    s.sent.map((m) => m.delivery.variant),
    [0, 1, 2, 3, 4],
  );
  assert.match(s.sent[1]!.text, /luftepåminnelse/);
  assert.match(s.sent[2]!.text, /luft i planene/);
  assert.match(s.sent[3]!.text, /Ventilasjonssjekken/);
  assert.equal(s.sent[1]!.text, s.sent[4]!.text);
});
test('reaction on the first message stops all later reminders permanently', async () => {
  const s = setup();
  await s.invoke();
  await s.invoke(new Date('2030-01-02T08:00:00Z'));
  s.reacted.add(s.sent[0]!.ts);
  assert.equal((await s.invoke(new Date('2030-01-03T08:00:00Z'))).acknowledged, 1);
  s.reacted.clear();
  assert.equal((await s.invoke(new Date('2030-01-04T08:00:00Z'))).sent, 0);
  assert.equal(s.sent.length, 2);
});
test('a later acknowledgment is checked even if an older message was deleted', async () => {
  const s = setup();
  await s.invoke();
  await s.invoke(new Date('2030-01-02T08:00:00Z'));
  s.slack.acknowledged = async (_channel, ts) => {
    if (ts === s.sent[0]!.ts) throw new Error('message_not_found');
    return true;
  };
  assert.equal((await s.invoke(new Date('2030-01-03T08:00:00Z'))).acknowledged, 1);
  assert.equal(s.sent.length, 2);
});
test('failed reaction reads do not cause another reminder', async () => {
  const s = setup();
  await s.invoke();
  s.slack.acknowledged = async () => {
    throw new Error('missing_scope');
  };
  const result = await s.invoke(new Date('2030-01-02T08:00:00Z'));
  assert.equal(result.errors, 1);
  assert.equal(s.sent.length, 1);
});
test('concurrent invocations send once', async () => {
  const s = setup();
  const results = await Promise.all([s.invoke(), s.invoke()]);
  assert.equal(
    results.reduce((sum, result) => sum + result.sent, 0),
    1,
  );
  assert.equal(results.filter((result) => result.locked).length, 1);
});
test('ambiguous send recovers its timestamp and checks its reaction', async () => {
  const s = setup();
  const send = s.slack.send;
  s.slack.send = async (...args) => {
    await send(...args);
    throw new Error('Connection dropped after send');
  };
  assert.equal((await s.invoke()).errors, 1);
  s.reacted.add(s.sent[0]!.ts);
  assert.equal((await s.invoke()).acknowledged, 1);
  assert.equal(s.sent.length, 1);
  assert.equal([...s.store.bookings.values()][0]!.pending, null);
});
test('unresolved send is not blindly retried the next day', async () => {
  const s = setup();
  s.slack.send = async () => {
    throw new Error('timeout');
  };
  await s.invoke();
  assert.equal((await s.invoke(new Date('2030-01-02T08:00:00Z'))).errors, 1);
  assert.equal(s.sent.length, 0);
  assert.equal([...s.store.bookings.values()][0]!.status, 'uncertain');
});
test('cancelled, declined, removed resources, and started timed events do not send', async () => {
  for (const modified of [
    { ...event, status: 'cancelled' },
    { ...event, attendees: [] },
    { ...event, attendees: [{ email: config.calendarId, responseStatus: 'declined' }] },
    { ...event, start: { dateTime: '2029-12-31T08:00:00Z' } },
  ]) {
    const s = setup([modified]);
    await s.invoke();
    assert.equal(s.sent.length, 0);
  }
});
test('removed event keeps history and receives no new reminders', async () => {
  const s = setup();
  await s.invoke();
  s.events.splice(0);
  await s.invoke(new Date('2030-01-02T08:00:00Z'));
  assert.equal(s.sent.length, 1);
  assert.equal([...s.store.bookings.values()][0]!.messages.length, 1);
});
test('recurring instances are acknowledged individually and moved instance retains identity', async () => {
  const second = {
    ...event,
    id: 'second',
    recurringEventId: 'series',
    originalStartTime: event.start,
  };
  const s = setup([{ ...event, recurringEventId: 'series' }, second]);
  await s.invoke();
  s.reacted.add(s.sent[0]!.ts);
  s.events[0]!.start = { dateTime: '2030-01-18T18:00:00+01:00' };
  const result = await s.invoke(new Date('2030-01-02T08:00:00Z'));
  assert.equal(result.acknowledged, 1);
  assert.equal(result.sent, 1);
});
test('unknown owner can be fixed with an explicit override', async () => {
  const s = setup([
    {
      ...event,
      organizer: { email: 'shared@group.calendar.google.com' },
      creator: { email: 'shared@example.com' },
    },
  ]);
  assert.equal((await s.invoke()).errors, 1);
  assert.equal(s.sent.length, 0);
  assert.equal(
    (await s.invoke(now, { ...config, ownerOverrides: { booking: 'owner@example.com' } })).sent,
    1,
  );
});
test('test mode only sends to the configured test recipient', async () => {
  const s = setup();
  await s.invoke(now, { ...config, mode: 'test', namespace: 'test-demo', testRecipient: 'UTEST' });
  assert.equal(s.sent[0]!.delivery.recipient, 'UTEST');
  assert.match(s.sent[0]!.text, /^\*TEST/);
});
test('dry-run never reads or writes state or sends messages', async () => {
  const s = setup();
  s.store.claimRun = async () => {
    throw new Error('Should not access state');
  };
  const result = await s.invoke(now, { ...config, mode: 'dry-run' });
  assert.equal(result.candidates, 1);
  assert.equal(s.sent.length, 0);
  assert.equal(s.store.bookings.size, 0);
});
test('normal office hours are included and Norwegian weekend rule is in all variants', async () => {
  const s = setup([{ ...event, start: { dateTime: '2030-01-15T10:00:00+01:00' } }]);
  assert.equal((await s.invoke()).sent, 1);
  for (let variant = 0; variant < 4; variant++) {
    const text = renderMessage(event, variant, config, now);
    assert.match(text, /i helgene/);
    assert.match(text, /07.00–17.00 på hverdager/);
    assert.match(text, /Klubbhuset/);
    assert.doesNotMatch(text, /KG31/);
  }
});
test('all-day dates are exclusive and actual hours are requested', () => {
  const allDay = { ...event, start: { date: '2030-01-12' }, end: { date: '2030-01-13' } };
  const text = renderMessage(allDay, 0, config, now);
  assert.match(text, /12\. januar/);
  assert.doesNotMatch(text, /13\. januar|00:00/);
  assert.match(text, /faktisk start- og sluttid/);
});
test('DST and crossing midnight show local time and both dates when needed', () => {
  const dst = {
    ...event,
    start: { dateTime: '2030-03-31T00:30:00Z' },
    end: { dateTime: '2030-03-31T02:30:00Z' },
  };
  assert.match(eventWhen(dst, 'Europe/Oslo'), /01[.:]30–04[.:]30/);
  const overnight = {
    ...event,
    start: { dateTime: '2030-01-12T22:00:00+01:00' },
    end: { dateTime: '2030-01-13T02:00:00+01:00' },
  };
  assert.match(eventWhen(overnight, 'Europe/Oslo'), /12\. januar.*13\. januar/);
});
test('calendar content cannot insert Slack mentions or markup', () => {
  const text = renderMessage({ ...event, summary: '<!channel> *falsk* <@UOTHER>' }, 0, config, now);
  assert.doesNotMatch(text, /<!channel>|<@UOTHER>|\*falsk\*/);
  assert.match(text, /<@UHELEN>/);
});
test('configuration prevents fixtures and test namespaces from leaking into live mode', () => {
  const base = {
    PROJECT_ID: 'p',
    RESOURCE_CALENDAR_ID: 'r',
    CALENDAR_SERVICE_ACCOUNT: 'sa',
    HELEN_SLACK_ID: 'UH',
    CHRISTOFFER_SLACK_ID: 'UC',
    EXPECTED_SLACK_BOT_USER_ID: 'UB',
  };
  assert.throws(() => readConfig({ ...base, RUN_MODE: 'live', FIXTURE_FILE: 'test.json' }));
  assert.throws(() =>
    readConfig({
      ...base,
      RUN_MODE: 'test',
      TEST_NAMESPACE: 'live',
      TEST_RECIPIENT_SLACK_ID: 'UT',
    }),
  );
  assert.equal(readConfig({ ...base, RUN_MODE: 'live', TEST_NAMESPACE: 'test' }).namespace, 'live');
});
