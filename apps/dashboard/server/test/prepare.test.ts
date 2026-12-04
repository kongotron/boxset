import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { verifyPassword, verifyQbittorrentHash } from '../src/crypto.ts';
import { prepare } from '../src/prepare.ts';
import { readSecrets } from '../src/secrets.ts';
import { tempInstall } from './helpers.ts';

const qbitConf = (dir: string) => join(dir, 'config/qbittorrent/qBittorrent/qBittorrent.conf');

describe('prepare', () => {
  it('writes compose, folders, secrets and a qBittorrent login', () => {
    const { paths } = tempInstall();
    const r = prepare(paths, { puid: 1234, pgid: 4321, password: 'correct horse' });

    const compose = parse(readFileSync(paths.compose, 'utf8'));
    expect(Object.keys(compose.services)).toEqual(expect.arrayContaining(['gluetun', 'sonarr', 'radarr', 'prowlarr', 'qbittorrent']));
    expect(compose.services.dashboard).toBeUndefined();
    expect(compose.services.sonarr.environment.PUID).toBe('1234');
    expect(JSON.parse(readFileSync(paths.boxsetJson, 'utf8')).puid).toBe(1234);
    expect(r.config.apps).toContain('qbittorrent');

    for (const f of ['media/tv', 'media/movies', 'torrents/tv', 'torrents/movies', 'torrents/incomplete']) {
      expect(statSync(join(paths.dataDir, f)).isDirectory()).toBe(true);
    }
    // Kavita will not scan an empty library folder: media folders get a hidden placeholder.
    expect(existsSync(join(paths.dataDir, 'media/tv/.keep'))).toBe(true);
    expect(existsSync(join(paths.dataDir, 'torrents/tv/.keep'))).toBe(false);
    for (const app of ['sonarr', 'radarr', 'prowlarr', 'bazarr', 'qbittorrent', 'dashboard']) {
      expect(existsSync(join(paths.installDir, 'config', app))).toBe(true);
    }

    const secrets = readSecrets(paths.secrets);
    expect(secrets.apps.sonarr.username).toBe('admin');
    expect(secrets.apps.sonarr.password).toBe('correct horse');
    expect(statSync(paths.secrets).mode & 0o777).toBe(0o600);

    const conf = readFileSync(qbitConf(paths.installDir), 'utf8');
    const m = conf.match(/^WebUI\\Password_PBKDF2="@ByteArray\(([A-Za-z0-9+/=]+):([A-Za-z0-9+/=]+)\)"$/m);
    expect(m).not.toBeNull();
    expect(Buffer.from(m![1], 'base64')).toHaveLength(16);
    expect(Buffer.from(m![2], 'base64')).toHaveLength(64);
    expect(verifyQbittorrentHash(secrets.apps.qbittorrent.password, `${m![1]}:${m![2]}`)).toBe(true);
    expect(conf).toContain('WebUI\\Username=admin');
    expect(conf).toContain('WebUI\\AuthSubnetWhitelist=10.73.0.0/24');
    expect(conf).toContain('WebUI\\AuthSubnetWhitelistEnabled=true');
    expect(conf).toContain('WebUI\\HostHeaderValidation=false');
    expect(conf).toContain('WebUI\\CSRFProtection=true');
    expect(conf).toContain('Session\\DefaultSavePath=/data/torrents');
    expect(conf).toContain('Session\\TempPath=/data/torrents/incomplete');
    expect(conf.indexOf('[Preferences]')).toBeLessThan(conf.indexOf('WebUI\\Username'));

    const auth = JSON.parse(readFileSync(paths.auth, 'utf8'));
    expect(verifyPassword('correct horse', auth.hash)).toBe(true);
  });

  it('writes the generated API key into each arr before its first start', () => {
    const { paths } = tempInstall();
    const key = 'a'.repeat(32);
    prepare(paths, { password: 'pw', apiKeys: { sonarr: key } });
    const xml = readFileSync(join(paths.installDir, 'config/sonarr/config.xml'), 'utf8');
    expect(xml).toContain(`<ApiKey>${key}</ApiKey>`);
    expect(xml).toContain('<Port>8989</Port>');
    expect(xml).toContain('<AnalyticsEnabled>False</AnalyticsEnabled>');
    expect(statSync(join(paths.installDir, 'config/sonarr/config.xml')).mode & 0o777).toBe(0o600);
    // Radarr got no key: it makes its own on first start.
    expect(existsSync(join(paths.installDir, 'config/radarr/config.xml'))).toBe(false);
    // Never replaced once there.
    prepare(paths, { apiKeys: { sonarr: 'b'.repeat(32) } });
    expect(readFileSync(join(paths.installDir, 'config/sonarr/config.xml'), 'utf8')).toBe(xml);
  });

  it('writes Recyclarr and qbit_manage config that point at the right apps', () => {
    const { paths, config } = tempInstall();
    writeFileSync(paths.boxsetJson, JSON.stringify({ ...config, apps: [...config.apps, 'recyclarr', 'qbit_manage'] }));
    prepare(paths, { password: 'p"w', apiKeys: { sonarr: 's'.repeat(32), radarr: 'r'.repeat(32) } });
    const rec = parse(readFileSync(join(paths.installDir, 'config/recyclarr/recyclarr.yml'), 'utf8'));
    expect(rec.sonarr.sonarr).toEqual({ base_url: 'http://10.73.0.11:8989', api_key: 's'.repeat(32) });
    expect(rec.radarr.radarr.api_key).toBe('r'.repeat(32));
    const qbm = parse(readFileSync(join(paths.installDir, 'config/qbit_manage/config.yml'), 'utf8'));
    // qBittorrent goes through the VPN in the test config, so it is reached on gluetun's IP.
    expect(qbm.qbt).toEqual({ host: '10.73.0.2:8080', user: 'admin', pass: 'p"w' });
    expect(qbm.directory.root_dir).toBe('/data/torrents/');
    // Real work, but only reported until the owner turns dry_run off; nothing young is touched.
    expect(qbm.commands).toMatchObject({ dry_run: true, tag_update: true, rem_orphaned: true, skip_qb_version_check: true });
    expect(qbm.orphaned.min_file_age_minutes).toBe(1440);
    expect(qbm.orphaned.exclude_patterns).toEqual(expect.arrayContaining(['**/*.!qB', '/data/torrents/incomplete/**']));
    expect(qbm.directory.torrents_dir).toBe('/qbittorrent/BT_backup');
  });

  it('seeds Mylar3 to search torrents and Tautulli with the boxset login', () => {
    const { paths, config } = tempInstall();
    writeFileSync(paths.boxsetJson, JSON.stringify({ ...config, apps: [...config.apps, 'mylar3', 'tautulli'] }));
    prepare(paths, { password: 'pw1', apiKeys: { mylar3: 'm'.repeat(32) } });
    const mylar = readFileSync(join(paths.installDir, 'config/mylar3/mylar/config.ini'), 'utf8');
    expect(mylar).toMatch(/^enable_torrent_search = True$/m);
    expect(mylar).toMatch(/\[Torznab\]\nenable_torznab = True/);
    const t = readFileSync(join(paths.installDir, 'config/tautulli/config.ini'), 'utf8');
    expect(t).toContain('http_username = admin');
    expect(t).toContain('http_password = pw1');
  });

  it('is idempotent and never overwrites existing config', () => {
    const { paths } = tempInstall();
    prepare(paths, { password: 'first' });
    const secretsBefore = readFileSync(paths.secrets, 'utf8');
    const authBefore = readFileSync(paths.auth, 'utf8');
    writeFileSync(qbitConf(paths.installDir), '[Preferences]\nWebUI\\Username=mine\n');
    const composeBefore = readFileSync(paths.compose, 'utf8');

    const again = prepare(paths, {});
    expect(again.created).toEqual([]);
    expect(again.seeded).toEqual([]);
    expect(readFileSync(paths.secrets, 'utf8')).toBe(secretsBefore);
    expect(readFileSync(paths.auth, 'utf8')).toBe(authBefore);
    expect(readFileSync(qbitConf(paths.installDir), 'utf8')).toBe('[Preferences]\nWebUI\\Username=mine\n');
    expect(readFileSync(paths.compose, 'utf8')).toBe(composeBefore);

    // A new password from a re-run of the installer replaces the old hash.
    prepare(paths, { password: 'second' });
    expect(verifyPassword('second', JSON.parse(readFileSync(paths.auth, 'utf8')).hash)).toBe(true);
  });

  it('adds logins for apps added later without touching existing ones', () => {
    const { paths, config } = tempInstall();
    prepare(paths, { password: 'x' });
    const before = readSecrets(paths.secrets);
    writeFileSync(paths.boxsetJson, JSON.stringify({ ...config, apps: [...config.apps, 'lidarr'] }));
    prepare(paths, {});
    const after = readSecrets(paths.secrets);
    expect(after.apps.sonarr).toEqual(before.apps.sonarr);
    expect(after.apps.lidarr.password).toBeTruthy();
    expect(existsSync(join(paths.dataDir, 'media/music'))).toBe(true);
  });

  it('makes up a dashboard password when none is given the first time', () => {
    const { paths } = tempInstall();
    const logs: string[] = [];
    prepare(paths, { log: (m) => logs.push(m) });
    const line = logs.find((l) => l.startsWith('dashboard password: '))!;
    const pw = line.split(' ')[2];
    expect(verifyPassword(pw, JSON.parse(readFileSync(paths.auth, 'utf8')).hash)).toBe(true);
  });

  it('refuses a broken boxset.json', () => {
    const { paths, config } = tempInstall();
    writeFileSync(paths.boxsetJson, JSON.stringify({ ...config, apps: ['plex', 'jellyfin'] }));
    expect(() => prepare(paths, {})).toThrow(/Pick one of Plex or Jellyfin/);
  });
});
