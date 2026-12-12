import { randomUUID } from 'node:crypto';

import type { CalendarPort } from './calendar.js';
import { renderMessage } from './messages.js';
import { bookingKey, isCurrentBooking, localDate, ownerEmail } from './model.js';
import type { Booking, CalendarEvent, Config, Delivery } from './model.js';
import type { SlackPort } from './slack.js';
import type { StateStore } from './store.js';

export interface Summary {
  mode: string;
  candidates: number;
  sent: number;
  acknowledged: number;
  inactive: number;
  errors: number;
  skipped: number;
  locked?: boolean;
}
export const safeError = (error: unknown) =>
  (error instanceof Error ? error.message : 'Unknown error')
    .replace(/xox[baprs]-[\w-]+/g, '[REDACTED]')
    .slice(0, 500);
type Logger = (entry: object) => void;

function recordSent(booking: Booking, delivery: Delivery, result: { channel: string; ts: string }) {
  if (
    !booking.messages.some(
      (message) => message.ts === result.ts && message.channel === result.channel,
    )
  ) {
    booking.messages.push({
      ...result,
      recipient: delivery.recipient,
      localDate: delivery.localDate,
      variant: delivery.variant,
    });
  }
  booking.lastSentLocalDate = delivery.localDate;
  booking.pending = null;
  booking.status = 'active';
  booking.error = null;
}

export async function run(
  config: Config,
  calendar: CalendarPort,
  slack: SlackPort,
  store: StateStore,
  now = new Date(),
  log: Logger = console.log,
): Promise<Summary> {
  const summary: Summary = {
    mode: config.mode,
    candidates: 0,
    sent: 0,
    acknowledged: 0,
    inactive: 0,
    errors: 0,
    skipped: 0,
  };
  await slack.verifyIdentity(config.expectedBotUserId);
  const events = await calendar.list(now);
  if (config.mode === 'dry-run') {
    for (const event of events.filter((event) =>
      isCurrentBooking(event, config.calendarId, now, config.timeZone),
    )) {
      const owner = ownerEmail(event, config);
      const user = owner ? await slack.lookupUser(owner) : undefined;
      log({
        severity: 'INFO',
        event: 'dry_run_candidate',
        eventId: event.id,
        ownerEmail: owner,
        slackUserId: user,
        message: renderMessage(event, 0, config, now),
      });
      summary.candidates++;
      if (!user) summary.errors++;
    }
    return summary;
  }
  const id = randomUUID();
  // Locks use wall time even when a synthetic test date is supplied.
  if (!(await store.claimRun(id, new Date()))) return { ...summary, locked: true };
  try {
    const previous = await store.list();
    const byKey = new Map(previous.map((booking) => [booking.key, booking]));
    const byEvent = new Map(events.map((event) => [event.id, event]));
    for (const booking of previous) {
      if (booking.acknowledgedAt || byEvent.has(booking.event.id)) continue;
      try {
        const latest = await calendar.get(booking.event.id);
        if (latest) byEvent.set(latest.id, latest);
        else {
          booking.status = 'inactive';
          await store.save(booking);
          summary.inactive++;
        }
      } catch (error) {
        summary.errors++;
        log({
          severity: 'ERROR',
          event: 'calendar_reconcile_failed',
          bookingKey: booking.key,
          error: safeError(error),
        });
      }
    }
    const windowEnd = now.getTime() + config.lookaheadDays * 86_400_000;
    for (const event of byEvent.values()) {
      const key = bookingKey(config.calendarId, event.id);
      const booking: Booking = byKey.get(key) ?? {
        key,
        event,
        status: 'active',
        messages: [],
        pending: null,
      };
      if (booking.acknowledgedAt) {
        summary.skipped++;
        continue;
      }
      booking.event = event;
      try {
        const start = event.start?.dateTime
          ? Date.parse(event.start.dateTime)
          : Date.parse(`${event.start?.date}T00:00:00Z`);
        if (
          !isCurrentBooking(event, config.calendarId, now, config.timeZone) ||
          start >= windowEnd
        ) {
          booking.status = 'inactive';
          await store.save(booking);
          summary.inactive++;
          continue;
        }
        summary.candidates++;
        // A timed-out send may have reached Slack. Recover its timestamp before checking reactions.
        if (booking.pending) {
          const result = await slack.findDelivery(booking.pending);
          if (!result)
            throw new Error(
              'Uncertain Slack delivery: inspect the bot DM before clearing pending state',
            );
          recordSent(booking, booking.pending, result);
          await store.save(booking);
        }
        let acknowledged = false;
        let reactionError: unknown;
        for (const message of booking.messages) {
          try {
            if (await slack.acknowledged(message.channel, message.ts)) {
              booking.acknowledgedAt = new Date().toISOString();
              booking.ackMessageTs = message.ts;
              booking.status = 'acknowledged';
              booking.error = null;
              await store.save(booking);
              summary.acknowledged++;
              acknowledged = true;
              break;
            }
          } catch (error) {
            reactionError = error;
          }
        }
        if (acknowledged) continue;
        if (reactionError) throw reactionError;
        const today = localDate(now, config.timeZone);
        if (booking.lastSentLocalDate === today) {
          summary.skipped++;
          continue;
        }
        const owner = ownerEmail(event, config);
        booking.ownerEmail = owner;
        const recipient =
          config.mode === 'test'
            ? config.testRecipient
            : owner
              ? await slack.lookupUser(owner)
              : undefined;
        if (!recipient) {
          booking.status = 'needs_owner';
          throw new Error('No active Slack recipient; configure an owner override or email alias');
        }
        const channel = await slack.openDM(recipient);
        const variant = booking.messages.length;
        const delivery: Delivery = {
          id: `${key}-${today}`,
          channel,
          recipient,
          localDate: today,
          variant,
          reservedAt: new Date().toISOString(),
        };
        booking.status = 'active';
        booking.error = null;
        await store.save(booking);
        if (!(await store.reserve(key, delivery))) {
          summary.skipped++;
          continue;
        }
        booking.pending = delivery;
        let text = renderMessage(event, variant, config, now);
        if (config.mode === 'test')
          text =
            '*TEST – ventilasjonspåminnelse*\n_Kun test. Ingen bestilling er nødvendig._\n\n' +
            text;
        const result = await slack.send(text, delivery);
        recordSent(booking, delivery, result);
        await store.save(booking);
        summary.sent++;
      } catch (error) {
        if (booking.pending) booking.status = 'uncertain';
        booking.error = safeError(error);
        // Keep the pending delivery even if Slack succeeded but Firestore failed.
        try {
          await store.save(booking);
        } catch {
          /* The reserved pending record remains in Firestore. */
        }
        summary.errors++;
        log({
          severity: 'ERROR',
          event: 'booking_failed',
          bookingKey: key,
          error: safeError(error),
        });
      }
    }
    await store.finishRun(id, summary);
    return summary;
  } finally {
    await store.releaseRun(id);
  }
}

export async function preview(config: Config, slack: SlackPort, event: CalendarEvent, now: Date) {
  if (config.mode !== 'test' || !config.testRecipient)
    throw new Error('Previews require test mode and recipient');
  await slack.verifyIdentity(config.expectedBotUserId);
  const channel = await slack.openDM(config.testRecipient);
  for (let variant = 0; variant < 4; variant++) {
    const label = variant === 0 ? 'Første melding' : `Påminnelse ${variant}`;
    const text = `*TEST – ${label}*\n_Kun tekstprøve. Ingen bestilling er nødvendig._\n\n${renderMessage(event, variant, config, now)}`;
    const result = await slack.send(text, {
      id: `test-preview-${randomUUID()}`,
      channel,
      recipient: config.testRecipient,
      localDate: localDate(now, config.timeZone),
      variant,
      reservedAt: now.toISOString(),
    });
    console.log(JSON.stringify({ severity: 'INFO', event: 'preview_sent', variant, ...result }));
  }
}
