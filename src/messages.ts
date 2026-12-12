import { readFileSync } from 'node:fs';

import type { CalendarEvent, Config } from './model.js';

const templates = JSON.parse(
  readFileSync(new URL('../docs/klubbhus-ventilation-messages.json', import.meta.url), 'utf8'),
) as {
  first_message: string;
  reminders: string[];
  all_day_time_note: string;
  unknown_end_time_note: string;
  late_booking_note: string;
};
const escape = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[*_~`]/g, '');

export function eventWhen(event: CalendarEvent, timeZone: string): string {
  const day = (value: string) =>
    new Intl.DateTimeFormat('nb-NO', {
      timeZone,
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(new Date(value.length === 10 ? `${value}T12:00:00Z` : value));
  const time = (value: string) =>
    new Intl.DateTimeFormat('nb-NO', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(value));
  if (event.start?.date) {
    const first = event.start.date;
    const last = new Date(`${event.end?.date ?? first}T12:00:00Z`);
    last.setUTCDate(last.getUTCDate() - 1);
    const lastDate = last.toISOString().slice(0, 10);
    return lastDate > first
      ? `${day(first)} til ${day(lastDate)} (heldagsbooking)`
      : `${day(first)} (heldagsbooking)`;
  }
  const start = event.start?.dateTime;
  if (!start) throw new Error('Event is missing start time');
  const end = event.end?.dateTime;
  if (!end || event.endTimeUnspecified) return `${day(start)} fra kl. *${time(start)}*`;
  const sameDay =
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(start)) ===
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(end));
  return sameDay
    ? `${day(start)} kl. *${time(start)}–${time(end)}*`
    : `${day(start)} kl. *${time(start)}* til ${day(end)} kl. *${time(end)}*`;
}

export function renderMessage(
  event: CalendarEvent,
  variant: number,
  config: Config,
  now: Date,
): string {
  let template =
    variant === 0
      ? templates.first_message
      : templates.reminders[(variant - 1) % templates.reminders.length]!;
  const notes: string[] = [];
  if (event.start?.date) notes.push(templates.all_day_time_note);
  else if (event.endTimeUnspecified || !event.end?.dateTime)
    notes.push(templates.unknown_end_time_note);
  const hoursUntilStart = (Date.parse(event.start?.dateTime ?? '') - now.getTime()) / 3_600_000;
  if (hoursUntilStart > 0 && hoursUntilStart < 48) notes.push(templates.late_booking_note);
  const values: Record<string, string> = {
    event_title: escape(event.summary || 'Arrangement i Klubbhuset'),
    event_when: eventWhen(event, config.timeZone),
    event_time_note: notes.join('\n'),
    helen_slack_id: config.helenId,
    christoffer_slack_id: config.christofferId,
  };
  template = template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');
  if (event.htmlLink) {
    const url = new URL(event.htmlLink);
    if (
      url.protocol === 'https:' &&
      ['calendar.google.com', 'www.google.com'].includes(url.hostname)
    )
      template += `\n\n<${url.href.replaceAll('|', '%7C')}|Åpne bookingen i kalenderen>`;
  }
  return template.replace(/\n{3,}/g, '\n\n');
}
