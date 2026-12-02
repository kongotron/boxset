import { chownSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NETWORK, dataFolders, generateCompose, getApp, resolveConfig, validateConfig, type BoxConfig } from '@boxset/catalog';
import { hashPassword, qbittorrentHash, randomSecret } from './crypto.ts';
import { writeFileAtomic, writeJson } from './fsx.ts';
import { appConfigDir, type Paths } from './paths.ts';
import { ensureSecrets } from './secrets.ts';

export interface PrepareOptions {
  puid?: number;
  pgid?: number;
  /** Dashboard password from the installer. Empty = keep the existing hash. */
  password?: string;
  log?: (msg: string) => void;
}

export interface PrepareResult {
  config: BoxConfig;
  created: string[];
  seeded: string[];
}

export function readConfig(paths: Paths): BoxConfig {
  if (!existsSync(paths.boxsetJson)) throw new Error(`${paths.boxsetJson} not found`);
  return JSON.parse(readFileSync(paths.boxsetJson, 'utf8')) as BoxConfig;
}

export function saveConfig(paths: Paths, config: BoxConfig): void {
  writeJson(paths.boxsetJson, config);
}

/**
 * `boxset prepare`: everything that has to exist before the first `docker compose up`.
 * Safe to run any number of times; app config that already exists is never touched.
 */
export function prepare(paths: Paths, opts: PrepareOptions = {}): PrepareResult {
  const log = opts.log ?? (() => {});
  let config = resolveConfig(readConfig(paths));
  if (opts.puid !== undefined && Number.isInteger(opts.puid)) config.puid = opts.puid;
  if (opts.pgid !== undefined && Number.isInteger(opts.pgid)) config.pgid = opts.pgid;
  const errors = validateConfig(config);
  if (errors.length) throw new Error(`boxset.json has problems:\n  ${errors.join('\n  ')}`);

  saveConfig(paths, config);
  writeFileAtomic(paths.compose, generateCompose(config));
  log(`wrote ${paths.compose}`);

  const result = prepareFolders(paths, config);
  for (const c of result.created) log(`created ${c}`);
  for (const s of result.seeded) log(`seeded ${s}`);

  if (opts.password) {
    writeJson(paths.auth, { hash: hashPassword(opts.password) }, 0o600);
    log('dashboard password set');
  } else if (!existsSync(paths.auth)) {
    // No password given and none stored: make one up and show it once.
    const generated = randomSecret(16);
    writeJson(paths.auth, { hash: hashPassword(generated) }, 0o600);
    log(`dashboard password: ${generated}  (write it down, it is not shown again)`);
  }
  return { config, ...result };
}

/** Folders, secrets and pre-seeded app config. Also used when apps are added from the dashboard. */
export function prepareFolders(paths: Paths, config: BoxConfig): { created: string[]; seeded: string[] } {
  const created: string[] = [];
  const seeded: string[] = [];
  const own = (p: string) => chownIfRoot(p, config.puid, config.pgid);
  const ensureDir = (p: string) => {
    if (!existsSync(p)) {
      mkdirSync(p, { recursive: true });
      created.push(p);
    }
    own(p);
  };

  for (const rel of dataFolders(config)) {
    // Parents first so each level gets the right owner.
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i++) ensureDir(join(paths.dataDir, ...parts.slice(0, i)));
  }

  ensureDir(join(paths.installDir, 'config'));
  for (const id of config.apps) {
    const app = getApp(id);
    if (!app.configPath && !app.stateDirs) continue;
    const dir = appConfigDir(paths, id);
    ensureDir(dir);
    for (const [sub] of app.stateDirs ?? []) ensureDir(join(dir, sub));
  }
  ensureDir(paths.dashboardDir);

  const { secrets, changed } = ensureSecrets(paths.secrets, config);
  if (changed) seeded.push(paths.secrets);

  if (config.apps.includes('qbittorrent')) {
    const dir = join(appConfigDir(paths, 'qbittorrent'), 'qBittorrent');
    const file = join(dir, 'qBittorrent.conf');
    if (!existsSync(file)) {
      ensureDir(dir);
      writeFileSync(file, qbittorrentConf(secrets.apps.qbittorrent.username, secrets.apps.qbittorrent.password));
      own(file);
      seeded.push(file);
    }
  }
  return { created, seeded };
}

/**
 * First-start qBittorrent.conf: known WebUI login, no login needed from the boxset network
 * (Sonarr, Radarr, the dashboard), paths for the one-mount /data layout.
 */
export function qbittorrentConf(username: string, password: string): string {
  return [
    '[BitTorrent]',
    'Session\\DefaultSavePath=/data/torrents',
    'Session\\TempPath=/data/torrents/incomplete',
    'Session\\TempPathEnabled=true',
    'Session\\Port=6881',
    '',
    '[LegalNotice]',
    'Accepted=true',
    '',
    '[Preferences]',
    'Connection\\PortRangeMin=6881',
    'Downloads\\SavePath=/data/torrents',
    'Downloads\\TempPath=/data/torrents/incomplete',
    'Downloads\\TempPathEnabled=true',
    'WebUI\\Address=*',
    'WebUI\\Port=8080',
    `WebUI\\Username=${username}`,
    `WebUI\\Password_PBKDF2="@ByteArray(${qbittorrentHash(password)})"`,
    `WebUI\\AuthSubnetWhitelist=${NETWORK.subnet}`,
    'WebUI\\AuthSubnetWhitelistEnabled=true',
    'WebUI\\LocalHostAuth=false',
    'WebUI\\HostHeaderValidation=false',
    'WebUI\\CSRFProtection=true',
    'WebUI\\ServerDomains=*',
    '',
  ].join('\n');
}

function chownIfRoot(path: string, uid: number, gid: number): void {
  if (process.getuid?.() !== 0) return;
  chownSync(path, uid, gid);
}
