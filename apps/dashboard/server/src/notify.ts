import type { Channel, NotificationSettings, Severity } from './types.ts';
import type { EventStore } from './events.ts';

const RANK: Record<Severity, number> = { info: 0, warning: 1, error: 2 };

/** Settings keys that hold secrets, per channel type. Returned blank by the API. */
export const SECRET_KEYS: Record<Channel['type'], string[]> = {
  telegram: ['botToken'],
  discord: ['webhookUrl'],
  ntfy: ['token'],
};

export interface Message {
  severity: Severity;
  title: string;
  detail?: string;
  resolved?: boolean;
}

export type Fetch = typeof fetch;

export async function sendToChannel(channel: Channel, msg: Message, doFetch: Fetch = fetch): Promise<void> {
  const prefix = msg.resolved ? 'Resolved: ' : msg.severity === 'error' ? 'Problem: ' : msg.severity === 'warning' ? 'Warning: ' : '';
  const text = `boxset: ${prefix}${msg.title}${msg.detail ? `\n${msg.detail}` : ''}`;
  const s = channel.settings;
  let res: Response;
  if (channel.type === 'telegram') {
    if (!s.botToken || !s.chatId) throw new Error('Telegram needs a bot token and chat id');
    res = await doFetch(`https://api.telegram.org/bot${s.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: s.chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15000),
    });
  } else if (channel.type === 'discord') {
    if (!s.webhookUrl) throw new Error('Discord needs a webhook URL');
    res = await doFetch(s.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text.slice(0, 1900), username: 'boxset' }),
      signal: AbortSignal.timeout(15000),
    });
  } else {
    if (!s.topic) throw new Error('ntfy needs a topic');
    const server = (s.server || 'https://ntfy.sh').replace(/\/+$/, '');
    const headers: Record<string, string> = {
      Title: `boxset: ${prefix}${msg.title}`.replace(/[^\x20-\x7e]/g, ''),
      Priority: msg.resolved ? '2' : msg.severity === 'error' ? '4' : '3',
      Tags: msg.resolved ? 'white_check_mark' : msg.severity === 'error' ? 'rotating_light' : msg.severity === 'warning' ? 'warning' : 'information_source',
    };
    if (s.token) headers.Authorization = `Bearer ${s.token}`;
    res = await doFetch(`${server}/${encodeURIComponent(s.topic)}`, {
      method: 'POST',
      headers,
      body: msg.detail ?? msg.title,
      signal: AbortSignal.timeout(15000),
    });
  }
  if (!res.ok) throw new Error(`${channel.type} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

export interface Problem {
  /** Stable id for one problem, e.g. "container:sonarr" or "disk:/data". */
  key: string;
  severity: Severity;
  app: string | null;
  title: string;
  detail?: string;
  /** Cycles in a row it must be seen before it counts (filters restarts and blips). */
  confirm?: number;
}

/**
 * Turns the full list of current problems from each monitor pass into events and
 * notifications: one notification when a problem is confirmed, a reminder after each
 * cooldown, and a "resolved" message when it goes away.
 */
export class Alerts {
  private readonly events: EventStore;
  private readonly settings: () => NotificationSettings;
  private readonly send: (channel: Channel, msg: Message) => Promise<void>;
  private readonly now: () => Date;
  private readonly onError: (err: unknown, channel: Channel) => void;

  constructor(opts: {
    events: EventStore;
    settings: () => NotificationSettings;
    send?: (channel: Channel, msg: Message) => Promise<void>;
    now?: () => Date;
    onError?: (err: unknown, channel: Channel) => void;
  }) {
    this.events = opts.events;
    this.settings = opts.settings;
    this.send = opts.send ?? ((c, m) => sendToChannel(c, m));
    this.now = opts.now ?? (() => new Date());
    this.onError = opts.onError ?? ((err, c) => console.error(`notify ${c.name}:`, err instanceof Error ? err.message : err));
  }

  async reconcile(current: Problem[]): Promise<void> {
    const now = this.now();
    const nowIso = now.toISOString();
    const cooldownMs = this.settings().rules.cooldownHours * 3600_000;
    const stored = new Map(this.events.problems().map((p) => [p.key, p]));
    const seen = new Set<string>();

    for (const p of current) {
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      const row = stored.get(p.key) ?? { key: p.key, eventId: null, firstSeen: nowIso, lastNotified: null, seenCount: 0 };
      row.seenCount += 1;
      if (row.eventId === null && row.seenCount >= (p.confirm ?? 1)) {
        row.eventId = this.events.add({ severity: p.severity, app: p.app, title: p.title, detail: p.detail, key: p.key, at: nowIso }).id;
        row.lastNotified = nowIso;
        await this.notify({ severity: p.severity, title: p.title, detail: p.detail });
      } else if (row.eventId !== null && row.lastNotified && now.getTime() - Date.parse(row.lastNotified) >= cooldownMs) {
        row.lastNotified = nowIso;
        await this.notify({ severity: p.severity, title: `Still: ${p.title}`, detail: p.detail });
      }
      this.events.upsertProblem(row);
    }

    for (const [key, row] of stored) {
      if (seen.has(key)) continue;
      this.events.deleteProblem(key);
      if (row.eventId === null) continue;
      const ev = this.events.get(row.eventId);
      this.events.resolve(row.eventId, nowIso);
      if (ev) await this.notify({ severity: ev.severity, title: ev.title, resolved: true });
    }
  }

  /** One-off event (wiring finished, watchdog acted) with a notification by severity. */
  async event(e: { severity: Severity; app?: string | null; title: string; detail?: string }): Promise<void> {
    this.events.add(e);
    await this.notify(e);
  }

  async notify(msg: Message): Promise<void> {
    for (const channel of this.settings().channels) {
      if (!channel.enabled || RANK[msg.severity] < RANK[channel.minSeverity]) continue;
      try {
        await this.send(channel, msg);
      } catch (err) {
        this.onError(err, channel);
      }
    }
  }
}
