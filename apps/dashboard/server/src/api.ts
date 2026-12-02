import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { APPS, VPN_PROVIDERS, getApp } from '@boxset/catalog';
import { SESSION_COOKIE } from './auth.ts';
import { VERSION, type Box } from './box.ts';
import { randomSecret } from './crypto.ts';
import type { AppSnapshot } from './monitor.ts';
import { SECRET_KEYS, sendToChannel } from './notify.ts';
import { readSecrets } from './secrets.ts';
import type { AppStatus, Channel, NotificationSettings, Severity } from './types.ts';
import { gluetunStatus, readEnvFile, vpnConfigView } from './vpn.ts';

type Env = { Variables: { box: Box } };

const SEVERITIES: Severity[] = ['info', 'warning', 'error'];

function clientIp(c: Context): string {
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? 'unknown';
}

/** Hostname the browser used, so app links point at the same machine. */
function browserHost(c: Context): string {
  const host = c.req.header('host') ?? 'localhost';
  return host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
}

function withUrl(c: Context, a: AppSnapshot): AppStatus {
  const { port, path, ...rest } = a;
  return { ...rest, url: `http://${browserHost(c)}:${port}${path === '/' ? '' : path}` };
}

async function body<T>(c: Context): Promise<T | null> {
  try {
    return (await c.req.json()) as T;
  } catch {
    return null;
  }
}

/** Secrets never leave the server: blank them and say whether one is stored. */
export function publicChannel(ch: Channel): Channel {
  const secrets = SECRET_KEYS[ch.type] ?? [];
  const settings = { ...ch.settings };
  let secretSet = false;
  for (const k of secrets) {
    if (settings[k]) secretSet = true;
    settings[k] = '';
  }
  return { ...ch, settings, secretSet };
}

/** Blank secret = keep what was stored for that channel id. */
export function mergeNotifications(current: NotificationSettings, input: Partial<NotificationSettings>): NotificationSettings | string {
  const channels: Channel[] = [];
  for (const raw of input.channels ?? []) {
    if (!raw || !['telegram', 'discord', 'ntfy'].includes(raw.type)) return 'Channel type must be telegram, discord or ntfy.';
    const id = typeof raw.id === 'string' && raw.id ? raw.id : `ch_${randomSecret(8)}`;
    const old = current.channels.find((c) => c.id === id && c.type === raw.type);
    const settings: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.settings ?? {})) if (typeof v === 'string') settings[k] = v.trim();
    for (const k of SECRET_KEYS[raw.type]) {
      if (!settings[k] && old?.settings[k]) settings[k] = old.settings[k];
    }
    channels.push({
      id,
      type: raw.type,
      enabled: raw.enabled !== false,
      name: String(raw.name ?? raw.type).slice(0, 60),
      settings,
      minSeverity: SEVERITIES.includes(raw.minSeverity) ? raw.minSeverity : 'warning',
    });
  }
  const rules = { ...current.rules, ...(input.rules ?? {}) };
  const diskPercent = Number(rules.diskPercent);
  const cooldownHours = Number(rules.cooldownHours);
  if (!Number.isFinite(diskPercent) || diskPercent < 50 || diskPercent > 99) return 'Disk warning must be between 50 and 99 percent.';
  if (!Number.isFinite(cooldownHours) || cooldownHours < 0 || cooldownHours > 168) return 'Cooldown must be between 0 and 168 hours.';
  return { channels, rules: { diskPercent, cooldownHours } };
}

export function createApi(box: Box): Hono<Env> {
  const app = new Hono<Env>();

  app.use('/api/*', async (c, next) => {
    c.set('box', box);
    const path = c.req.path;
    if (path.startsWith('/api/auth/') || path === '/api/health') return next();
    if (!box.auth.valid(getCookie(c, SESSION_COOKIE))) return c.json({ error: 'Not signed in' }, 401);
    return next();
  });

  app.onError((err, c) => {
    box.log(`api ${c.req.method} ${c.req.path}: ${err.stack ?? err.message}`);
    return c.json({ ok: false, message: err.message }, 500);
  });

  // Auth
  app.post('/api/auth/login', async (c) => {
    const ip = clientIp(c);
    const wait = box.auth.blockedFor(ip);
    if (wait) return c.json({ ok: false, message: `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.` }, 429);
    const b = await body<{ password?: string }>(c);
    const token = box.auth.login(String(b?.password ?? ''), ip);
    if (!token) return c.json({ ok: false, message: 'Wrong password' }, 401);
    setCookie(c, SESSION_COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 30 * 24 * 3600 });
    return c.json({ ok: true });
  });
  app.post('/api/auth/logout', (c) => {
    box.auth.logout(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });
  app.get('/api/auth/me', (c) => c.json({ authed: box.auth.valid(getCookie(c, SESSION_COOKIE)) }));
  app.get('/api/health', (c) => c.json({ ok: true, version: VERSION }));

  // Overview and apps
  app.get('/api/overview', (c) => {
    const s = box.monitor.snapshot;
    return c.json({
      apps: s.apps.map((a) => withUrl(c, a)),
      disk: s.disk,
      vpn: s.vpn,
      setup: box.wiring.summary(),
      events: box.events.list(10),
      rules: { diskPercent: box.state.data.notifications.rules.diskPercent },
    });
  });
  app.get('/api/apps', (c) => c.json(box.monitor.snapshot.apps.map((a) => withUrl(c, a))));
  app.post('/api/apps/:id/:action', async (c) => {
    const { id, action } = c.req.param();
    if (!['start', 'stop', 'restart', 'update'].includes(action)) return c.json({ ok: false, message: 'Unknown action' }, 400);
    const r = await box.appAction(id, action);
    return c.json(r, r.ok ? 200 : 400);
  });
  app.get('/api/apps/:id/logs', async (c) => {
    const id = c.req.param('id');
    const lines = Math.min(2000, Math.max(1, Number(c.req.query('lines')) || 200));
    const ct = (await box.docker.containers()).get(id);
    if (!ct) return c.json({ lines: [] as string[] });
    return c.json({ lines: await box.docker.logs(ct.Id, lines) });
  });
  app.get('/api/catalog', (c) => {
    const config = box.config();
    return c.json({
      apps: APPS.map((a) => ({
        id: a.id,
        name: a.name,
        category: a.category,
        description: a.description,
        homepage: a.homepage,
        port: a.port,
        default: Boolean(a.default),
        vpnCapable: Boolean(a.vpnCapable),
        ...(a.requires?.length ? { requires: a.requires } : {}),
        ...(a.exclusiveGroup ? { exclusiveGroup: a.exclusiveGroup } : {}),
        ...(a.manualSteps ? { manualSteps: a.manualSteps } : {}),
      })),
      installed: config.apps,
    });
  });
  app.put('/api/apps', async (c) => {
    const b = await body<{ apps?: unknown }>(c);
    if (!Array.isArray(b?.apps) || !b.apps.every((x) => typeof x === 'string')) return c.json({ ok: false, message: 'apps must be a list of app ids' }, 400);
    const known = new Set(APPS.map((a) => a.id));
    const unknown = b.apps.filter((id) => !known.has(id));
    if (unknown.length) return c.json({ ok: false, message: `Unknown app: ${unknown.join(', ')}`, added: [], removed: [] }, 400);
    const r = await box.setApps(b.apps as string[]);
    return c.json(r, r.errors ? 400 : 200);
  });

  // Disk and VPN
  app.get('/api/disk', async (c) => c.json(box.monitor.snapshot.disk.length ? box.monitor.snapshot.disk : await box.monitor.disks()));
  app.get('/api/vpn', (c) => {
    const config = box.config();
    return c.json({
      config: vpnConfigView(config, readEnvFile(box.paths.vpnEnv)),
      status: box.monitor.snapshot.vpn,
      providers: VPN_PROVIDERS,
    });
  });
  app.put('/api/vpn', async (c) => {
    const b = await body<{ provider?: string; type?: 'wireguard' | 'openvpn'; countries?: string; values?: Record<string, string> }>(c);
    if (!b?.provider || (b.type !== 'wireguard' && b.type !== 'openvpn')) return c.json({ ok: false, message: 'provider and type are required' }, 400);
    const values: Record<string, string> = {};
    for (const [k, v] of Object.entries(b.values ?? {})) if (typeof v === 'string') values[k] = v;
    const r = await box.setVpn({ provider: b.provider, type: b.type, countries: String(b.countries ?? ''), values });
    return c.json(r, r.errors ? 400 : r.ok ? 200 : 500);
  });
  app.post('/api/vpn/test', async (c) => {
    const config = box.config();
    const status = await gluetunStatus(config, readEnvFile(box.paths.env).get('GLUETUN_API_KEY') || undefined);
    if (config.vpn.enabled) box.monitor.snapshot.vpn = status;
    return c.json(status);
  });

  // Setup
  app.get('/api/setup', (c) => c.json({ steps: box.wiring.list() }));
  app.post('/api/setup/:stepId/retry', (c) => {
    const ok = box.wiring.retry(c.req.param('stepId'));
    return ok ? c.json({ ok }) : c.json({ ok, message: 'No such setup step' }, 404);
  });

  // Notifications and events
  app.get('/api/notifications', (c) => {
    const n = box.state.data.notifications;
    return c.json({ channels: n.channels.map(publicChannel), rules: n.rules });
  });
  app.put('/api/notifications', async (c) => {
    const b = await body<Partial<NotificationSettings>>(c);
    if (!b) return c.json({ ok: false, message: 'Bad JSON' }, 400);
    const merged = mergeNotifications(box.state.data.notifications, b);
    if (typeof merged === 'string') return c.json({ ok: false, message: merged }, 400);
    box.state.data.notifications = merged;
    box.state.save();
    return c.json({ channels: merged.channels.map(publicChannel), rules: merged.rules });
  });
  app.post('/api/notifications/test', async (c) => {
    const b = await body<{ channelId?: string }>(c);
    const ch = box.state.data.notifications.channels.find((x) => x.id === b?.channelId);
    if (!ch) return c.json({ ok: false, message: 'No such channel (save it first)' }, 404);
    try {
      await sendToChannel(ch, { severity: 'info', title: 'Test message', detail: 'Notifications from your boxset dashboard work.' });
      return c.json({ ok: true, message: 'Sent' });
    } catch (err) {
      return c.json({ ok: false, message: err instanceof Error ? err.message : String(err) }, 502);
    }
  });
  app.get('/api/events', (c) => {
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit')) || 50));
    const before = Number(c.req.query('before')) || undefined;
    return c.json(box.events.list(limit, before));
  });

  app.get('/api/credentials', (c) => {
    const config = box.config();
    const secrets = readSecrets(box.paths.secrets);
    const host = browserHost(c);
    return c.json(
      config.apps
        .filter((id) => secrets.apps[id])
        .map((id) => ({ app: id, url: `http://${host}:${getApp(id).port}`, username: secrets.apps[id].username, password: secrets.apps[id].password })),
    );
  });

  app.all('/api/*', (c) => c.json({ error: 'Not found' }, 404));

  app.get('*', (c) => serveUi(c, box.paths.uiDir));
  return app;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json',
};

/** The built UI with SPA fallback: unknown paths get index.html. */
function serveUi(c: Context, root: string): Response {
  const index = join(root, 'index.html');
  if (!existsSync(index)) return c.text('boxset dashboard: the UI is not built (npm run build in apps/dashboard/ui).', 200);
  const rel = normalize(decodeURIComponent(c.req.path)).replace(/^(\.\.[/\\])+/, '');
  const file = resolve(root, '.' + rel);
  const inside = file.startsWith(resolve(root) + '/');
  const target = inside && existsSync(file) && statSync(file).isFile() ? file : index;
  const type = TYPES[extname(target)] ?? 'application/octet-stream';
  const cache = target === index ? 'no-cache' : target.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600';
  return new Response(readFileSync(target), { headers: { 'content-type': type, 'cache-control': cache } });
}

