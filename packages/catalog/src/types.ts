// The user's choices. The website produces this, the install script writes it to
// <installDir>/boxset.json, and the dashboard reads it back to regenerate compose.yaml
// when apps are added or removed later. Secrets never go in here: they live in .env
// and vpn.env (chmod 600) on the user's machine.
export interface BoxConfig {
  version: 1;
  apps: string[];
  timezone: string;
  puid: number;
  pgid: number;
  /** Host directory for compose.yaml, .env and every app's /config. */
  installDir: string;
  /** Host directory mounted as /data in every media container (one mount = hardlinks work). */
  dataDir: string;
  dashboardPort: number;
  vpn: VpnConfig;
  /** Pass /dev/dri to Plex/Jellyfin/Tdarr for Intel/AMD hardware transcoding. */
  hardwareTranscoding: boolean;
  /** Name of the preference bundle the dashboard imports on first run. */
  presets: string;
  /** Dashboard image tag, so one config always rebuilds the same stack. */
  release: string;
}

export interface VpnConfig {
  enabled: boolean;
  provider: string;
  type: 'wireguard' | 'openvpn';
  /** Comma separated, gluetun SERVER_COUNTRIES. */
  countries: string;
  /** App ids whose traffic goes through gluetun. */
  routedApps: string[];
}

export type Category = 'core' | 'download' | 'media-server' | 'requests' | 'extras';

/** What the dashboard needs to talk to an app's API. */
export type ApiKind =
  | { kind: 'arr'; version: 'v1' | 'v3'; keyFrom: 'config.xml' }
  | { kind: 'query-apikey'; keyFrom: 'ini' | 'yaml' | 'json'; keyPath: string }
  | { kind: 'header-apikey'; header: string; keyFrom: 'json' | 'yaml'; keyPath: string }
  | { kind: 'qbittorrent' }
  | { kind: 'none' };

export interface MediaFolder {
  /** Relative to /data/media */
  media?: string;
  /** Relative to /data/torrents, doubles as the qBittorrent category. */
  downloads?: string;
}

export interface AppDef {
  id: string;
  name: string;
  category: Category;
  description: string;
  image: string;
  /** Web UI port, published on the host. Omitted for apps with no web UI (they run in the background). */
  port?: number;
  /** Port inside the container when it differs from `port` (published as port:containerPort). */
  containerPort?: number;
  /** Run the container as PUID:PGID (images that take `user:` rather than PUID/PGID env). */
  runAsUser?: boolean;
  /**
   * Needs details that only exist after setup (a Plex token, a user's own API key). The
   * installer does not start it; wiring (or the user, via manualSteps) does once it is configured.
   */
  startAfterSetup?: boolean;
  /** Host paths to mount as-is, [host path, container path] (e.g. the Docker socket). */
  hostMounts?: Array<[string, string]>;
  /**
   * Watchtower updates every app nightly unless this is false. Set false (with the reason
   * next to it) where an unattended update can break something.
   */
  autoUpdate?: boolean;
  /** Mounts from the install dir, [path relative to installDir, container path] (e.g. another app's config). */
  installMounts?: Array<[string, string]>;
  /** CPU limit (compose `cpus`), for apps that would otherwise take the whole machine. */
  cpus?: number;
  /** Extra mounts, [host path relative to dataDir, container path]. */
  dataMounts?: Array<[string, string]>;
  /** Last octet on the boxset network. Fixed so VPN-routed apps can reach others by IP. */
  ip: number;
  homepage: string;
  /** Selecting this app pulls these in. */
  requires?: string[];
  /** Ticked by default in the website. */
  default?: boolean;
  /**
   * How you sign in to its web page: 'admin' = the box's one admin login, 'account' = your
   * Plex or Jellyfin account, 'first-visit' = it asks you to create an account the first
   * time, 'none' = open on the home network. Omitted for apps without a web page.
   */
  login?: 'admin' | 'account' | 'first-visit' | 'none';
  /** Part of every box (jovi and its Docker proxy): never offered as a choice. */
  always?: boolean;
  /** At most one app from the same group (e.g. one media server). */
  exclusiveGroup?: string;
  /** Can sit behind gluetun. */
  vpnCapable?: boolean;
  /** Routed through gluetun unless the user says otherwise. */
  vpnDefault?: boolean;
  api: ApiKind;
  /** Path checked to decide the app is up; omitted = running is enough. */
  healthPath?: string;
  folders?: MediaFolder[];
  /** linuxserver images take PUID/PGID; others need different env or none. */
  userEnv?: 'linuxserver' | 'uid-gid' | 'none';
  /** Mount the /data tree. */
  mountsData?: boolean;
  /** Container path for the app's persistent config, mounted from <installDir>/config/<id>. */
  configPath?: string;
  /** Apps with several state dirs list them here instead: [subdir under config/<id>, container path]. */
  stateDirs?: Array<[string, string]>;
  /** Uses /dev/dri when hardware transcoding is on. */
  transcodes?: boolean;
  /** Extra environment, already resolved. */
  env?: (c: BoxConfig) => Record<string, string>;
  /** Extra ports beyond the web UI. */
  extraPorts?: string[];
  /** Run with host networking (Plex: local discovery + "local network" detection). */
  hostNetwork?: boolean;
  /** See the host's processes (pid: host), for a monitor that reports on the whole PC. */
  hostPid?: boolean;
  /** Short note shown on the website and dashboard when manual steps remain. */
  manualSteps?: string;
}

export interface VpnProvider {
  id: string;
  name: string;
  types: Array<'wireguard' | 'openvpn'>;
  /** vpn.env keys the user has to supply, per type. */
  fields: Partial<Record<'wireguard' | 'openvpn', VpnField[]>>;
  help: string;
}

export interface VpnField {
  key: string;
  label: string;
  secret: boolean;
  placeholder?: string;
}
