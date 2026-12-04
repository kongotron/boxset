// Kometa (Plex collections and poster overlays), once Plex is signed in and there is a TMDb
// key: a config.yml for each film and TV library in Plex. Deliberately modest defaults (the
// Kometa "basic" and "imdb" collections, a resolution badge on posters); the owner adds more.
// A config.yml boxset did not write is never touched.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Client } from '../http.ts';

type Obj = Record<string, any>;
export const KOMETA_MARKER = '# Written by boxset.';

export interface KometaOptions {
  plexUrl: string;
  plexToken: string;
  tmdbKey: string;
  /** e.g. 'en' and 'GB' */
  language: string;
  region: string;
}

export function kometaYml(libraries: { title: string; type: string }[], o: KometaOptions): string {
  const q = (v: string) => JSON.stringify(v);
  const lines = [
    `${KOMETA_MARKER} Edit freely: once you change this first line boxset leaves the file alone.`,
    '# Collections and overlays: https://kometa.wiki/en/latest/defaults/guide/',
    'libraries:',
  ];
  for (const l of libraries) {
    lines.push(`  ${q(l.title)}:`, '    collection_files:', '      - default: basic', '      - default: imdb', '    overlay_files:', '      - default: resolution');
  }
  lines.push(
    'settings:',
    '  cache: true',
    '  asset_directory: config/assets',
    '  run_order: [operations, metadata, collections, overlays]',
    'plex:',
    `  url: ${q(o.plexUrl)}`,
    `  token: ${q(o.plexToken)}`,
    '  timeout: 60',
    '  clean_bundles: false',
    '  empty_trash: false',
    '  optimize: false',
    'tmdb:',
    `  apikey: ${q(o.tmdbKey)}`,
    `  language: ${q(o.language)}`,
    `  region: ${q(o.region)}`,
    '',
  );
  return lines.join('\n');
}

/** Writes config.yml for Plex's film and TV libraries. Returns what it did. */
export async function wireKometa(plex: Client, file: string, o: KometaOptions): Promise<{ written: boolean; detail: string }> {
  if (existsSync(file) && !readFileSync(file, 'utf8').startsWith(KOMETA_MARKER)) {
    return { written: false, detail: 'config.yml was edited by hand; left as it is' };
  }
  const dirs: Obj[] = (await plex.get<Obj>('/library/sections')).MediaContainer?.Directory ?? [];
  const libraries = dirs.filter((d) => d.type === 'movie' || d.type === 'show').map((d) => ({ title: String(d.title), type: String(d.type) }));
  if (!libraries.length) return { written: false, detail: 'Plex has no film or TV library yet' };
  writeFileSync(file, kometaYml(libraries, o), { mode: 0o600 });
  return { written: true, detail: `collections and resolution badges for ${libraries.map((l) => l.title).join(', ')}; runs nightly` };
}
