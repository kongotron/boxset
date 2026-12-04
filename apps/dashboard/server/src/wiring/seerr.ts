// Seerr (the "request a film or show" site), with the owner's Plex token: the first Plex
// sign-in becomes Seerr's admin, then Plex, its libraries, Sonarr and Radarr are connected
// and the setup wizard is marked done. Same API as Overseerr.
import { client, type Client } from '../http.ts';

type Obj = Record<string, any>;

export interface ArrTarget {
  hostname: string;
  port: number;
  apiKey: string;
  /** Preferred quality profile names, first match wins (falls back to the first profile). */
  profiles: string[];
  animeProfiles?: string[];
  rootFolder: string;
}

export interface SeerrOptions {
  plexToken: string;
  plex: { hostname: string; port: number; machineId: string; name: string };
  sonarr?: ArrTarget;
  radarr?: ArrTarget;
}

/** POST /auth/plex and keep the session cookie (the first Plex user becomes the admin). */
export async function seerrSession(base: string, plexToken: string, doFetch: typeof fetch = fetch): Promise<Client> {
  const res = await doFetch(`${base}/api/v1/auth/plex`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ authToken: plexToken }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(res.status === 403 ? 'Seerr already has an admin from another Plex account; set it up in Seerr yourself.' : `Seerr sign-in failed (${res.status}): ${text.slice(0, 200)}`);
  }
  const cookie = (res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''])
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
  return client(`${base}/api/v1`, { headers: cookie ? { cookie } : {} }, doFetch);
}

const pick = (profiles: Obj[], names: string[] = []): Obj | undefined =>
  names.map((n) => profiles.find((p) => p.name?.toLowerCase() === n.toLowerCase())).find(Boolean) ?? profiles[0];

export async function service(c: Client, kind: 'sonarr' | 'radarr', t: ArrTarget & { minimumAvailability?: string }): Promise<string> {
  const conn = { hostname: t.hostname, port: t.port, apiKey: t.apiKey, useSsl: false, baseUrl: '' };
  const test = await c.post<Obj>(`/settings/${kind}/test`, conn);
  const profile = pick(test.profiles ?? [], t.profiles);
  if (!profile) throw new Error(`${kind} has no quality profiles yet`);
  const name = kind === 'sonarr' ? 'Sonarr' : 'Radarr';
  const body: Obj = {
    ...conn,
    name,
    activeProfileId: profile.id,
    activeProfileName: profile.name,
    activeDirectory: t.rootFolder,
    is4k: false,
    isDefault: true,
    syncEnabled: true,
    preventSearch: false,
    externalUrl: '',
    tags: [],
  };
  if (kind === 'sonarr') {
    const anime = pick(test.profiles ?? [], t.animeProfiles ?? t.profiles)!;
    Object.assign(body, { enableSeasonFolders: true, activeAnimeProfileId: anime.id, activeAnimeProfileName: anime.name, activeAnimeDirectory: t.rootFolder, animeTags: [] });
  } else {
    body.minimumAvailability = t.minimumAvailability ?? 'released';
  }
  const existing = await c.get<Obj[]>(`/settings/${kind}`);
  const same = existing.find((s) => s.hostname === t.hostname && Number(s.port) === t.port);
  if (same) {
    const { id: _id, ...rest } = same; // id is read-only
    await c.put(`/settings/${kind}/${same.id}`, { ...rest, ...body });
  }
  else await c.post(`/settings/${kind}`, body);
  return `${name} (${profile.name})`;
}

export async function wireSeerr(base: string, opts: SeerrOptions, doFetch: typeof fetch = fetch): Promise<string> {
  const c = await seerrSession(base, opts.plexToken, doFetch);
  const notes: string[] = ['admin is your Plex account'];

  // name and machineId are read-only: Seerr reads them from the server at this address.
  await c.post('/settings/plex', { ip: opts.plex.hostname, port: opts.plex.port, useSsl: false });
  // Seerr (unlike Overseerr) validates query strings: refresh the list from Plex, then switch
  // each library on with its own PUT.
  const libs = (await c.post<Obj[]>('/settings/plex/library/sync')) ?? [];
  // Films and TV only (music cannot be requested); if a version leaves out the type, take them all.
  const typed = libs.some((l) => l.type);
  const wanted = typed ? libs.filter((l) => l.type === 'movie' || l.type === 'show') : libs;
  if (wanted.length) {
    for (const l of wanted) if (!l.enabled) await c.put(`/settings/plex/library/${l.id}`, { enabled: true });
    await c.post('/settings/plex/sync', { start: true });
  }
  notes.push(`Plex libraries ${wanted.map((l) => l.name).join(', ') || 'none yet'}`);

  const services: string[] = [];
  if (opts.sonarr) services.push(await service(c, 'sonarr', opts.sonarr));
  if (opts.radarr) services.push(await service(c, 'radarr', opts.radarr));
  if (services.length) notes.push(services.join(', '));

  await c.post('/settings/initialize');
  return notes.join('; ');
}
