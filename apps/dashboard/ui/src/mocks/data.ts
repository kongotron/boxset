// Canned data in exactly the contract shapes. Default scenario shows a box with problems
// (VPN down, disk at 91%, an unhealthy Prowlarr, a failed setup step). Add ?scenario=ok to
// the URL once to see a healthy box (remembered for the tab).
import { VPN_PROVIDERS } from '@boxset/catalog';
import type {
  AppStatus,
  BoxEvent,
  CatalogApp,
  Channel,
  Credential,
  Disk,
  SetupStep,
  VpnResponse,
  VpnStatus,
} from '../lib/types';

const host = typeof location !== 'undefined' ? location.hostname : 'localhost';
const url = (port: number) => `http://${host}:${port}`;
const minsAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const GB = 1e9;

export function makeState(ok: boolean) {
  const apps: AppStatus[] = [
    { id: 'jellyfin', name: 'Jellyfin', category: 'media-server', url: url(8096), state: 'running', healthy: true, version: '10.11.2', viaVpn: false, cpuPercent: 3.2, memMB: 412, uptimeSeconds: 5 * 86400 + 3600, warnings: [] },
    { id: 'sonarr', name: 'Sonarr', category: 'core', url: url(8989), state: 'running', healthy: true, version: '4.0.16.2944', viaVpn: false, cpuPercent: 0.8, memMB: 236, uptimeSeconds: 5 * 86400, warnings: [] },
    { id: 'radarr', name: 'Radarr', category: 'core', url: url(7878), state: 'running', healthy: true, version: '6.0.4.10291', viaVpn: false, cpuPercent: 0.6, memMB: 251, uptimeSeconds: 5 * 86400, warnings: ok ? [] : ['Download client qBittorrent is unavailable due to failures'] },
    { id: 'prowlarr', name: 'Prowlarr', category: 'core', url: url(9696), state: ok ? 'running' : 'unhealthy', healthy: ok, version: '2.1.5.5216', viaVpn: true, cpuPercent: 0.4, memMB: 188, uptimeSeconds: 3 * 3600, warnings: ok ? [] : ['Indexers unavailable due to failures for more than 6 hours: 1337x, TorrentGalaxy', 'No connection to the internet. Is the VPN up?'] },
    { id: 'flaresolverr', name: 'FlareSolverr', category: 'core', url: url(8191), state: 'running', healthy: true, version: '3.4.3', viaVpn: true, cpuPercent: 0.1, memMB: 140, uptimeSeconds: 3 * 3600, warnings: [] },
    { id: 'bazarr', name: 'Bazarr', category: 'core', url: url(6767), state: 'running', healthy: true, version: '1.5.3', viaVpn: false, cpuPercent: 0.2, memMB: 160, uptimeSeconds: 5 * 86400, warnings: [] },
    { id: 'qbittorrent', name: 'qBittorrent', category: 'download', url: url(8080), state: ok ? 'running' : 'restarting', healthy: ok ? true : null, version: '5.1.2', viaVpn: true, cpuPercent: ok ? 4.1 : null, memMB: ok ? 520 : null, uptimeSeconds: ok ? 3 * 3600 : null, warnings: [] },
    { id: 'seerr', name: 'Seerr', category: 'requests', url: url(5055), state: 'running', healthy: true, version: '2.7.3', viaVpn: false, cpuPercent: 0.3, memMB: 205, uptimeSeconds: 5 * 86400, warnings: [], manualSteps: 'Sign in with your Jellyfin account once to finish setting it up.' },
    { id: 'lidarr', name: 'Lidarr', category: 'extras', url: url(8686), state: ok ? 'running' : 'stopped', healthy: ok ? true : null, version: '2.13.3.4711', viaVpn: false, cpuPercent: ok ? 0.3 : null, memMB: ok ? 190 : null, uptimeSeconds: ok ? 86400 : null, warnings: [] },
    { id: 'gluetun', name: 'VPN (gluetun)', category: 'system', url: url(8000), state: 'running', healthy: ok, version: '3.40.0', viaVpn: false, cpuPercent: 0.5, memMB: 32, uptimeSeconds: 3 * 3600, warnings: ok ? [] : ['VPN tunnel is down, reconnecting'] },
  ];

  const disk: Disk[] = [
    {
      path: '/data',
      label: 'Media',
      totalBytes: 4000 * GB,
      usedBytes: (ok ? 2410 : 3640) * GB,
      freeBytes: (ok ? 1590 : 360) * GB,
      percent: ok ? 60 : 91,
      breakdown: [
        { name: 'media/tv', bytes: (ok ? 1210 : 1820) * GB },
        { name: 'media/movies', bytes: (ok ? 880 : 1290) * GB },
        { name: 'media/music', bytes: 96 * GB },
        { name: 'torrents', bytes: (ok ? 180 : 384) * GB },
        { name: 'media/books', bytes: 4 * GB },
        { name: 'other', bytes: (ok ? 40 : 46) * GB },
      ],
    },
    { path: '/opt/boxset', label: 'System', totalBytes: 240 * GB, usedBytes: 61 * GB, freeBytes: 179 * GB, percent: 25 },
  ];

  const vpnStatus: VpnStatus = ok
    ? { connected: true, publicIp: '185.65.134.82', country: 'Netherlands', provider: 'mullvad', checkedAt: minsAgo(1) }
    : { connected: false, publicIp: null, country: null, provider: 'mullvad', checkedAt: minsAgo(1) };

  const steps: SetupStep[] = [
    { id: 'qbittorrent.prefs', app: 'qbittorrent', title: 'Apply download preferences', status: 'done', updatedAt: minsAgo(40) },
    { id: 'qbittorrent.categories', app: 'qbittorrent', title: 'Create download categories', status: 'done', updatedAt: minsAgo(40) },
    { id: 'sonarr.auth', app: 'sonarr', title: 'Turn on the login page', status: 'done', updatedAt: minsAgo(39) },
    { id: 'sonarr.root', app: 'sonarr', title: 'Set the TV folder', status: 'done', updatedAt: minsAgo(39) },
    { id: 'sonarr.client', app: 'sonarr', title: 'Connect to qBittorrent', status: 'done', updatedAt: minsAgo(39) },
    { id: 'sonarr.preset', app: 'sonarr', title: 'Import quality and naming settings', status: 'done', updatedAt: minsAgo(38) },
    { id: 'radarr.auth', app: 'radarr', title: 'Turn on the login page', status: 'done', updatedAt: minsAgo(38) },
    { id: 'radarr.root', app: 'radarr', title: 'Set the films folder', status: 'done', updatedAt: minsAgo(38) },
    { id: 'radarr.client', app: 'radarr', title: 'Connect to qBittorrent', status: 'done', updatedAt: minsAgo(37) },
    { id: 'radarr.preset', app: 'radarr', title: 'Import quality and naming settings', status: ok ? 'done' : 'running', updatedAt: minsAgo(1) },
    { id: 'prowlarr.flaresolverr', app: 'prowlarr', title: 'Add FlareSolverr', status: 'done', updatedAt: minsAgo(36) },
    { id: 'prowlarr.apps', app: 'prowlarr', title: 'Link Sonarr, Radarr and Lidarr', status: 'done', updatedAt: minsAgo(36) },
    { id: 'prowlarr.indexers', app: 'prowlarr', title: 'Add the recommended indexers', status: ok ? 'done' : 'failed', detail: ok ? undefined : 'Prowlarr could not reach 1337x (timed out after 30 s). This usually means the VPN was down. Retry once the VPN is connected.', updatedAt: minsAgo(35) },
    { id: 'bazarr.connect', app: 'bazarr', title: 'Connect to Sonarr and Radarr', status: 'done', updatedAt: minsAgo(34) },
    { id: 'bazarr.languages', app: 'bazarr', title: 'Set English subtitles as the default', status: 'done', updatedAt: minsAgo(34) },
    { id: 'jellyfin.wizard', app: 'jellyfin', title: 'Finish the Jellyfin start-up wizard', status: 'done', updatedAt: minsAgo(33) },
    { id: 'jellyfin.libraries', app: 'jellyfin', title: 'Create TV, film and music libraries', status: 'done', updatedAt: minsAgo(33) },
    { id: 'lidarr.root', app: 'lidarr', title: 'Set the music folder', status: ok ? 'done' : 'pending', updatedAt: minsAgo(33) },
    { id: 'seerr.signin', app: 'seerr', title: 'Sign in to Seerr', status: ok ? 'done' : 'manual', detail: ok ? undefined : 'Open Seerr, choose "Use your Jellyfin account", and sign in with the Jellyfin username and password from the Passwords list below. Then add Sonarr and Radarr under Settings > Services (the URLs and API keys are filled in for you).', updatedAt: minsAgo(32) },
  ];

  const sev: BoxEvent['severity'][] = ['info', 'warning', 'error'];
  const titles = [
    ['Disk is 91% full', 'media'],
    ['VPN disconnected', 'gluetun'],
    ['Prowlarr indexers failing', 'prowlarr'],
    ['qBittorrent restarted', 'qbittorrent'],
    ['Lidarr stopped', 'lidarr'],
    ['Sonarr updated to 4.0.16', 'sonarr'],
    ['Setup step failed: Add the recommended indexers', 'prowlarr'],
    ['VPN reconnected, routed apps recreated', 'gluetun'],
  ] as const;
  const events: BoxEvent[] = [];
  for (let i = 0; i < 120; i++) {
    const [title, app] = titles[i % titles.length];
    const severity = i < 3 ? (['error', 'error', 'warning'] as const)[i] : sev[(i * 7) % 3];
    events.push({
      id: 1000 - i,
      at: minsAgo(i * 47 + 3),
      severity: ok && i < 3 ? 'info' : severity,
      app: app === 'media' ? null : app,
      title: ok && i < 3 ? 'Everything checked out' : title,
      detail: i % 3 === 0 ? 'Checked at the usual 60 second poll. boxset will tell you again if it is still happening in 6 hours.' : undefined,
      resolvedAt: i < 3 && !ok ? null : minsAgo(i * 47),
    });
  }

  const vpn: VpnResponse = {
    config: {
      provider: 'mullvad',
      type: 'wireguard',
      countries: 'Netherlands,Sweden',
      fields: { WIREGUARD_PRIVATE_KEY: { set: true }, WIREGUARD_ADDRESSES: { set: true } },
    },
    status: vpnStatus,
    providers: VPN_PROVIDERS,
  };

  const channels: Channel[] = [
    { id: 'ch-telegram', type: 'telegram', enabled: true, name: 'My phone', settings: { botToken: '', chatId: '58210473' }, secretSet: true, minSeverity: 'warning' },
    { id: 'ch-ntfy', type: 'ntfy', enabled: false, name: 'ntfy', settings: { server: 'https://ntfy.sh', topic: 'boxset-den-4821' }, minSeverity: 'error' },
  ];

  const credentials: Credential[] = [
    { app: 'Sonarr', url: url(8989), username: 'admin', password: 'tidy-otter-58-lamp' },
    { app: 'Radarr', url: url(7878), username: 'admin', password: 'quiet-heron-12-dune' },
    { app: 'Prowlarr', url: url(9696), username: 'admin', password: 'brave-lemon-71-moss' },
    { app: 'qBittorrent', url: url(8080), username: 'admin', password: 'sunny-cable-09-fern' },
    { app: 'Jellyfin', url: url(8096), username: 'admin', password: 'plain-kettle-33-reef' },
    { app: 'Lidarr', url: url(8686), username: 'admin', password: 'mellow-river-46-oak' },
  ];

  const catalog: CatalogApp[] = [
    { id: 'sonarr', name: 'Sonarr', category: 'core', description: 'Finds, downloads and renames TV series as episodes air.', requires: ['prowlarr', 'qbittorrent'], default: true },
    { id: 'radarr', name: 'Radarr', category: 'core', description: 'The same for films.', requires: ['prowlarr', 'qbittorrent'], default: true },
    { id: 'prowlarr', name: 'Prowlarr', category: 'core', description: 'Manages indexers once and syncs them to every other app.', default: true },
    { id: 'flaresolverr', name: 'FlareSolverr', category: 'core', description: 'Gets Prowlarr past Cloudflare checks on some indexers.', requires: ['prowlarr'], default: true },
    { id: 'bazarr', name: 'Bazarr', category: 'core', description: 'Fetches subtitles for everything Sonarr and Radarr grab.', requires: ['sonarr'] },
    { id: 'qbittorrent', name: 'qBittorrent', category: 'download', description: 'Downloads torrents, always through the VPN.', default: true },
    { id: 'plex', name: 'Plex', category: 'media-server', description: 'Polished media server with apps on every TV. Needs a free Plex account.', exclusiveGroup: 'media-server', manualSteps: 'Sign in to Plex once to claim the server.' },
    { id: 'jellyfin', name: 'Jellyfin', category: 'media-server', description: 'Free and open media server. No account needed.', exclusiveGroup: 'media-server' },
    { id: 'seerr', name: 'Seerr', category: 'requests', description: 'A friendly page where people ask for films and shows.', requires: ['sonarr', 'radarr'] },
    { id: 'tautulli', name: 'Tautulli', category: 'requests', description: 'Stats about who watched what on Plex.', requires: ['plex'] },
    { id: 'lidarr', name: 'Lidarr', category: 'extras', description: 'Sonarr for music albums.', requires: ['prowlarr', 'qbittorrent'] },
    { id: 'lazylibrarian', name: 'LazyLibrarian', category: 'extras', description: 'Ebooks and audiobooks.', requires: ['prowlarr', 'qbittorrent'] },
    { id: 'mylar3', name: 'Mylar3', category: 'extras', description: 'Comics.', requires: ['prowlarr', 'qbittorrent'] },
    { id: 'metube', name: 'MeTube', category: 'extras', description: 'Save YouTube videos to the media folder.' },
    { id: 'tdarr', name: 'Tdarr', category: 'extras', description: 'Shrinks or converts video files in the background.' },
  ];

  return { apps, disk, vpn, steps, events, channels, credentials, catalog, rules: { diskPercent: 90, cooldownHours: 6 } };
}

export const LOG_LINES = (name: string) => {
  const now = Date.now();
  const lines: string[] = [];
  const msgs = [
    'Info|RssSyncService|RSS Sync Completed. Reports found: 100, Reports grabbed: 0',
    'Info|DownloadDecisionMaker|Processing 100 releases',
    'Warn|HttpClient|HTTP Error - Res: HTTP/1.1 [GET] https://1337x.to/rss: 522.Origin Connection Time-out',
    'Info|ImportListSyncService|No list items to process',
    'Info|RefreshSeriesService|Updating info for Slow Horses',
    'Info|DiskScanService|Scanning disk for Slow Horses',
    'Error|DownloadClientProvider|qBittorrent is unavailable: Connection refused (10.73.0.2:8080). This line is deliberately long so you can see how wrapping behaves on a narrow phone screen.',
  ];
  for (let i = 0; i < 200; i++) {
    const t = new Date(now - (200 - i) * 17_000).toISOString().replace('T', ' ').slice(0, 19);
    lines.push(`[${t}] ${name} ${msgs[i % msgs.length]}`);
  }
  return lines;
};
