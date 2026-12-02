// Dev-only fetch shim, loaded by main.tsx when VITE_MOCK=1. Never part of a production build.
import type { AppAction, Channel, NotificationSettings } from '../lib/types';
import { LOG_LINES, makeState } from './data';

const params = new URLSearchParams(location.search);
if (params.get('scenario')) sessionStorage.setItem('boxset-mock-scenario', params.get('scenario')!);
const ok = sessionStorage.getItem('boxset-mock-scenario') === 'ok';
const S = makeState(ok);

let authed = sessionStorage.getItem('boxset-mock-authed') === '1';
const realFetch = window.fetch.bind(window);

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setupSummary() {
  return {
    done: S.steps.filter((s) => s.status === 'done').length,
    total: S.steps.length,
    failed: S.steps.filter((s) => s.status === 'failed').length,
  };
}

async function handle(method: string, path: string, query: URLSearchParams, body: any): Promise<Response> {
  await wait(180 + Math.random() * 220);

  if (path === '/health') return json({ ok: true, version: '0.1.0-mock' });
  if (path === '/auth/me') return json({ authed });
  if (path === '/auth/login') {
    if (!body?.password || body.password === 'wrong') return json({ error: 'Wrong password' }, 401);
    authed = true;
    sessionStorage.setItem('boxset-mock-authed', '1');
    return json({ ok: true });
  }
  if (path === '/auth/logout') {
    authed = false;
    sessionStorage.removeItem('boxset-mock-authed');
    return json({ ok: true });
  }
  if (!authed) return json({ error: 'Not signed in' }, 401);

  let m: RegExpMatchArray | null;
  if (path === '/overview')
    return json({ apps: S.apps, disk: S.disk, vpn: S.vpn.status, setup: setupSummary(), events: S.events.slice(0, 10) });
  if (path === '/apps' && method === 'GET') return json(S.apps);
  if (path === '/apps' && method === 'PUT') {
    const want: string[] = body.apps;
    const have = S.apps.map((a) => a.id).filter((id) => id !== 'gluetun');
    const added = want.filter((id) => !have.includes(id));
    const removed = have.filter((id) => !want.includes(id));
    S.apps = S.apps.filter((a) => a.id === 'gluetun' || want.includes(a.id));
    for (const id of added) {
      const c = S.catalog.find((x) => x.id === id)!;
      S.apps.push({ id, name: c.name, category: c.category, url: `http://${location.hostname}:9${Math.floor(Math.random() * 900 + 100)}`, state: 'restarting', healthy: null, version: null, viaVpn: false, cpuPercent: null, memMB: null, uptimeSeconds: null, warnings: [], manualSteps: c.manualSteps });
    }
    await wait(1200);
    return json({ ok: true, added, removed });
  }
  if ((m = path.match(/^\/apps\/([^/]+)\/logs$/))) {
    const app = S.apps.find((a) => a.id === m![1]);
    const n = Number(query.get('lines') ?? 200);
    return json({ lines: LOG_LINES(app?.name ?? m[1]).slice(-n) });
  }
  if ((m = path.match(/^\/apps\/([^/]+)\/(start|stop|restart|update)$/)) && method === 'POST') {
    const app = S.apps.find((a) => a.id === m![1]);
    if (!app) return json({ error: 'No such app' }, 404);
    const action = m[2] as AppAction;
    await wait(action === 'update' ? 2200 : 900);
    if (action === 'update' && app.id === 'lidarr') return json({ ok: false, message: 'Pulling the new image failed: no space left on device.' });
    if (action === 'stop') Object.assign(app, { state: 'stopped', healthy: null, cpuPercent: null, memMB: null, uptimeSeconds: null });
    else Object.assign(app, { state: 'running', healthy: true, cpuPercent: 0.5, memMB: 200, uptimeSeconds: 2, warnings: [] });
    const verb = { start: 'started', stop: 'stopped', restart: 'restarted', update: 'is up to date' }[action];
    return json({ ok: true, message: `${app.name} ${verb}.` });
  }
  if (path === '/catalog') return json({ apps: S.catalog, installed: S.apps.map((a) => a.id).filter((id) => id !== 'gluetun') });
  if (path === '/disk') return json(S.disk);
  if (path === '/vpn' && method === 'GET') return json(S.vpn);
  if (path === '/vpn' && method === 'PUT') {
    const { provider, type, countries, values } = body;
    const fields: Record<string, { set: boolean }> = {};
    const p = S.vpn.providers.find((x) => x.id === provider)!;
    for (const f of p.fields[type as 'wireguard' | 'openvpn'] ?? []) {
      const before = provider === S.vpn.config.provider && type === S.vpn.config.type && S.vpn.config.fields[f.key]?.set;
      fields[f.key] = { set: Boolean(values[f.key]) || Boolean(before) };
    }
    S.vpn.config = { provider, type, countries, fields };
    await wait(800);
    return json({ ok: true });
  }
  if (path === '/vpn/test') {
    await wait(1500);
    S.vpn.status = { ...(S.vpn.status ?? { connected: false, publicIp: null, country: null, provider: S.vpn.config.provider }), checkedAt: new Date().toISOString() };
    return json(S.vpn.status);
  }
  if (path === '/setup') return json({ steps: S.steps });
  if ((m = path.match(/^\/setup\/(.+)\/retry$/))) {
    const step = S.steps.find((s) => s.id === decodeURIComponent(m![1]));
    if (!step) return json({ error: 'No such step' }, 404);
    step.status = 'running';
    step.updatedAt = new Date().toISOString();
    setTimeout(() => {
      step.status = 'failed';
      step.detail = 'Still could not reach 1337x. Check the VPN page, then try again.';
      step.updatedAt = new Date().toISOString();
    }, 4000);
    return json({ ok: true });
  }
  if (path === '/notifications' && method === 'GET') return json({ channels: S.channels, rules: S.rules } satisfies NotificationSettings);
  if (path === '/notifications' && method === 'PUT') {
    const next = body as NotificationSettings;
    S.channels = next.channels.map((c: Channel) => {
      const old = S.channels.find((o) => o.id === c.id);
      const secretKey = c.type === 'telegram' ? 'botToken' : c.type === 'discord' ? 'webhookUrl' : null;
      const secretSet = secretKey ? Boolean(c.settings[secretKey]) || Boolean(old?.secretSet) : undefined;
      return { ...c, settings: secretKey ? { ...c.settings, [secretKey]: '' } : c.settings, secretSet };
    });
    S.rules = next.rules;
    return json({ ok: true });
  }
  if (path === '/notifications/test') {
    await wait(700);
    const c = S.channels.find((x) => x.id === body.channelId);
    if (c?.type === 'ntfy') return json({ ok: false, message: 'ntfy.sh answered 429: too many requests. Try again in a minute.' }, 502);
    return json({ ok: true, message: `Test message sent to ${c?.name ?? 'the channel'}.` });
  }
  if (path === '/events') {
    const limit = Number(query.get('limit') ?? 50);
    const before = query.get('before');
    const list = before ? S.events.filter((e) => Number(e.id) < Number(before)) : S.events;
    return json(list.slice(0, limit));
  }
  if (path === '/credentials') return json(S.credentials);
  return json({ error: `Mock has no ${method} ${path}` }, 404);
}

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const u = new URL(href, location.origin);
  if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) return realFetch(input, init);
  const method = (init?.method ?? 'GET').toUpperCase();
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  return handle(method, u.pathname.slice(4), u.searchParams, body);
};

console.info(`[boxset] mock API on (${ok ? 'healthy' : 'problems'} scenario). Any password works except "wrong".`);
