import { setTimeout as delay } from 'node:timers/promises';

import type { Delivery } from './model.js';

export class SlackError extends Error {
  constructor(
    public method: string,
    public code: string,
  ) {
    super(`Slack ${method}: ${code}`);
  }
}
interface Response {
  ok: boolean;
  error?: string;
  [key: string]: unknown;
}
export interface SlackPort {
  verifyIdentity(expectedUserId: string): Promise<void>;
  lookupUser(email: string): Promise<string | undefined>;
  openDM(userId: string): Promise<string>;
  acknowledged(channel: string, ts: string): Promise<boolean>;
  send(text: string, delivery: Delivery): Promise<{ channel: string; ts: string }>;
  findDelivery(delivery: Delivery): Promise<{ channel: string; ts: string } | undefined>;
}
export class Slack implements SlackPort {
  constructor(
    private token: string,
    private request: typeof fetch = fetch,
  ) {
    if (!token.startsWith('xoxb-'))
      throw new Error('SLACK_BOT_TOKEN must be the existing bot token');
  }
  private async call<T>(method: string, args: object = {}, write = false): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const body = new URLSearchParams(
        Object.entries(args)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => [
            key,
            typeof value === 'object' ? JSON.stringify(value) : String(value),
          ]),
      );
      const response = await this.request(`https://slack.com/api/${method}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/x-www-form-urlencoded; charset=utf-8',
        },
        body,
        signal: AbortSignal.timeout(25_000),
      });
      if (response.status === 429 && attempt < 3) {
        const seconds = Number(response.headers.get('retry-after') ?? '1');
        if (!Number.isFinite(seconds) || seconds > 60) throw new SlackError(method, 'rate_limited');
        await delay(Math.max(1, seconds) * 1000);
        continue;
      }
      if (response.status >= 500 && !write && attempt < 2) {
        await delay(1000 * 2 ** attempt);
        continue;
      }
      if (!response.ok) throw new SlackError(method, `http_${response.status}`);
      const result = (await response.json()) as Response;
      if (!result.ok) throw new SlackError(method, result.error ?? 'unknown_error');
      return result as T;
    }
  }
  async verifyIdentity(expectedUserId: string) {
    const result = await this.call<{ user_id: string; bot_id?: string }>('auth.test');
    if (!result.bot_id || result.user_id !== expectedUserId)
      throw new Error('Slack token does not belong to the configured Techfolks lille hjelper bot');
  }
  async lookupUser(email: string) {
    try {
      const { user } = await this.call<{
        user: { id: string; deleted?: boolean; is_bot?: boolean };
      }>('users.lookupByEmail', { email });
      return user.deleted || user.is_bot ? undefined : user.id;
    } catch (error) {
      if (error instanceof SlackError && error.code === 'users_not_found') return undefined;
      throw error;
    }
  }
  async openDM(userId: string) {
    const { channel } = await this.call<{ channel: { id: string } }>('conversations.open', {
      users: userId,
    });
    return channel.id;
  }
  async acknowledged(channel: string, ts: string) {
    const result = await this.call<{ message: { reactions?: { name: string; count: number }[] } }>(
      'reactions.get',
      { channel, timestamp: ts, full: true },
    );
    return result.message.reactions?.some((r) => r.name === 'bufo-ok' && r.count > 0) ?? false;
  }
  async send(text: string, delivery: Delivery) {
    const { channel, ts } = await this.call<{ channel: string; ts: string }>(
      'chat.postMessage',
      {
        channel: delivery.channel,
        text,
        unfurl_links: false,
        unfurl_media: false,
        metadata: { event_type: 'ventilation_reminder', event_payload: { send_id: delivery.id } },
      },
      true,
    );
    return { channel, ts };
  }
  async findDelivery(delivery: Delivery) {
    let cursor: string | undefined;
    do {
      const result = await this.call<{
        messages: {
          ts: string;
          metadata?: { event_type?: string; event_payload?: { send_id?: string } };
        }[];
        response_metadata?: { next_cursor?: string };
      }>('conversations.history', {
        channel: delivery.channel,
        oldest: String(Date.parse(delivery.reservedAt) / 1000 - 60),
        limit: 100,
        include_all_metadata: true,
        cursor,
      });
      const found = result.messages.find(
        (m) =>
          m.metadata?.event_type === 'ventilation_reminder' &&
          m.metadata.event_payload?.send_id === delivery.id,
      );
      if (found) return { channel: delivery.channel, ts: found.ts };
      cursor = result.response_metadata?.next_cursor || undefined;
    } while (cursor);
    return undefined;
  }
}
