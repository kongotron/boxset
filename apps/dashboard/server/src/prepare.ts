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
    // Kavita refuses to scan a library whose folder is empty (it takes it for an unplugged
    // disk), so a new library would never show anything. A hidden file keeps each media folder non-empty.
    if (rel.startsWith('media/')) {
      const keep = join(paths.dataDir, rel, '.keep');
      if (!existsSync(keep)) {
        writeFileSync(keep, '');
        own(keep);
      }
    }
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
  seed('tautulli', 'config.ini', () => tautulliIni(secrets.apps.tautulli), 0o600);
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

export function chownIfRoot(path: string, uid: number, gid: number): void {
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
export interface RecyclarrFormats {
  score: number;
  /** TRaSH custom format ids per app, and the profiles that should score them. */
  radarr?: string[];
  sonarr?: string[];
  profiles: { radarr?: string[]; sonarr?: string[] };
}

export function recyclarrYml(config: BoxConfig, keyOf: (id: string) => string, formats?: RecyclarrFormats): string {
  const lines = formats
    ? [
        '# Written by boxset from our preferences. Deliberately narrow: keeps the TRaSH "unwanted"',
        '# formats (BR-DISK, low quality, extras, upscaled...) up to date and scored so they are never',
        '# grabbed. It does not touch which qualities a profile allows, or the size limits.',
      ]
    : [
        '# Written by boxset. Add TRaSH guide templates to sync quality profiles and formats:',
        '#   https://recyclarr.dev/wiki/guide-configs/',
        '# Careful: they replace the quality profiles boxset (or you) set up.',
      ];
  let servers = 0;
  for (const id of ['sonarr', 'radarr'] as const) {
    if (!config.apps.includes(id) || !keyOf(id)) continue;
    servers++;
    lines.push(`${id}:`, `  ${id}:`, `    base_url: ${internalUrl(config, id)}`, `    api_key: ${keyOf(id)}`);
    const ids = formats?.[id] ?? [];
    const profiles = formats?.profiles[id] ?? [];
    if (ids.length && profiles.length) {
      lines.push('    delete_old_custom_formats: false', '    custom_formats:', '      - trash_ids:');
      for (const t of ids) lines.push(`          - ${t}`);
      lines.push('        assign_scores_to:');
      for (const p of profiles) lines.push(`          - name: ${JSON.stringify(p)}`, `            score: ${formats!.score}`);
    }
  }
  return servers ? lines.join('\n') + '\n' : '';
}

/**
 * qbit_manage with qBittorrent's login and the /data layout, doing what the reference stack
 * does: tag by tracker, remove unregistered torrents, tag tracker errors, move orphaned files
 * aside. It starts in dry-run mode (the commands section overrides QBT_* env, so dry_run has
 * to live here) and deletes nothing for 7 days after moving it.
 */
export function qbitManageYml(config: BoxConfig, login: Login | undefined): string {
  const host = internalUrl(config, 'qbittorrent').replace(/^http:\/\//, '');
  const q = (v: string) => `"${v.replace(/["\\]/g, '\\$&')}"`;
  return [
    '# Written by boxset. dry_run: true means it only reports; set it to false once the log',
    '# looks right. Settings: https://github.com/StuffAnThings/qbit_manage/wiki/Config-Setup',
    'commands:',
    '  dry_run: true',
    '  tag_update: true',
    '  rem_unregistered: true',
    '  tag_tracker_error: true',
    '  rem_orphaned: true',
    '  cat_update: false',
    '  recheck: false',
    '  cross_seed: false',
    '  tag_nohardlinks: false',
    '  share_limits: false',
    '  skip_cleanup: false',
    '  # Both images follow :latest; do not stop working when qBittorrent is newer than it knows.',
    '  skip_qb_version_check: true',
    'qbt:',
    `  host: ${q(host)}`,
    `  user: ${q(login?.username ?? 'admin')}`,
    `  pass: ${q(login?.password ?? '')}`,
    'settings:',
    '  force_auto_tmm: false',
    '  tracker_error_tag: issue',
    'directory:',
    '  root_dir: /data/torrents/',
    '  remote_dir: /data/torrents/',
    '  torrents_dir: /qbittorrent/BT_backup',
    '  recycle_bin: /data/torrents/.RecycleBin',
    '  orphaned_dir: /data/torrents/orphaned_data',
    'cat:',
    ...['tv', 'movies', 'music', 'books', 'comics'].map((c) => `  ${c}: /data/torrents/${c}`),
    'tracker:',
    '  other:',
    '    tag: other',
    'recyclebin:',
    '  enabled: true',
    '  empty_after_x_days: 7',
    '  save_torrents: true',
    '  split_by_category: false',
    'orphaned:',
    '  empty_after_x_days: 7',
    '  # Only files untouched for a day count: never grab something still being written.',
    '  min_file_age_minutes: 1440',
    '  exclude_patterns:',
    ...['**/*.!qB', '**/*_unpackerred', '/data/torrents/incomplete/**', '/data/torrents/.RecycleBin/**', '/data/torrents/orphaned_data/**', '**/@eaDir', '**/Thumbs.db', '**/.DS_Store'].map((p) => `    - "${p}"`),
    '',
  ].join('\n');
}

/** Tautulli with the boxset login instead of the random one it makes up and only logs. */
export function tautulliIni(login: Login | undefined): string {
  if (!login) return '';
  // http_hashed_password = 0 marks the password as plain text: Tautulli's config upgrade
  // hashes it on first start (left out, it assumes a hash and the login never matches).
  return ['[General]', 'http_username = ' + login.username, 'http_password = ' + login.password, 'http_hashed_password = 0', 'first_run_complete = 0', ''].join('\n');
}

// LazyLibrarian and Mylar3 read config.ini on start and fill in everything not listed.
// Their API is off by default, which stops Prowlarr linking to them; qBittorrent lets the
// boxset network in without a login (AuthSubnetWhitelist), so no password is needed here.
function qbitHostPort(config: BoxConfig): { host: string; port: string } {
  const u = new URL(internalUrl(config, 'qbittorrent'));
  return { host: u.hostname, port: u.port };
}

export function lazyLibrarianIni(config: BoxConfig, apiKey: string): string {
  const lines = [
    '[GENERAL]',
    'ebook_dir = /data/media/books',
    'audio_dir = /data/media/audiobooks',
    'download_dir = /data/torrents/books',
    // Without these an audiobook search happily grabs an ebook pack with the same title.
    'reject_words = audiobook, mp3, m4b, m4a',
    'reject_audio = epub, mobi, azw3, pdf, cbz, cbr',
    '',
    '[Magazines]',
    'reject_minaudio = 50',
    '',
    '[API]',
    'api_enabled = True',
    `api_key = ${apiKey}`,
    '',
  ];
  if (config.apps.includes('qbittorrent')) {
    const q = qbitHostPort(config);
    lines.push('[TORRENT]', 'tor_downloader_qbittorrent = True', '', '[QBITTORRENT]', `qbittorrent_host = ${q.host}`, `qbittorrent_port = ${q.port}`, 'qbittorrent_noauth = True', 'qbittorrent_label = books', '');
  }
  return lines.join('\n');
}

export function mylarIni(config: BoxConfig, apiKey: string): string {
  const lines = [
    '[General]',
    'destination_dir = /data/media/comics',
    // From our own Mylar: skip junk and cover-only releases, want new issues as they come out.
    'ignore_search_words = [".exe", ".iso", "pdf-xpost", "pdf", "ebook"]',
    'ignore_covers = True',
    'autowant_upcoming = True',
    '',
    '[API]',
    'api_enabled = True',
    `api_key = ${apiKey}`,
    '',
  ];
  if (config.apps.includes('qbittorrent')) {
    // Without enable_torrent_search / enable_torznab it ignores the indexers Prowlarr sends.
    // Mylar cannot ask qBittorrent what finished: it imports from a watched folder (the
    // comics category), hard-linking so the torrent can keep seeding.
    lines.push('[PostProcess]', 'post_processing = True', 'file_opts = hardlink', 'enable_check_folder = True', 'check_folder = /data/torrents/comics', '');
    lines.push('[Client]', 'torrent_downloader = 5', '', '[Torrents]', 'enable_torrents = True', 'enable_torrent_search = True', '', '[Torznab]', 'enable_torznab = True', '', '[qBittorrent]', `qbittorrent_host = ${internalUrl(config, 'qbittorrent')}`, 'qbittorrent_label = comics', 'qbittorrent_loadaction = default', '');
  }
  return lines.join('\n');
}
