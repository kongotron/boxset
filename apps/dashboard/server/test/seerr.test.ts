import { describe, expect, it } from 'vitest';
import { wireSeerr } from '../src/wiring/seerr.ts';
import { fakeFetch } from './helpers.ts';

describe('Seerr', () => {
  function seerr(opts: { taken?: boolean } = {}) {
    const st = { plex: null as any, enabled: '', sync: false, sonarr: [] as any[], radarr: [] as any[], initialized: false, cookies: [] as string[] };
    const profiles = [{ id: 1, name: 'HD-1080p' }, { id: 7, name: 'Prefer - 1080' }, { id: 9, name: 'Prefer - 1080 - Anime' }];
    const inner = fakeFetch({
      'POST /api/v1/auth/plex': ({ body }) =>
        opts.taken ? new Response('{}', { status: 403 }) : new Response(JSON.stringify({ id: 1, plexToken: body.authToken }), { headers: { 'set-cookie': 'connect.sid=s%3Aabc; Path=/; HttpOnly' } }),
      'POST /api/v1/settings/plex': ({ body }) => (st.plex = body),
      'POST /api/v1/settings/plex/library/sync': () => [
        { id: '1', name: 'Movies', type: 'movie', enabled: false },
        { id: '2', name: 'TV Shows', type: 'show', enabled: false },
        { id: '3', name: 'Music', type: 'artist', enabled: false },
      ],
      'PUT /api/v1/settings/plex/library/:id': ({ path, body }) => {
        if (body.enabled) st.enabled = [st.enabled, path.split('/').pop()].filter(Boolean).join(',');
        return body;
      },
      'POST /api/v1/settings/plex/sync': () => (st.sync = true),
      'POST /api/v1/settings/sonarr/test': () => ({ profiles }),
      'POST /api/v1/settings/radarr/test': () => ({ profiles: [{ id: 3, name: 'HD-1080p' }] }),
      'GET /api/v1/settings/sonarr': () => st.sonarr,
      'GET /api/v1/settings/radarr': () => st.radarr,
      'POST /api/v1/settings/sonarr': ({ body }) => (st.sonarr.push({ ...body, id: 0 }), body),
      'POST /api/v1/settings/radarr': ({ body }) => (st.radarr.push({ ...body, id: 0 }), body),
      'POST /api/v1/settings/initialize': () => (st.initialized = true),
    });
    const fetch = ((input: any, init?: RequestInit) => {
      const c = new Headers(init?.headers).get('cookie');
      if (c) st.cookies.push(c);
      return inner(input, init);
    }) as typeof globalThis.fetch;
    return { st, fetch };
  }
  const opts = {
    plexToken: 'tok',
    plex: { hostname: 'host.docker.internal', port: 32400, machineId: 'm1', name: 'box' },
    sonarr: { hostname: '10.73.0.11', port: 8989, apiKey: 'sk', profiles: ['Prefer - 1080', 'HD-1080p'], animeProfiles: ['Prefer - 1080 - Anime'], rootFolder: '/data/media/tv' },
    radarr: { hostname: '10.73.0.12', port: 7878, apiKey: 'rk', profiles: ['Movies - 1080', 'HD-1080p'], rootFolder: '/data/media/movies' },
  };

  it('signs in with Plex, connects Plex, its film and TV libraries, Sonarr and Radarr, then finishes setup', async () => {
    const { st, fetch } = seerr();
    const out = await wireSeerr('http://seerr:5055', opts, fetch);
    expect(out).toBe('admin is your Plex account; Plex libraries Movies, TV Shows; Sonarr (Prefer - 1080), Radarr (HD-1080p)');
    expect(st.plex).toEqual({ ip: 'host.docker.internal', port: 32400, useSsl: false });
    expect(st.enabled).toBe('1,2');
    expect(st.sync).toBe(true);
    expect(st.sonarr[0]).toMatchObject({ activeProfileId: 7, activeAnimeProfileId: 9, activeDirectory: '/data/media/tv', isDefault: true, enableSeasonFolders: true });
    expect(st.radarr[0]).toMatchObject({ activeProfileId: 3, minimumAvailability: 'released', activeDirectory: '/data/media/movies' });
    expect(st.initialized).toBe(true);
    expect(new Set(st.cookies)).toEqual(new Set(['connect.sid=s%3Aabc']));
  });

  it('explains when Seerr already belongs to another Plex account', async () => {
    await expect(wireSeerr('http://seerr:5055', opts, seerr({ taken: true }).fetch)).rejects.toThrow(/another Plex account/);
  });
});
