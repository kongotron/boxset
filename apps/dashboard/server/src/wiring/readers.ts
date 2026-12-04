// Kavita and Audiobookshelf: both let the first visitor create the admin account, so
// boxset does that with the boxset login (before anyone else can), then adds a library
// for each of their media folders. Safe to run again: existing libraries are kept.
import { client } from '../http.ts';
import type { Login } from '../secrets.ts';

type Obj = Record<string, any>;

// Kavita 0.9: LibraryType Comic=1, Book=2; FileTypeGroup Archive=1, Epub=2, Pdf=3, Images=4;
// MetadataProvider is required and has no "none" (the UI sends one per library type).
export const KAVITA_LIBRARIES: Record<string, { name: string; type: number; fileGroupTypes: number[]; metadataProvider: number }> = {
  comics: { name: 'Comics', type: 1, fileGroupTypes: [1, 3, 4], metadataProvider: 4 },
  books: { name: 'Books', type: 2, fileGroupTypes: [2, 3], metadataProvider: 2 },
};

export async function wireKavita(base: string, opts: { login: Login; folders: string[] }, doFetch: typeof fetch = fetch): Promise<string> {
  const anon = client(`${base}/api`, {}, doFetch);
  const creds = { username: opts.login.username, password: opts.login.password };
  const notes: string[] = [];
  let user: Obj;
  try {
    user = await anon.post<Obj>('/account/login', creds);
  } catch {
    // No account with this login: register it, which Kavita only allows while it has no users.
    try {
      user = await anon.post<Obj>('/account/register', { ...creds, email: '' });
      notes.push('admin account made');
    } catch {
      throw new Error('Kavita already has an admin with a different login; add its libraries in Kavita yourself.');
    }
  }
  const c = client(`${base}/api`, { headers: { Authorization: `Bearer ${user.token}` } }, doFetch);
  // A library's own "folder watching" does nothing until it is switched on server-wide (off by
  // default): without it new comics and books only show up after the nightly scan.
  const settings = await c.get<Obj>('/settings');
  if (!settings.enableFolderWatching) {
    await c.post('/settings', { ...settings, enableFolderWatching: true });
    notes.push('folder watching on');
  }
  const libs = await c.get<Obj[]>('/library/libraries');
  const have = new Set(libs.flatMap((l) => (l.folders ?? []).map((p: string) => p.replace(/\/+$/, ''))));
  const added: string[] = [];
  for (const folder of opts.folders) {
    const lib = KAVITA_LIBRARIES[folder];
    const path = `/data/media/${folder}`;
    if (!lib || have.has(path)) continue;
    await c.post('/library/create', {
      name: lib.name,
      type: lib.type,
      folders: [path],
      folderWatching: true,
      includeInDashboard: true,
      includeInSearch: true,
      manageCollections: true,
      manageReadingLists: true,
      allowScrobbling: false,
      enableMetadata: true,
      fileGroupTypes: lib.fileGroupTypes,
      excludePatterns: [],
      metadataProvider: lib.metadataProvider,
    });
    added.push(lib.name);
  }
  notes.push(added.length ? `libraries ${added.join(', ')}` : 'libraries already there');
  return notes.join('; ');
}

export const ABS_LIBRARIES: Record<string, { name: string; mediaType: 'book' | 'podcast'; provider: string }> = {
  audiobooks: { name: 'Audiobooks', mediaType: 'book', provider: 'audible' },
  podcasts: { name: 'Podcasts', mediaType: 'podcast', provider: 'itunes' },
};

export async function wireAudiobookshelf(base: string, opts: { login: Login; folders: string[] }, doFetch: typeof fetch = fetch): Promise<string> {
  const anon = client(base, {}, doFetch);
  const notes: string[] = [];
  const status = await anon.get<Obj>('/status');
  if (!status.isInit) {
    await anon.post('/init', { newRoot: { username: opts.login.username, password: opts.login.password } });
    notes.push('admin account made');
  }
  let auth: Obj;
  try {
    auth = await anon.post<Obj>('/login', { username: opts.login.username, password: opts.login.password });
  } catch {
    throw new Error('Audiobookshelf already has an admin with a different login; add its libraries yourself.');
  }
  const token = auth.user?.accessToken ?? auth.user?.token;
  const c = client(base, { headers: { Authorization: `Bearer ${token}` } }, doFetch);
  const { libraries = [] } = await c.get<Obj>('/api/libraries');
  const have = new Set((libraries as Obj[]).flatMap((l) => (l.folders ?? []).map((f: Obj) => String(f.fullPath).replace(/\/+$/, ''))));
  const added: string[] = [];
  for (const folder of opts.folders) {
    const lib = ABS_LIBRARIES[folder];
    const path = `/data/media/${folder}`;
    if (!lib || have.has(path)) continue;
    await c.post('/api/libraries', { name: lib.name, mediaType: lib.mediaType, provider: lib.provider, folders: [{ fullPath: path }] });
    added.push(lib.name);
  }
  notes.push(added.length ? `libraries ${added.join(', ')}` : 'libraries already there');
  return notes.join('; ');
}
