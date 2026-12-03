import { describe, expect, it } from 'vitest';
import { createApi, mergeNotifications, publicChannel } from '../src/api.ts';
import { Auth } from '../src/auth.ts';
import { Box } from '../src/box.ts';
import { verifyPassword } from '../src/crypto.ts';
import { prepare } from '../src/prepare.ts';
import { DEFAULT_NOTIFICATIONS } from '../src/state.ts';
import { tempInstall } from './helpers.ts';

function app() {
  const { paths } = tempInstall();
  prepare(paths, { password: 'letmein' });
  const box = new Box(paths, { log: () => {} });
  return { api: createApi(box), box };
}

async function login(api: ReturnType<typeof createApi>, password: string) {
  const res = await api.request('/api/auth/login', { method: 'POST', body: JSON.stringify({ password }), headers: { 'content-type': 'application/json' } });
  return { res, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

describe('auth', () => {
  it('hashes with scrypt and rate limits failures per address', () => {
    const { paths } = tempInstall();
    prepare(paths, { password: 'pw' });
    let now = 1_000_000;
    const auth = new Auth(paths.auth, () => now);
    for (let i = 0; i < 5; i++) expect(auth.login('wrong', '1.2.3.4')).toBeNull();
    expect(auth.blockedFor('1.2.3.4')).toBeGreaterThan(0);
    expect(auth.blockedFor('5.6.7.8')).toBeNull();
    now += 16 * 60_000;
    expect(auth.blockedFor('1.2.3.4')).toBeNull();
    const token = auth.login('pw', '1.2.3.4')!;
    expect(auth.valid(token)).toBe(true);
    auth.logout(token);
    expect(auth.valid(token)).toBe(false);
    expect(verifyPassword('pw', 'garbage')).toBe(false);
  });

  it('guards the API with the session cookie', async () => {
    const { api } = app();
    expect((await api.request('/api/health')).status).toBe(200);
    expect(await (await api.request('/api/health')).json()).toMatchObject({ ok: true });
    expect(await (await api.request('/api/auth/me')).json()).toEqual({ authed: false });
    expect((await api.request('/api/overview')).status).toBe(401);
    expect((await api.request('/api/setup')).status).toBe(401);

    expect((await login(api, 'nope')).res.status).toBe(401);
    const { res, cookie } = await login(api, 'letmein');
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/boxset_session=.+HttpOnly.*SameSite=Lax/i);

    const headers = { cookie };
    expect(await (await api.request('/api/auth/me', { headers })).json()).toEqual({ authed: true });
    const overview = await (await api.request('/api/overview', { headers })).json();
    expect(overview).toMatchObject({ apps: [], disk: [], vpn: null, events: [] });
    expect(overview.setup.total).toBeGreaterThan(5);

    const setup = await (await api.request('/api/setup', { headers })).json();
    expect(setup.steps.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining(['sonarr-auth', 'prowlarr-app-sonarr', 'qbittorrent-setup', 'bazarr-setup']));
    expect(setup.steps[0]).toMatchObject({ status: 'pending' });

    const creds = await (await api.request('/api/credentials', { headers: { ...headers, host: 'box.lan:8484' } })).json();
    expect(creds.find((c: { app: string }) => c.app === 'sonarr')).toMatchObject({ url: 'http://box.lan:8989', username: 'admin' });

    const catalog = await (await api.request('/api/catalog', { headers })).json();
    expect(catalog.installed).toContain('sonarr');
    expect(catalog.apps.length).toBeGreaterThan(10);

    const vpn = await (await api.request('/api/vpn', { headers })).json();
    expect(vpn.config).toMatchObject({ provider: 'mullvad', type: 'wireguard', fields: { WIREGUARD_PRIVATE_KEY: { set: false } } });
    expect(vpn.providers.length).toBeGreaterThan(3);

    expect((await api.request('/api/apps/sonarr/explode', { method: 'POST', headers })).status).toBe(400);
    expect((await api.request('/api/nope', { headers })).status).toBe(404);

    await api.request('/api/auth/logout', { method: 'POST', headers });
    expect((await api.request('/api/overview', { headers })).status).toBe(401);
  });

  it('keeps notification secrets when saved blank and never returns them', async () => {
    const { api } = app();
    const { cookie } = await login(api, 'letmein');
    const headers = { cookie, 'content-type': 'application/json' };
    const put = (b: unknown) => api.request('/api/notifications', { method: 'PUT', headers, body: JSON.stringify(b) });

    const first = await (await put({ channels: [{ type: 'telegram', name: 'TG', enabled: true, minSeverity: 'warning', settings: { botToken: 'SECRET', chatId: '1' } }], rules: { diskPercent: 85, cooldownHours: 6 } })).json();
    const ch = first.channels[0];
    expect(ch).toMatchObject({ secretSet: true, settings: { botToken: '', chatId: '1' } });

    await put({ channels: [{ ...ch, settings: { botToken: '', chatId: '2' } }], rules: first.rules });
    const merged = mergeNotifications(DEFAULT_NOTIFICATIONS, { channels: [] });
    expect(merged).toEqual({ channels: [], rules: DEFAULT_NOTIFICATIONS.rules });

    const got = await (await api.request('/api/notifications', { headers })).json();
    expect(got.channels[0]).toMatchObject({ id: ch.id, secretSet: true, settings: { botToken: '', chatId: '2' } });
    expect(JSON.stringify(got)).not.toContain('SECRET');
    expect((await put({ channels: [], rules: { diskPercent: 10, cooldownHours: 6 } })).status).toBe(400);
  });

  it('publicChannel blanks every secret key', () => {
    const c = publicChannel({ id: 'x', type: 'ntfy', enabled: true, name: 'n', minSeverity: 'info', settings: { topic: 't' } });
    expect(c).toMatchObject({ secretSet: false, settings: { topic: 't', token: '' } });
  });
});
