import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APPS, getApp, internalUrl, type BoxConfig } from '@boxset/catalog';
import { readApiKey } from './keys.ts';
import type { Paths } from './paths.ts';
import type { Secrets } from './secrets.ts';

export interface JoviOptions {
  lanIp?: string;
  plexToken?: string;
  tdarrKey?: string;
}

/** boxset app ids whose jovi settings key differs. */
const JOVI_KEY: Record<string, string> = { mylar3: 'mylar' };
/** Part of the box but not something jovi connects to. */
const SKIP = new Set(['jovi', 'docker-proxy', 'watchtower', 'recyclarr', 'kometa', 'plex-auto-languages']);

/**
 * jovi's settings for this box, as config key => value (jovi's `settings:import --file`).
 * url is how jovi reaches the app inside the box network; web_url is what the Open buttons
 * use in the browser (the box's LAN address). Keys are read from each app's own config, so
 * call this after the apps have started and been wired.
 */
export function joviSettings(paths: Paths, config: BoxConfig, secrets: Secrets, opts: JoviOptions = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of config.apps) {
    const app = getApp(id);
    if (SKIP.has(id) || !app.port) continue;
    const key = JOVI_KEY[id] ?? id;
    out[`services.${key}.url`] = internalUrl(config, id);
    if (opts.lanIp) out[`services.${key}.web_url`] = `http://${opts.lanIp}:${app.port}${id === 'plex' ? '/web' : ''}`;
    const apiKey = readApiKey(paths, id);
    if (apiKey) out[`services.${key}.api_key`] = apiKey;
  }
  if (config.apps.includes('qbittorrent') && secrets.apps.qbittorrent) {
    out['services.qbittorrent.username'] = secrets.apps.qbittorrent.username;
    out['services.qbittorrent.password'] = secrets.apps.qbittorrent.password;
  }
  if (config.apps.includes('plex') && opts.plexToken) out['services.plex.token'] = opts.plexToken;
  if (config.apps.includes('tdarr') && opts.tdarrKey) out['services.tdarr.api_key'] = opts.tdarrKey;
  return out;
}

/** Writes <installDir>/jovi-settings.json (root only) when jovi is part of the box. */
export function writeJoviSettings(paths: Paths, config: BoxConfig, secrets: Secrets, opts: JoviOptions = {}): string | null {
  if (!config.apps.includes('jovi') || !APPS.some((a) => a.id === 'jovi')) return null;
  const file = join(paths.installDir, 'jovi-settings.json');
  writeFileSync(file, JSON.stringify(joviSettings(paths, config, secrets, opts), null, 2) + '\n', { mode: 0o600 });
  chmodSync(file, 0o600);
  return file;
}
