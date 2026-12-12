import { readFileSync } from 'node:fs';

import { Calendar, calendarAuth } from './calendar.js';
import type { CalendarPort } from './calendar.js';
import { readConfig } from './model.js';
import type { CalendarEvent } from './model.js';
import { preview, run, safeError } from './runner.js';
import { Slack } from './slack.js';
import { Store } from './store.js';

const log = (entry: object) => console.log(JSON.stringify(entry));
try {
  const config = readConfig();
  if (process.env.TEST_NOW && config.mode !== 'test')
    throw new Error('TEST_NOW requires test mode');
  const now = process.env.TEST_NOW ? new Date(process.env.TEST_NOW) : new Date();
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid TEST_NOW');
  const slack = new Slack(process.env.SLACK_BOT_TOKEN ?? '');
  let calendar: CalendarPort;
  if (config.fixtureFile || config.testFixture) {
    const events = config.fixtureFile
      ? (JSON.parse(readFileSync(config.fixtureFile, 'utf8')) as CalendarEvent[])
      : [
          {
            id: 'test-ventilation-flow',
            summary: 'Eksempelarrangement',
            status: 'confirmed',
            start: { dateTime: new Date(now.getTime() + 7 * 86_400_000).toISOString() },
            end: {
              dateTime: new Date(now.getTime() + 7 * 86_400_000 + 5 * 3_600_000).toISOString(),
            },
            attendees: [{ email: config.calendarId, responseStatus: 'accepted', resource: true }],
          },
        ];
    if (!Array.isArray(events)) throw new Error('Fixture must contain an event array');
    calendar = {
      list: async () => events,
      get: async (id) => events.find((event) => event.id === id),
    };
  } else calendar = new Calendar(await calendarAuth(config), config);
  if (config.previewVariants) {
    const event = (await calendar.list(now))[0];
    if (!event) throw new Error('No event for preview');
    await preview(config, slack, event, now);
  } else {
    const summary = await run(
      config,
      calendar,
      slack,
      new Store(config.projectId, config.namespace),
      now,
      log,
    );
    log({ severity: summary.errors ? 'ERROR' : 'INFO', event: 'run_complete', ...summary });
    if (summary.errors) process.exitCode = 1;
  }
} catch (error) {
  log({ severity: 'ERROR', event: 'run_failed', error: safeError(error) });
  process.exitCode = 1;
}
