import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  APPS,
  dataFolders,
  decodeConfig,
  defaultConfig,
  encodeConfig,
  generateCompose,
  internalUrl,
  resolveConfig,
  validateConfig,
  type BoxConfig,
} from '../src/index.ts';

const everything = (): BoxConfig =>
  resolveConfig({ ...defaultConfig(), apps: APPS.filter((a) => a.id !== 'jellyfin').map((a) => a.id) });

describe('catalog', () => {
  it('has unique ids, ips and host ports', () => {
    const uniq = (xs: unknown[]) => new Set(xs).size === xs.length;
    expect(uniq(APPS.map((a) => a.id))).toBe(true);
    expect(uniq(APPS.map((a) => a.ip))).toBe(true);
    expect(uniq(APPS.map((a) => a.port))).toBe(true);
  });

  it('only depends on apps that exist', () => {
    const ids = new Set(APPS.map((a) => a.id));
    for (const a of APPS) for (const d of a.requires ?? []) expect(ids.has(d), `${a.id} -> ${d}`).toBe(true);
  });
});

describe('resolveConfig', () => {
  it('pulls in dependencies and keeps catalog order', () => {
    const c = resolveConfig({ ...defaultConfig(), apps: ['seerr'] });
    expect(c.apps).toEqual(['sonarr', 'radarr', 'prowlarr', 'qbittorrent', 'seerr']);
  });

  it('drops VPN routing for unselected or VPN-incapable apps', () => {
    const c = resolveConfig({ ...defaultConfig(), apps: ['sonarr'], vpn: { ...defaultConfig().vpn, routedApps: ['flaresolverr', 'qbittorrent', 'sonarr'] } });
    expect(c.vpn.routedApps).toEqual(['qbittorrent']);
  });
});

describe('validateConfig', () => {
  it('accepts the defaults', () => {
    expect(validateConfig(resolveConfig(defaultConfig()))).toEqual([]);
  });

  it('rejects two media servers, nested folders and bad paths', () => {
    const errs = validateConfig({ ...defaultConfig(), apps: ['plex', 'jellyfin'], installDir: '/srv/media/boxset', dataDir: '/srv/media' });
    expect(errs.join('\n')).toMatch(/Plex or Jellyfin/);
    expect(errs.join('\n')).toMatch(/inside each other/);
    expect(validateConfig({ ...defaultConfig(), dataDir: 'my media' }).join()).toMatch(/absolute path/);
  });

  it('explains a media server pulled back in by a dependency', () => {
    const c = resolveConfig({ ...defaultConfig(), apps: ['jellyfin', 'tautulli'] });
    expect(validateConfig(c).join()).toMatch(/Tautulli needs/);
  });

  it('rejects a VPN with nothing behind it', () => {
    const c = resolveConfig({ ...defaultConfig(), vpn: { ...defaultConfig().vpn, routedApps: [] } });
    expect(validateConfig(c).join()).toMatch(/no app goes through it/);
  });

  it('rejects a dashboard port another app uses', () => {
    expect(validateConfig({ ...defaultConfig(), dashboardPort: 8080 }).join()).toMatch(/8080/);
  });
});

describe('generateCompose', () => {
  const c = everything();
  const doc = parse(generateCompose(c));

  it('routes VPN apps through gluetun and publishes their ports there', () => {
    expect(doc.services.qbittorrent.network_mode).toBe('service:gluetun');
    expect(doc.services.qbittorrent.ports).toBeUndefined();
    expect(doc.services.gluetun.ports).toEqual(expect.arrayContaining(['8080:8080', '9696:9696', '8191:8191']));
    expect(doc.services.gluetun.ports).not.toContain('6881:6881');
  });

  it('gives every bridged app a fixed address and one /data mount', () => {
    expect(doc.services.sonarr.networks.boxset.ipv4_address).toBe('10.73.0.11');
    expect(doc.services.sonarr.volumes).toEqual(['/opt/boxset/config/sonarr:/config', '/srv/media:/data']);
    expect(doc.services.plex.network_mode).toBe('host');
  });

  it('mounts the install dir at the same path in the dashboard', () => {
    expect(doc.services.dashboard.volumes).toContain('/opt/boxset:/opt/boxset');
  });

  it('publishes the torrent port only without a VPN', () => {
    const noVpn = parse(generateCompose(resolveConfig({ ...c, vpn: { ...c.vpn, enabled: false } })));
    expect(noVpn.services.gluetun).toBeUndefined();
    expect(noVpn.services.qbittorrent.ports).toContain('6881:6881/udp');
  });

  it('adds /dev/dri only when asked', () => {
    expect(doc.services.plex.devices).toBeUndefined();
    const hw = parse(generateCompose({ ...c, hardwareTranscoding: true }));
    expect(hw.services.plex.devices).toEqual(['/dev/dri:/dev/dri']);
  });

  it('resolves internal urls', () => {
    expect(internalUrl(c, 'qbittorrent')).toBe('http://10.73.0.2:8080');
    expect(internalUrl(c, 'sonarr')).toBe('http://10.73.0.11:8989');
    expect(internalUrl(c, 'plex')).toBe('http://host.docker.internal:32400');
  });
});

describe('dataFolders', () => {
  it('creates media and download folders for chosen apps only', () => {
    const f = dataFolders(resolveConfig({ ...defaultConfig(), apps: ['sonarr'] }));
    expect(f).toContain('media/tv');
    expect(f).toContain('torrents/tv');
    expect(f).not.toContain('media/movies');
  });
});

describe('encodeConfig', () => {
  it('round trips', () => {
    const c = everything();
    expect(decodeConfig(encodeConfig(c))).toEqual(c);
  });
});
