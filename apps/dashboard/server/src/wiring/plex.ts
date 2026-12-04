// Plex, once the owner has signed in by link (the installer holds the account token):
// libraries for the media folders, sensible server settings, and the "update Plex" connection
// in Sonarr/Radarr so new episodes and films show up without waiting for a scan.
import { client, type Client } from '../http.ts';

type Obj = Record<string, any>;

export const PLEX_LIBRARIES: Record<string, { name: string; type: string; agent: string; scanner: string }> = {
  movies: { name: 'Movies', type: 'movie', agent: 'tv.plex.agents.movie', scanner: 'Plex Movie' },
  tv: { name: 'TV Shows', type: 'show', agent: 'tv.plex.agents.series', scanner: 'Plex TV Series' },
  music: { name: 'Music', type: 'artist', agent: 'tv.plex.agents.music', scanner: 'Plex Music' },
};

/** Server settings every box gets: notice new files at once, rescan twice a day, scan quietly. */
export const PLEX_PREFS: Record<string, string> = {
  FSEventLibraryUpdatesEnabled: '1',
  FSEventLibraryPartialScanEnabled: '1',
  ScheduledLibraryUpdatesEnabled: '1',
  ScheduledLibraryUpdateInterval: '43200',
  ScannerLowPriority: '1',
};

export function plexClient(base: string, token: string, doFetch: typeof fetch = fetch): Client {
  return client(base, { headers: { 'X-Plex-Token': token, 'X-Plex-Product': 'boxset', 'X-Plex-Client-Identifier': 'boxset-setup' } }, doFetch);
}

export async function wirePlex(
  base: string,
  opts: { token: string; folders: string[]; language: string },
  doFetch: typeof fetch = fetch,
): Promise<string> {
  const c = plexClient(base, opts.token, doFetch);
  const notes: string[] = [];
  await c.request('/:/prefs', { method: 'PUT', query: PLEX_PREFS });
  notes.push('scans on new files and every 12 h');

  const sections = (await c.get<Obj>('/library/sections')).MediaContainer?.Directory ?? [];
  const have = new Set<string>((sections as Obj[]).flatMap((d) => (d.Location ?? []).map((l: Obj) => String(l.path).replace(/\/+$/, ''))));
  const added: string[] = [];
  for (const folder of opts.folders) {
    const lib = PLEX_LIBRARIES[folder];
    const path = `/data/media/${folder}`;
    if (!lib || have.has(path)) continue;
    await c.request('/library/sections', {
      method: 'POST',
      query: { name: lib.name, type: lib.type, agent: lib.agent, scanner: lib.scanner, language: opts.language, location: path },
    });
    added.push(lib.name);
  }
  notes.push(added.length ? `libraries ${added.join(', ')}` : 'libraries already there');
  return notes.join('; ');
}

/** Sonarr/Radarr: tell Plex to update the library whenever something is imported, renamed or deleted. */
export async function ensureArrPlexConnection(c: Client, opts: { host: string; port: number; token: string }): Promise<string> {
  const existing = await c.get<Obj[]>('/notification');
  const current = existing.find((n) => n.implementation === 'PlexServer');
  const schema = (await c.get<Obj[]>('/notification/schema')).find((s) => s.implementation === 'PlexServer');
  if (!schema) throw new Error('this version has no Plex connection');
  const base = current ?? { ...schema, name: 'Plex' };
  const set: Record<string, unknown> = { host: opts.host, port: opts.port, useSsl: false, authToken: opts.token, updateLibrary: true };
  const fields = (base.fields as Obj[]).map((f) => (f.name in set ? { ...f, value: set[f.name] } : f));
  // Every "on ..." trigger the app offers (they differ between Sonarr and Radarr).
  const triggers = Object.fromEntries(Object.keys(schema).filter((k) => /^on[A-Z]/.test(k) && schema[k.replace(/^on/, 'supportsOn')] !== false).map((k) => [k, true]));
  const body = { ...base, ...triggers, fields, enable: true };
  if (current) await c.put(`/notification/${current.id}`, body);
  else await c.post('/notification', body);
  return current ? 'Plex connection updated' : 'Plex connection added';
}
