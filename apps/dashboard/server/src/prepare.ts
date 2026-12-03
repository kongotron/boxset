import { chownSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NETWORK, dataFolders, generateCompose, getApp, internalUrl, resolveConfig, validateConfig, type BoxConfig } from '@boxset/catalog';
import { hashPassword, qbittorrentHash, randomSecret } from './crypto.ts';
import { writeFileAtomic, writeJson } from './fsx.ts';
import { appConfigDir, type Paths } from './paths.ts';
import { ensureSecrets, type Login } from './secrets.ts';

/** Apps whose API key the installer generates and writes before their first start. */
export const ARRS = ['sonarr', 'radarr', 'lidarr', 'prowlarr'] as const;

export interface PrepareOptions {
  puid?: number;
  pgid?: number;
  /** Admin password from the installer: the login for every app boxset manages. */
  password?: string;
  /** API keys the installer generated, by app id, written into each arr's config.xml. */
  apiKeys?: Record<string, string>;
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

  const result = prepareFolders(paths, config, opts);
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
export function prepareFolders(
  paths: Paths,
  config: BoxConfig,
  opts: Pick<PrepareOptions, 'password' | 'apiKeys'> = {},
): { created: string[]; seeded: string[] } {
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

  const { secrets, changed } = ensureSecrets(paths.secrets, config, opts.password);
  if (changed) seeded.push(paths.secrets);

  // App config that has to exist before the first start. Never overwritten.
  const seed = (id: string, rel: string, content: () => string, mode = 0o644) => {
    if (!config.apps.includes(id)) return;
    const file = join(appConfigDir(paths, id), rel);
    if (existsSync(file)) return;
    const text = content();
    if (!text) return;
    ensureDir(dirname(file));
    writeFileSync(file, text, { mode });
    own(file);
    seeded.push(file);
  };
  for (const id of ARRS) {
    const key = opts.apiKeys?.[id];
    if (key) seed(id, 'config.xml', () => arrConfigXml(getApp(id).port!, key), 0o600);
  }
  const keyOf = (id: string) => opts.apiKeys?.[id] ?? '';
  seed('recyclarr', 'recyclarr.yml', () => recyclarrYml(config, keyOf), 0o600);
  if (keyOf('lazylibrarian')) seed('lazylibrarian', 'config.ini', () => lazyLibrarianIni(config, keyOf('lazylibrarian')), 0o600);
  if (keyOf('mylar3')) seed('mylar3', 'mylar/config.ini', () => mylarIni(config, keyOf('mylar3')), 0o600);
  seed('qbit_manage', 'config.yml', () => qbitManageYml(config, secrets.apps.qbittorrent), 0o600);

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

/**
 * First-start config.xml for Sonarr/Radarr/Lidarr/Prowlarr: a known API key, so nothing has
 * to read it back, and no telemetry. The login itself is set by wiring (it lives in the
 * app's database, not here). The app fills in every other setting on first start.
 */
export function arrConfigXml(port: number, apiKey: string): string {
  return [
    '<Config>',
    `  <ApiKey>${apiKey}</ApiKey>`,
    `  <Port>${port}</Port>`,
    '  <BindAddress>*</BindAddress>',
    '  <UrlBase></UrlBase>',
    '  <AuthenticationMethod>Forms</AuthenticationMethod>',
    '  <AuthenticationRequired>Enabled</AuthenticationRequired>',
    '  <LaunchBrowser>False</LaunchBrowser>',
    '  <AnalyticsEnabled>False</AnalyticsEnabled>',
    '  <LogLevel>info</LogLevel>',
    '</Config>',
    '',
  ].join('\n');
}

/** Recyclarr pointed at the arrs. It syncs nothing until TRaSH templates are added. */
export function recyclarrYml(config: BoxConfig, keyOf: (id: string) => string): string {
  const lines = [
    '# Written by boxset. Add TRaSH guide templates to sync quality profiles and formats:',
    '#   https://recyclarr.dev/wiki/guide-configs/',
    '# Careful: they replace the quality profiles boxset (or you) set up.',
  ];
  for (const id of ['sonarr', 'radarr'] as const) {
    if (!config.apps.includes(id) || !keyOf(id)) continue;
    lines.push(`${id}:`, `  ${id}:`, `    base_url: ${internalUrl(config, id)}`, `    api_key: ${keyOf(id)}`);
  }
  return lines.length > 3 ? lines.join('\n') + '\n' : '';
}

/** qbit_manage with qBittorrent's login and the /data layout; tags and cleanup off. */
export function qbitManageYml(config: BoxConfig, login: Login | undefined): string {
  const host = internalUrl(config, 'qbittorrent').replace(/^http:\/\//, '');
  return [
    '# Written by boxset. Runs in dry-run mode (QBT_DRY_RUN in compose.yaml) until you turn it off.',
    '# Settings: https://github.com/StuffAnThings/qbit_manage/wiki/Config-Setup',
    'qbt:',
    `  host: "${host}"`,
    `  user: "${login?.username ?? 'admin'}"`,
    `  pass: "${(login?.password ?? '').replace(/["\\]/g, '\\$&')}"`,
    'settings:',
    '  force_auto_tmm: false',
    '  tracker_error_tag: issue',
    'directory:',
    '  root_dir: /data/torrents/',
    '  remote_dir: /data/torrents/',
    'cat:',
    ...['tv', 'movies', 'music', 'books', 'comics'].map((c) => `  ${c}: /data/torrents/${c}`),
    '',
  ].join('\n');
}

// LazyLibrarian and Mylar3 read config.ini on start and fill in everything not listed.
// Their API is off by default, which stops Prowlarr linking to them; qBittorrent lets the
// boxset network in without a login (AuthSubnetWhitelist), so no password is needed here.
function qbitHostPort(config: BoxConfig): { host: string; port: string } {
  const u = new URL(internalUrl(config, 'qbittorrent'));
  return { host: u.hostname, port: u.port };
}

export function lazyLibrarianIni(config: BoxConfig, apiKey: string): string {
  const lines = ['[GENERAL]', 'ebook_dir = /data/media/books', 'audio_dir = /data/media/audiobooks', 'download_dir = /data/torrents/books', '', '[API]', 'api_enabled = True', `api_key = ${apiKey}`, ''];
  if (config.apps.includes('qbittorrent')) {
    const q = qbitHostPort(config);
    lines.push('[TORRENT]', 'tor_downloader_qbittorrent = True', '', '[QBITTORRENT]', `qbittorrent_host = ${q.host}`, `qbittorrent_port = ${q.port}`, 'qbittorrent_noauth = True', 'qbittorrent_label = books', '');
  }
  return lines.join('\n');
}

export function mylarIni(config: BoxConfig, apiKey: string): string {
  const lines = ['[General]', 'destination_dir = /data/media/comics', '', '[API]', 'api_enabled = True', `api_key = ${apiKey}`, ''];
  if (config.apps.includes('qbittorrent')) {
    lines.push('[Client]', 'torrent_downloader = 5', '', '[Torrents]', 'enable_torrents = True', '', '[qBittorrent]', `qbittorrent_host = ${internalUrl(config, 'qbittorrent')}`, 'qbittorrent_label = comics', 'qbittorrent_loadaction = default', '');
  }
  return lines.join('\n');
}
