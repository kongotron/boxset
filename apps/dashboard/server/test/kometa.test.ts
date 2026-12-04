import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { client } from '../src/http.ts';
import { wireKometa } from '../src/wiring/kometa.ts';
import { fakeFetch } from './helpers.ts';

describe('Kometa', () => {
  const plex = client('http://plex:32400', {}, fakeFetch({
    'GET /library/sections': () => ({ MediaContainer: { Directory: [{ title: 'Movies', type: 'movie' }, { title: 'TV Shows', type: 'show' }, { title: 'Music', type: 'artist' }] } }),
  }));
  const opts = { plexUrl: 'http://host.docker.internal:32400', plexToken: 'tok', tmdbKey: 'abc123', language: 'en', region: 'GB' };

  it('writes a valid config for the film and TV libraries only', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'kometa-')), 'config.yml');
    const r = await wireKometa(plex, file, opts);
    expect(r.written).toBe(true);
    const y = parse(readFileSync(file, 'utf8'));
    expect(Object.keys(y.libraries)).toEqual(['Movies', 'TV Shows']);
    expect(y.libraries.Movies.collection_files).toEqual([{ default: 'basic' }, { default: 'imdb' }]);
    expect(y.libraries['TV Shows'].overlay_files).toEqual([{ default: 'resolution' }]);
    expect(y.plex).toMatchObject({ url: 'http://host.docker.internal:32400', token: 'tok', empty_trash: false });
    expect(y.tmdb).toEqual({ apikey: 'abc123', language: 'en', region: 'GB' });
  });

  it('leaves a config the owner has edited alone', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'kometa-')), 'config.yml');
    writeFileSync(file, 'libraries: {}\n');
    expect((await wireKometa(plex, file, opts)).written).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('libraries: {}\n');
  });
});
