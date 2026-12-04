import { existsSync } from 'node:fs';
import type { BoxConfig } from '@boxset/catalog';
import { randomSecret } from './crypto.ts';
import { readJson, writeJson } from './fsx.ts';

/** Apps whose login boxset sets itself. The password lives in config/dashboard/secrets.json. */
export const MANAGED_LOGINS = ['sonarr', 'radarr', 'lidarr', 'prowlarr', 'bazarr', 'qbittorrent', 'jellyfin', 'tautulli', 'kavita', 'audiobookshelf'] as const;

export interface Login {
  username: string;
  password: string;
}

export interface Secrets {
  apps: Record<string, Login>;
}

export function readSecrets(file: string): Secrets {
  const s = readJson<Partial<Secrets>>(file, {});
  return { apps: s.apps ?? {} };
}

/**
 * Adds a login for every managed app in the config that does not have one, using the
 * admin password from the installer when given. Never changes existing ones.
 */
export function ensureSecrets(file: string, config: BoxConfig, password?: string): { secrets: Secrets; changed: boolean } {
  const secrets = readSecrets(file);
  let changed = !existsSync(file);
  for (const id of MANAGED_LOGINS) {
    if (config.apps.includes(id) && !secrets.apps[id]) {
      secrets.apps[id] = { username: 'admin', password: password || randomSecret(20) };
      changed = true;
    }
  }
  if (changed) writeJson(file, secrets, 0o600);
  return { secrets, changed };
}
