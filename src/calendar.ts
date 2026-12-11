import { GoogleAuth, Impersonated, OAuth2Client } from 'google-auth-library';
import type { AuthClient } from 'google-auth-library';

import type { CalendarEvent, Config } from './model.js';

export interface CalendarPort {
  list(now: Date): Promise<CalendarEvent[]>;
  get(id: string): Promise<CalendarEvent | undefined>;
}

export class Calendar implements CalendarPort {
  constructor(
    private auth: AuthClient,
    private config: Config,
  ) {}
  private url(id?: string) {
    return `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(this.config.calendarId)}/events${id ? `/${encodeURIComponent(id)}` : ''}`;
  }
  async list(now: Date) {
    const events: CalendarEvent[] = [];
    let pageToken: string | undefined;
    do {
      const response = await this.auth.request<{ items?: CalendarEvent[]; nextPageToken?: string }>(
        {
          url: this.url(),
          params: {
            timeMin: now.toISOString(),
            timeMax: new Date(now.getTime() + this.config.lookaheadDays * 86_400_000).toISOString(),
            singleEvents: true,
            showDeleted: false,
            timeZone: this.config.timeZone,
            maxResults: 250,
            pageToken,
          },
          timeout: 25_000,
        },
      );
      events.push(...(response.data.items ?? []));
      pageToken = response.data.nextPageToken;
    } while (pageToken);
    return events;
  }
  async get(id: string) {
    try {
      return (await this.auth.request<CalendarEvent>({ url: this.url(id), timeout: 25_000 })).data;
    } catch (error) {
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 404 || status === 410) return undefined;
      throw error;
    }
  }
}

export async function calendarAuth(config: Config): Promise<AuthClient> {
  const source = await new GoogleAuth({
    scopes: ['https://www.googleapis.com/auth/cloud-platform'],
  }).getClient();
  const scopes = [
    config.calendarScope ?? 'https://www.googleapis.com/auth/calendar.events.readonly',
  ];
  if (!config.calendarSubject)
    return new Impersonated({
      sourceClient: source,
      targetPrincipal: config.calendarServiceAccount,
      targetScopes: scopes,
      lifetime: 3600,
    });
  // Existing Workspace delegation can be used without downloading a private key.
  const delegated = new OAuth2Client();
  delegated.refreshHandler = async () => {
    const now = Math.floor(Date.now() / 1000);
    const signed = await source.request<{ signedJwt: string }>({
      url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${config.calendarServiceAccount}:signJwt`,
      method: 'POST',
      data: {
        payload: JSON.stringify({
          iss: config.calendarServiceAccount,
          sub: config.calendarSubject,
          scope: scopes.join(' '),
          aud: 'https://oauth2.googleapis.com/token',
          iat: now,
          exp: now + 3600,
        }),
      },
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: signed.data.signedJwt,
      }),
      signal: AbortSignal.timeout(25_000),
    });
    const data = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!response.ok || !data.access_token)
      throw new Error(`Calendar delegation failed: ${data.error ?? response.status}`);
    return {
      access_token: data.access_token,
      expiry_date: Date.now() + (data.expires_in ?? 3600) * 1000,
    };
  };
  return delegated;
}
