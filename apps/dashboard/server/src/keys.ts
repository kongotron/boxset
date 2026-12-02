import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { getApp } from '@boxset/catalog';
import { appConfigDir, type Paths } from './paths.ts';

// Where each app keeps the file the catalog's api.keyFrom refers to, relative to config/<id>.
// The catalog says which format and key path; it does not say the file name.
const KEY_FILES: Record<string, string[]> = {
  bazarr: ['config/config.yaml', 'config.yaml'],
  tautulli: ['config.ini'],
  lazylibrarian: ['config.ini', 'lazylibrarian.ini'],
  mylar3: ['mylar/config.ini', 'config.ini'],
  seerr: ['settings.json'],
};

/** The app's API key from its own config on disk, or null if it has not written one yet. */
export function readApiKey(paths: Paths, id: string): string | null {
  const api = getApp(id).api;
  const dir = appConfigDir(paths, id);
  if (api.kind === 'arr') {
    const file = join(dir, 'config.xml');
    if (!existsSync(file)) return null;
    return readFileSync(file, 'utf8').match(/<ApiKey>([^<]+)<\/ApiKey>/)?.[1]?.trim() || null;
  }
  if (api.kind !== 'query-apikey' && api.kind !== 'header-apikey') return null;
  const file = (KEY_FILES[id] ?? []).map((f) => join(dir, f)).find((f) => existsSync(f));
  if (!file) return null;
  const text = readFileSync(file, 'utf8');
  let value: unknown;
  if (api.keyFrom === 'ini') value = iniValue(text, api.keyPath);
  else if (api.keyFrom === 'yaml') value = dig(parseYaml(text), api.keyPath);
  else value = dig(JSON.parse(text), api.keyPath);
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function dig(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

/** "Section.key" from an ini file (case-insensitive section and key). */
export function iniValue(text: string, path: string): string | null {
  const [section, key] = path.split('.');
  let current = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) {
      current = sec[1].trim();
      continue;
    }
    if (current.toLowerCase() !== section.toLowerCase()) continue;
    const m = line.match(/^([^=]+?)\s*=\s*(.*)$/);
    if (m && m[1].toLowerCase() === key.toLowerCase()) return m[2].replace(/^"(.*)"$/, '$1');
  }
  return null;
}
