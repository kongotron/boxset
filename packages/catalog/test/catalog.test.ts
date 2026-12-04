import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
    expect(uniq(APPS.flatMap((a) => (a.port ? [a.port] : [])))).toBe(true);
  });

  it('only depends on apps that exist', () => {
    const ids = new Set(APPS.map((a) => a.id));
    for (const a of APPS) for (const d of a.requires ?? []) expect(ids.has(d), `${a.id} -> ${d}`).toBe(true);
  });
});

describe('resolveConfig', () => {
  it('pulls in dependencies and keeps catalog order', () => {
    const c = resolveConfig({ ...defaultConfig(), apps: ['seerr'] });
    // jovi and its Docker proxy come with every box.
    expect(c.apps).toEqual(['sonarr', 'radarr', 'prowlarr', 'qbittorrent', 'seerr', 'jovi', 'glances', 'docker-proxy']);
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

  it('has no dashboard service (jovi is the dashboard)', () => {
    expect(doc.services.dashboard).toBeUndefined();
  });

  it('gives Tdarr a CPU cap and the render group, and runs Audiobookshelf as the user', () => {
    const hw = parse(generateCompose(resolveConfig({ ...c, hardwareTranscoding: true, apps: [...c.apps, 'tdarr', 'audiobookshelf', 'qbit_manage'] })));
    expect(hw.services.tdarr.cpus).toBe(2);
    expect(hw.services.tdarr.group_add).toEqual(['${RENDER_GID:-video}']);
    expect(hw.services.plex.group_add).toBeUndefined();
    expect(hw.services.audiobookshelf.user).toBe(`${c.puid}:${c.pgid}`);
    expect(hw.services.qbit_manage.volumes).toContain(`${c.installDir}/config/qbittorrent/qBittorrent:/qbittorrent:ro`);
  });

  it('runs glances on every box with a view of the whole PC, read-only', () => {
    const doc = parse(generateCompose(resolveConfig({ ...c, apps: ['sonarr'] })));
    const g = doc.services.glances;
    expect(g.network_mode).toBe('host');
    expect(g.pid).toBe('host');
    expect(g.volumes).toEqual(expect.arrayContaining(['/var/run/docker.sock:/var/run/docker.sock:ro', `${c.dataDir}/:/data:ro`]));
    expect(g.environment.GLANCES_OPT).toBe('-w --disable-webui');
  });

  it('labels what Watchtower may update: not gluetun, not qBittorrent', () => {
    const all = parse(generateCompose(resolveConfig({ ...c, apps: [...c.apps, 'watchtower'] })));
    const label = (id: string) => all.services[id].labels['com.centurylinklabs.watchtower.enable'];
    expect(label('sonarr')).toBe('true');
    expect(label('watchtower')).toBe('true');
    expect(label('qbittorrent')).toBe('false');
    expect(label('gluetun')).toBe('false');
    expect(all.services.watchtower.volumes).toContain('/var/run/docker.sock:/var/run/docker.sock');
    expect(all.services.watchtower.environment.WATCHTOWER_LABEL_ENABLE).toBe('true');
    expect(APPS.find((x) => x.id === 'watchtower')?.default).toBe(true);
  });

  it('handles apps without a web port, different inside ports and user', () => {
    const all = parse(generateCompose(resolveConfig({ ...c, apps: [...c.apps, 'unpackerr', 'audiobookshelf', 'pinchflat', 'kometa'] })));
    expect(all.services.unpackerr.ports).toBeUndefined();
    expect(all.services.unpackerr.user).toBe(`${c.puid}:${c.pgid}`);
    expect(all.services.unpackerr.environment.UN_SONARR_0_API_KEY).toBe('${SONARR_API_KEY}');
    expect(all.services.unpackerr.environment.UN_SONARR_0_URL).toBe('http://10.73.0.11:8989');
    expect(all.services.audiobookshelf.ports).toEqual(['13378:80']);
    expect(all.services.pinchflat.volumes).toContain(`${c.dataDir}/media/youtube:/downloads`);
    expect(all.services.kometa.labels['boxset.start-after-setup']).toBe('true');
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

describe('presets', () => {
  // They are published (preferences zip, public repo): settings only, nothing that identifies
  // the reference stack or gets anyone into it.
  it('contain no addresses, keys, passwords or personal names', () => {
    const dir = fileURLToPath(new URL('../../../presets/boxset-default/', import.meta.url));
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      let text = readFileSync(join(dir, f), 'utf8');
      // TRaSH guide format ids are public 32-hex hashes, not keys: check everything else.
      if (f === 'recyclarr.json') {
        const r = JSON.parse(text);
        for (const id of [...(r.radarr ?? []), ...(r.sonarr ?? [])]) expect(id).toMatch(/^[0-9a-f]{32}$/);
        text = JSON.stringify({ ...r, radarr: [], sonarr: [] });
      }
      expect(text, f).not.toMatch(/\b(192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+/);
      expect(text, f).not.toMatch(/\b[0-9a-f]{32}\b/i);
      expect(text, f).not.toMatch(/"(api_?key|apikey|password|passkey|token|cookie)"\s*:\s*"[^"]+"/i);
      expect(text, f).not.toMatch(/howlin|damnserver|spud|micro1|kongotron/i);
    }
  });
});
