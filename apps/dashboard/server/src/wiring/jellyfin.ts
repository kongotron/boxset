// Jellyfin 10.9+: first-run wizard (/Startup/*, allowed without auth until completed), then
// libraries via /Library/VirtualFolders as the admin user.
import { client, type Client } from '../http.ts';
import type { Login } from '../secrets.ts';

type Obj = Record<string, any>;
const CLIENT = 'MediaBrowser Client="boxset", Device="boxset", DeviceId="boxset-dashboard", Version="1"';

export const JELLYFIN_LIBRARIES: Record<string, { name: string; collectionType: string }> = {
  tv: { name: 'TV Shows', collectionType: 'tvshows' },
  movies: { name: 'Movies', collectionType: 'movies' },
  music: { name: 'Music', collectionType: 'music' },
  books: { name: 'Books', collectionType: 'books' },
  audiobooks: { name: 'Audiobooks', collectionType: 'books' },
  comics: { name: 'Comics', collectionType: 'books' },
  youtube: { name: 'YouTube', collectionType: 'homevideos' },
};

export function countryFor(timezone: string): string {
  if (timezone === 'Europe/London') return 'GB';
  if (timezone === 'Europe/Dublin') return 'IE';
  if (timezone.startsWith('America/')) return 'US';
  if (timezone.startsWith('Australia/')) return 'AU';
  return '';
}

export async function wireJellyfin(
  base: string,
  opts: { login: Login; mediaFolders: string[]; timezone: string },
  doFetch: typeof fetch = fetch,
): Promise<string> {
  const anon = client(base, { headers: { Authorization: CLIENT } }, doFetch);
  const info = await anon.get<Obj>('/System/Info/Public');
  const notes: string[] = [];
  if (!info.StartupWizardCompleted) {
    await anon.post('/Startup/Configuration', {
      UICulture: 'en-US',
      MetadataCountryCode: countryFor(opts.timezone) || 'US',
      PreferredMetadataLanguage: 'en',
    });
    await anon.get('/Startup/User');
    await anon.post('/Startup/User', { Name: opts.login.username, Password: opts.login.password });
    await anon.post('/Startup/RemoteAccess', { EnableRemoteAccess: true, EnableAutomaticPortMapping: false });
    await anon.post('/Startup/Complete');
    notes.push('first-run wizard done');
  }

  let auth: Obj;
  try {
    auth = await anon.post<Obj>('/Users/AuthenticateByName', { Username: opts.login.username, Pw: opts.login.password });
  } catch {
    throw new Error('Jellyfin was already set up with a different admin login; add libraries in Jellyfin yourself.');
  }
  const c: Client = client(base, { headers: { Authorization: `${CLIENT}, Token="${auth.AccessToken}"` } }, doFetch);
  const libs = await c.get<Obj[]>('/Library/VirtualFolders');
  const paths = new Set(libs.flatMap((l) => (l.Locations ?? []).map((p: string) => p.replace(/\/+$/, ''))));
  const added: string[] = [];
  for (const folder of opts.mediaFolders) {
    const lib = JELLYFIN_LIBRARIES[folder];
    const path = `/data/media/${folder}`;
    if (!lib || paths.has(path)) continue;
    await c.request('/Library/VirtualFolders', {
      method: 'POST',
      query: { name: lib.name, collectionType: lib.collectionType, paths: path, refreshLibrary: true },
      json: { LibraryOptions: { EnableRealtimeMonitor: true } },
    });
    added.push(lib.name);
  }
  notes.push(added.length ? `libraries added: ${added.join(', ')}` : 'libraries already there');
  return notes.join('; ');
}
