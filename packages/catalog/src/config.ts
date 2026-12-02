import { APPS, getApp } from './apps.ts';
import { VPN_PROVIDERS } from './vpn.ts';
import type { AppDef, BoxConfig } from './types.ts';

export const DEFAULT_RELEASE = '0.1.0';

export function defaultConfig(): BoxConfig {
  return {
    version: 1,
    apps: APPS.filter((a) => a.default).map((a) => a.id),
    timezone: 'Europe/London',
    puid: 1000,
    pgid: 1000,
    installDir: '/opt/boxset',
    dataDir: '/srv/media',
    dashboardPort: 8484,
    vpn: {
      enabled: true,
      provider: 'mullvad',
      type: 'wireguard',
      countries: '',
      routedApps: APPS.filter((a) => a.vpnDefault).map((a) => a.id),
    },
    hardwareTranscoding: false,
    presets: 'boxset-default',
    release: DEFAULT_RELEASE,
  };
}

/**
 * Adds what the chosen apps depend on, drops VPN routing for apps that are not selected,
 * and returns the apps in catalog order. Safe to call repeatedly.
 */
export function resolveConfig(config: BoxConfig): BoxConfig {
  const chosen = new Set(config.apps);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...chosen]) {
      for (const dep of getApp(id).requires ?? []) {
        if (!chosen.has(dep)) {
          chosen.add(dep);
          grew = true;
        }
      }
    }
  }
  const apps = APPS.filter((a) => chosen.has(a.id)).map((a) => a.id);
  const routedApps = config.vpn.enabled
    ? config.vpn.routedApps.filter((id) => chosen.has(id) && getApp(id).vpnCapable)
    : [];
  return { ...config, apps, vpn: { ...config.vpn, routedApps } };
}

/** Problems that stop the stack being generated. Empty means fine. */
export function validateConfig(config: BoxConfig): string[] {
  const errors: string[] = [];
  const known = new Set(APPS.map((a) => a.id));
  for (const id of config.apps) if (!known.has(id)) errors.push(`Unknown app "${id}".`);
  if (errors.length) return errors;

  const groups = new Map<string, AppDef[]>();
  for (const id of config.apps) {
    const app = getApp(id);
    if (app.exclusiveGroup) groups.set(app.exclusiveGroup, [...(groups.get(app.exclusiveGroup) ?? []), app]);
  }
  for (const [, apps] of groups) {
    if (apps.length > 1) {
      // Usually a dependency pulled the second one in (Tautulli brings Plex back next to Jellyfin).
      const pulledBy = config.apps
        .map(getApp)
        .filter((a) => a.requires?.some((d) => apps.some((g) => g.id === d)))
        .map((a) => a.name);
      const why = pulledBy.length ? ` (${pulledBy.join(', ')} needs ${apps.map((a) => a.name).join(' or ')})` : '';
      errors.push(`Pick one of ${apps.map((a) => a.name).join(' or ')}, not both${why}.`);
    }
  }

  for (const [label, path] of [['Install folder', config.installDir], ['Media folder', config.dataDir]] as const) {
    if (!/^\/[A-Za-z0-9._\/-]*$/.test(path)) errors.push(`${label} must be an absolute path without spaces.`);
    if (path === '/' || path.replace(/\/+$/, '') === '') errors.push(`${label} cannot be /.`);
  }
  const install = config.installDir.replace(/\/+$/, '');
  const data = config.dataDir.replace(/\/+$/, '');
  if (install === data || data.startsWith(install + '/') || install.startsWith(data + '/')) {
    errors.push('Install folder and media folder must not sit inside each other.');
  }
  if (!Number.isInteger(config.puid) || config.puid < 0) errors.push('PUID must be a whole number.');
  if (!Number.isInteger(config.pgid) || config.pgid < 0) errors.push('PGID must be a whole number.');
  if (!/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/.test(config.timezone)) errors.push('Timezone looks wrong (e.g. Europe/London).');
  if (!Number.isInteger(config.dashboardPort) || config.dashboardPort < 1024 || config.dashboardPort > 65535) {
    errors.push('Dashboard port must be between 1024 and 65535.');
  }
  const ports = usedHostPorts(config);
  if (ports.has(config.dashboardPort)) errors.push(`Dashboard port ${config.dashboardPort} is used by another app.`);

  if (config.vpn.enabled) {
    const provider = VPN_PROVIDERS.find((p) => p.id === config.vpn.provider);
    if (!provider) errors.push(`Unknown VPN provider "${config.vpn.provider}".`);
    else if (!provider.types.includes(config.vpn.type)) errors.push(`${provider.name} is not offered with ${config.vpn.type}.`);
    if (!config.vpn.routedApps.some((id) => config.apps.includes(id))) {
      errors.push('The VPN is on but no app goes through it. Route qBittorrent through it, or turn the VPN off.');
    }
    if (config.vpn.countries && !/^[A-Za-z ,]+$/.test(config.vpn.countries)) errors.push('VPN countries: letters and commas only.');
  }
  return errors;
}

function usedHostPorts(config: BoxConfig): Set<number> {
  const ports = new Set<number>();
  for (const id of config.apps) {
    const app = getApp(id);
    if (app.port) ports.add(app.port);
    for (const p of app.extraPorts ?? []) ports.add(Number(p.split(':')[0]));
  }
  return ports;
}

/** Folders under dataDir the install creates, relative to it. */
export function dataFolders(config: BoxConfig): string[] {
  const out = new Set<string>(['media', 'torrents', 'torrents/incomplete']);
  for (const id of config.apps) {
    for (const f of getApp(id).folders ?? []) {
      if (f.media) out.add(`media/${f.media}`);
      if (f.downloads) out.add(`torrents/${f.downloads}`);
    }
  }
  return [...out].sort();
}

/** Encoded for the one-line installer: curl ... | sudo bash -s -- <code>. */
export function encodeConfig(config: BoxConfig): string {
  const json = JSON.stringify(config);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeConfig(code: string): BoxConfig {
  const b64 = code.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as BoxConfig;
}
