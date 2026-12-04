import { describe, expect, it } from 'vitest';
import { client } from '../src/http.ts';
import { ensureArrPlexConnection, PLEX_PREFS, wirePlex } from '../src/wiring/plex.ts';
import { fakeFetch } from './helpers.ts';

describe('Plex', () => {
  it('sets scanning prefs and adds missing libraries once, with the token', async () => {
    const dirs: any[] = [{ title: 'Films', Location: [{ path: '/data/media/movies/' }] }];
    const seen: { prefs?: URLSearchParams; tokens: string[] } = { tokens: [] };
    const f = fakeFetch({
      'PUT /:/prefs': ({ query }) => {
        seen.prefs = query;
      },
      'GET /library/sections': () => ({ MediaContainer: { Directory: dirs } }),
      'POST /library/sections': ({ query }) => {
        dirs.push({ title: query.get('name'), type: query.get('type'), lang: query.get('language'), Location: [{ path: query.get('location') }] });
      },
    });
    const tokenCheck: typeof fetch = (input, init) => {
      seen.tokens.push(new Headers(init?.headers).get('X-Plex-Token') ?? '');
      return f(input, init);
    };
    const out = await wirePlex('http://plex:32400', { token: 'tok', folders: ['movies', 'tv', 'music', 'books'], language: 'en-GB' }, tokenCheck);
    expect(out).toBe('scans on new files and every 12 h; libraries TV Shows, Music');
    expect(dirs.slice(1)).toEqual([
      { title: 'TV Shows', type: 'show', lang: 'en-GB', Location: [{ path: '/data/media/tv' }] },
      { title: 'Music', type: 'artist', lang: 'en-GB', Location: [{ path: '/data/media/music' }] },
    ]);
    expect(Object.fromEntries(seen.prefs!)).toEqual(PLEX_PREFS);
    expect(new Set(seen.tokens)).toEqual(new Set(['tok']));
    expect(await wirePlex('http://plex:32400', { token: 'tok', folders: ['movies', 'tv'], language: 'en-GB' }, f)).toMatch(/libraries already there/);
  });

  it('adds one Plex connection to Sonarr with every supported trigger, then updates it', async () => {
    const notifications: any[] = [];
    const schema = {
      implementation: 'PlexServer', name: '', onGrab: false, supportsOnGrab: false, onDownload: false, supportsOnDownload: true,
      onRename: false, supportsOnRename: true, onSeriesDelete: false, supportsOnSeriesDelete: true,
      fields: [{ name: 'host', value: '' }, { name: 'port', value: 32400 }, { name: 'authToken', value: '' }, { name: 'updateLibrary', value: false }, { name: 'useSsl', value: false }],
    };
    const f = fakeFetch({
      'GET /api/v3/notification': () => notifications,
      'GET /api/v3/notification/schema': () => [schema],
      'POST /api/v3/notification': ({ body }) => (notifications.push({ ...body, id: 1 }), body),
      'PUT /api/v3/notification/:id': ({ body }) => (notifications[0] = body),
    });
    const c = client('http://sonarr:8989/api/v3', {}, f);
    expect(await ensureArrPlexConnection(c, { host: 'host.docker.internal', port: 32400, token: 't' })).toBe('Plex connection added');
    const n = notifications[0];
    expect(n).toMatchObject({ name: 'Plex', enable: true, onDownload: true, onRename: true, onSeriesDelete: true });
    expect(n.onGrab).toBe(false);
    expect(Object.fromEntries(n.fields.map((x: any) => [x.name, x.value]))).toEqual({ host: 'host.docker.internal', port: 32400, authToken: 't', updateLibrary: true, useSsl: false });
    expect(await ensureArrPlexConnection(c, { host: 'host.docker.internal', port: 32400, token: 't2' })).toBe('Plex connection updated');
    expect(notifications).toHaveLength(1);
  });
});
