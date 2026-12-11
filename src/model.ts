import { createHash } from 'node:crypto';

export interface EventTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}
export interface CalendarEvent {
  id: string;
  summary?: string;
  status?: string;
  htmlLink?: string;
  organizer?: { email?: string };
  creator?: { email?: string };
  start?: EventTime;
  end?: EventTime;
  endTimeUnspecified?: boolean;
  recurringEventId?: string;
  originalStartTime?: EventTime;
  attendees?: { email?: string; responseStatus?: string; resource?: boolean }[];
}
export interface SentMessage {
  channel: string;
  ts: string;
  recipient: string;
  localDate: string;
  variant: number;
}
export interface Delivery {
  id: string;
  channel: string;
  recipient: string;
  localDate: string;
  variant: number;
  reservedAt: string;
}
export interface Booking {
  key: string;
  event: CalendarEvent;
  status: 'active' | 'inactive' | 'needs_owner' | 'acknowledged' | 'uncertain';
  ownerEmail?: string;
  messages: SentMessage[];
  pending: Delivery | null;
  acknowledgedAt?: string;
  ackMessageTs?: string;
  lastSentLocalDate?: string;
  error?: string | null;
}
export interface Config {
  projectId: string;
  calendarId: string;
  calendarServiceAccount: string;
  calendarSubject?: string;
  calendarScope?: string;
  mode: 'dry-run' | 'test' | 'live';
  namespace: string;
  timeZone: string;
  lookaheadDays: number;
  helenId: string;
  christofferId: string;
  testRecipient?: string;
  expectedBotUserId: string;
  ownerOverrides: Record<string, string>;
  aliases: Record<string, string>;
  fixtureFile?: string;
  testFixture?: boolean;
  previewVariants: boolean;
}
export const bookingKey = (calendarId: string, eventId: string) =>
  createHash('sha256').update(`${calendarId}\0${eventId}`).digest('hex');
export const localDate = (date: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);

export function isCurrentBooking(
  event: CalendarEvent,
  calendarId: string,
  now: Date,
  timeZone: string,
): boolean {
  if (event.status === 'cancelled') return false;
  if (
    !event.attendees?.some(
      (a) => a.email?.toLowerCase() === calendarId.toLowerCase() && a.responseStatus === 'accepted',
    )
  )
    return false;
  if (event.start?.date) return !!event.end?.date && event.end.date > localDate(now, timeZone);
  const start = Date.parse(event.start?.dateTime ?? '');
  return Number.isFinite(start) && start > now.getTime();
}

export function ownerEmail(event: CalendarEvent, config: Config): string | undefined {
  const override = config.ownerOverrides[event.id];
  const personal = [override, event.organizer?.email, event.creator?.email].find(
    (email) => email && !/@(group|resource)\.calendar\.google\.com$/i.test(email),
  );
  return personal ? (config.aliases[personal.toLowerCase()] ?? personal.toLowerCase()) : undefined;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = (key: string) => {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Missing ${key}`);
    return value;
  };
  const mode = env.RUN_MODE ?? 'dry-run';
  if (!['dry-run', 'test', 'live'].includes(mode)) throw new Error('Invalid RUN_MODE');
  const namespace =
    mode === 'live' ? 'live' : mode === 'test' ? (env.TEST_NAMESPACE ?? 'test') : 'dry-run';
  if (
    !/^[a-zA-Z0-9_-]{1,80}$/.test(namespace) ||
    (mode === 'test' && !namespace.startsWith('test'))
  )
    throw new Error('Invalid namespace');
  const lookaheadDays = Number(env.LOOKAHEAD_DAYS ?? 60);
  if (!Number.isInteger(lookaheadDays) || lookaheadDays < 1 || lookaheadDays > 365)
    throw new Error('Invalid LOOKAHEAD_DAYS');
  const fixtureFile = env.FIXTURE_FILE;
  const testFixture = env.TEST_FIXTURE === 'true';
  const previewVariants = env.PREVIEW_VARIANTS === 'true';
  if (mode !== 'test' && (fixtureFile || testFixture || previewVariants))
    throw new Error('Fixtures and previews require test mode');
  const timeZone = env.TIME_ZONE ?? 'Europe/Oslo';
  const calendarScope =
    env.CALENDAR_SCOPE ?? 'https://www.googleapis.com/auth/calendar.events.readonly';
  if (
    ![
      'https://www.googleapis.com/auth/calendar.events.readonly',
      'https://www.googleapis.com/auth/calendar',
    ].includes(calendarScope)
  )
    throw new Error('Invalid CALENDAR_SCOPE');
  localDate(new Date(), timeZone);
  const ids = [
    required('HELEN_SLACK_ID'),
    required('CHRISTOFFER_SLACK_ID'),
    required('EXPECTED_SLACK_BOT_USER_ID'),
  ];
  if (ids.some((id) => !/^[UW][A-Z0-9]+$/.test(id))) throw new Error('Invalid Slack user ID');
  const testRecipient = mode === 'test' ? required('TEST_RECIPIENT_SLACK_ID') : undefined;
  if (testRecipient && !/^[UW][A-Z0-9]+$/.test(testRecipient))
    throw new Error('Invalid test recipient');
  const mapping = (key: string): Record<string, string> => {
    const value: unknown = JSON.parse(env[key] ?? '{}');
    if (
      !value ||
      Array.isArray(value) ||
      typeof value !== 'object' ||
      Object.values(value).some((v) => typeof v !== 'string')
    )
      throw new Error(`Invalid ${key}`);
    return value as Record<string, string>;
  };
  return {
    projectId: required('PROJECT_ID'),
    calendarId: required('RESOURCE_CALENDAR_ID'),
    calendarServiceAccount: required('CALENDAR_SERVICE_ACCOUNT'),
    calendarSubject: env.CALENDAR_SUBJECT,
    calendarScope,
    mode: mode as Config['mode'],
    namespace,
    timeZone,
    lookaheadDays,
    helenId: ids[0]!,
    christofferId: ids[1]!,
    expectedBotUserId: ids[2]!,
    testRecipient,
    ownerOverrides: mapping('OWNER_OVERRIDES_JSON'),
    aliases: mapping('EMAIL_ALIASES_JSON'),
    fixtureFile,
    testFixture,
    previewVariants,
  };
}
