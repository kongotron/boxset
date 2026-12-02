import { describe, expect, it } from 'vitest';
import { EventStore } from '../src/events.ts';
import { Alerts, sendToChannel, type Message } from '../src/notify.ts';
import type { Channel, NotificationSettings } from '../src/types.ts';
import { fakeFetch } from './helpers.ts';

const channel = (over: Partial<Channel> = {}): Channel => ({
  id: 'c1',
  type: 'ntfy',
  enabled: true,
  name: 'phone',
  settings: { server: 'https://ntfy.example', topic: 'box' },
  minSeverity: 'warning',
  ...over,
});

function setup(channels: Channel[] = [channel()]) {
  let now = new Date('2026-11-01T10:00:00Z');
  const sent: Array<{ channel: string; msg: Message }> = [];
  const settings: NotificationSettings = { channels, rules: { diskPercent: 90, cooldownHours: 6 } };
  const events = new EventStore(':memory:');
  const alerts = new Alerts({
    events,
    settings: () => settings,
    now: () => now,
    send: async (c, msg) => {
      sent.push({ channel: c.id, msg });
    },
  });
  return { alerts, events, sent, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

const down = { key: 'container:sonarr', severity: 'error' as const, app: 'sonarr', title: 'Sonarr has stopped', confirm: 2 };

describe('alerts', () => {
  it('confirms, notifies once per cooldown, then sends resolved', async () => {
    const { alerts, events, sent, advance } = setup();

    await alerts.reconcile([down]);
    expect(sent).toHaveLength(0); // first sighting only
    expect(events.list()).toHaveLength(0);

    advance(60_000);
    await alerts.reconcile([down]);
    expect(sent.map((s) => s.msg.title)).toEqual(['Sonarr has stopped']);
    expect(events.list()[0]).toMatchObject({ severity: 'error', app: 'sonarr', resolvedAt: null });

    for (let i = 0; i < 10; i++) {
      advance(60_000);
      await alerts.reconcile([down]);
    }
    expect(sent).toHaveLength(1); // inside the 6 h cooldown

    advance(6 * 3600_000);
    await alerts.reconcile([down]);
    expect(sent.map((s) => s.msg.title)).toEqual(['Sonarr has stopped', 'Still: Sonarr has stopped']);

    advance(60_000);
    await alerts.reconcile([]);
    expect(sent[2].msg).toMatchObject({ resolved: true, title: 'Sonarr has stopped' });
    expect(events.list()[0].resolvedAt).toBeTruthy();
    expect(events.problems()).toEqual([]);
  });

  it('drops a blip that clears before it is confirmed, silently', async () => {
    const { alerts, events, sent } = setup();
    await alerts.reconcile([down]);
    await alerts.reconcile([]);
    expect(sent).toEqual([]);
    expect(events.list()).toEqual([]);
  });

  it('respects channel minSeverity and enabled', async () => {
    const { alerts, sent } = setup([channel({ id: 'all', minSeverity: 'info' }), channel({ id: 'errors', minSeverity: 'error' }), channel({ id: 'off', enabled: false, minSeverity: 'info' })]);
    await alerts.reconcile([{ key: 'disk:/data', severity: 'warning', app: null, title: 'Media disk is 91% full' }]);
    expect(sent.map((s) => s.channel)).toEqual(['all']);
    await alerts.event({ severity: 'error', title: 'boom' });
    expect(sent.map((s) => s.channel)).toEqual(['all', 'all', 'errors']);
  });

  it('formats each channel type', async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    const record = ({ path, body }: { path: string; body: unknown }) => {
      calls.push({ path, body });
      return {};
    };
    const f = fakeFetch({ 'POST /botTOKEN/sendMessage': record, 'POST /api/webhooks/1/abc': record, 'POST /box': record });
    const msg: Message = { severity: 'error', title: 'VPN is not connected', detail: 'details' };
    await sendToChannel(channel({ type: 'telegram', settings: { botToken: 'TOKEN', chatId: '42' } }), msg, f);
    await sendToChannel(channel({ type: 'discord', settings: { webhookUrl: 'https://discord.com/api/webhooks/1/abc' } }), msg, f);
    await sendToChannel(channel(), msg, f);
    expect(calls[0].body).toMatchObject({ chat_id: '42', text: 'boxset: Problem: VPN is not connected\ndetails' });
    expect(calls[1].body).toMatchObject({ content: 'boxset: Problem: VPN is not connected\ndetails' });
    expect(calls[2].path).toBe('/box');
    await expect(sendToChannel(channel({ type: 'telegram', settings: {} }), msg, f)).rejects.toThrow(/bot token/);
  });
});
