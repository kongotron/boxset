import { describe, expect, it } from 'vitest';
import { wireAudiobookshelf, wireKavita } from '../src/wiring/readers.ts';
import { fakeFetch } from './helpers.ts';

const login = { username: 'admin', password: 'pw' };

describe('Kavita', () => {
  function kavita(users: string[]) {
    const libs: any[] = [];
    const server = { enableFolderWatching: false, taskScan: 'daily' };
    const routes = {
      'GET /api/settings': () => server,
      'POST /api/settings': ({ body }: any) => Object.assign(server, body),
      'POST /api/account/login': ({ body }: any) => (users.includes(body.username) ? { token: 't' } : new Response('no', { status: 401 })),
      'POST /api/account/register': ({ body }: any) => (users.length ? new Response('no', { status: 400 }) : (users.push(body.username), { token: 't' })),
      'GET /api/library/libraries': () => libs,
      'POST /api/library/create': ({ body }: any) => {
        libs.push(body);
        return libs.at(-1);
      },
    };
    return { libs, server, fetch: fakeFetch(routes) };
  }

  it('makes the admin, then Comics and Books libraries with a metadata provider, once', async () => {
    const k = kavita([]);
    expect(await wireKavita('http://k', { login, folders: ['comics', 'books'] }, k.fetch)).toBe('admin account made; folder watching on; libraries Comics, Books');
    expect(k.server).toEqual({ enableFolderWatching: true, taskScan: 'daily' });
    expect(k.libs.map((l) => [l.name, l.type, l.folders[0], l.metadataProvider])).toEqual([
      ['Comics', 1, '/data/media/comics', 4],
      ['Books', 2, '/data/media/books', 2],
    ]);
    expect(await wireKavita('http://k', { login, folders: ['comics', 'books'] }, k.fetch)).toBe('libraries already there');
    expect(k.libs).toHaveLength(2);
  });

  it('says so when someone else already made the admin', async () => {
    await expect(wireKavita('http://k', { login, folders: ['comics'] }, kavita(['bob']).fetch)).rejects.toThrow(/different login/);
  });
});

describe('Audiobookshelf', () => {
  it('makes the root user, then Audiobooks and Podcasts libraries, once', async () => {
    let init = false;
    const libraries: any[] = [];
    const calls: string[] = [];
    const f = fakeFetch(
      {
        'GET /status': () => ({ isInit: init }),
        'POST /init': ({ body }: any) => {
          init = true;
          expect(body.newRoot).toEqual(login);
          return new Response('OK');
        },
        'POST /login': () => ({ user: { accessToken: 'a' } }),
        'GET /api/libraries': () => ({ libraries }),
        'POST /api/libraries': ({ body }: any) => {
          libraries.push(body);
          return body;
        },
      },
      calls,
    );
    expect(await wireAudiobookshelf('http://a', { login, folders: ['audiobooks', 'podcasts'] }, f)).toBe('admin account made; libraries Audiobooks, Podcasts');
    expect(libraries.map((l) => [l.name, l.mediaType, l.folders[0].fullPath])).toEqual([
      ['Audiobooks', 'book', '/data/media/audiobooks'],
      ['Podcasts', 'podcast', '/data/media/podcasts'],
    ]);
    expect(await wireAudiobookshelf('http://a', { login, folders: ['audiobooks', 'podcasts'] }, f)).toBe('libraries already there');
    expect(calls.filter((c) => c === 'POST /init')).toHaveLength(1);
  });
});
