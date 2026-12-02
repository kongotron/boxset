# boxset design

One PC, one script, a complete media setup: download apps, a media server, folders,
permissions, all wired together, with jovi as the dashboard that looks after it.

Decisions (Micheal, 2026-12-01/02):
- Linux only (Ubuntu 22.04/24.04, Debian 12). The user installs the OS, then runs one script.
- Everything comes from this public GitHub repo and public container images. Nothing on our
  own servers is needed to install.
- The script runs ON the PC and asks its questions there, each with a sensible default (the
  media location is auto-detected but can be changed). An answers file allows unattended runs.
- A blank disk can be formatted (ext4) only after the user types the disk's name.
- Our preferences are optional: at the end the script asks whether to import our defaults and
  tweaks, downloads `boxset-preferences.zip` from the latest GitHub release and applies it.
  Presets are settings only, never posters, library data, keys, hosts or personal tags.
- jovi is the dashboard. boxset's own dashboard becomes a headless setup container: it
  starts, wires and connects the apps, then hands jovi each app's URL and key.
- v1 apps: the core arrs, qBittorrent + gluetun, Plex or Jellyfin, Seerr, Tautulli, Lidarr,
  LazyLibrarian, Mylar3, MeTube, Tdarr, plus Unpackerr, Recyclarr, qbit_manage,
  plex-auto-languages, Kometa, Wizarr, Audiobookshelf, Kavita, Pinchflat.

## Pieces

```
install.sh         the one-shot installer (to be written): preflight, questions, Docker, folders,
                   compose up, optional preferences import
packages/catalog   shared TS: app definitions, VPN providers, BoxConfig, compose generator
presets/           boxset-default/*.json built from the reference stack (scripts/build-presets.mjs);
                   released as boxset-preferences.zip
apps/dashboard     becoming the headless setup container: `boxset prepare` CLI + wiring
scripts/vm-test.sh throwaway libvirt test VMs (fresh OS + blank media disk, snapshot reset)
```

## Flow

1. **Install script** (`curl -fsSL https://raw.githubusercontent.com/kongotron/boxset/main/install.sh | sudo bash`):
   preflight and hardware check, questions with defaults (apps, Plex or Jellyfin, media
   location, timezone, VPN, admin password), installs Docker, creates the media user and
   folders, writes `boxset.json`, `.env`, `vpn.env` (600), runs `boxset prepare` in the setup
   image, then `docker compose up -d`.
2. **`boxset prepare`** (setup image, one-off container, root): writes `compose.yaml`
   from boxset.json, creates `/data` folders + `config/<app>` dirs owned by PUID:PGID,
   pre-seeds app config that must exist before first start (API keys, qBittorrent WebUI
   password + subnet whitelist), generates per-app passwords. Idempotent; never overwrites
   app config that already exists.
3. **Wiring**: connects the apps (below) and hands jovi the URLs and keys.
4. **Preferences (optional)**: the last question. Downloads the release zip and applies it:
   files for apps that keep settings in files, the API for the arrs (their settings live in
   their database).

## Host layout

```
/opt/boxset/                 (installDir; mounted at the SAME path in the dashboard)
  boxset.json  compose.yaml  .env  vpn.env
  config/<app>/              each app's /config
  config/dashboard/          auth.json, secrets.json, state.json (wiring + notification settings), events.db
/srv/media/  -> /data        (dataDir; ONE mount so hardlinks work)
  torrents/{tv,movies,music,books,comics,incomplete}
  media/{tv,movies,music,books,audiobooks,comics,youtube}
```

Network `boxset` 10.73.0.0/24 with fixed IPs (catalog `ip`). VPN-routed apps use
`network_mode: service:gluetun` and are reached at gluetun's IP (10.73.0.2) because gluetun's
DNS cannot resolve Docker names. Plex uses host networking, reached via
`host.docker.internal`. Use `internalUrl(config, id)` from the catalog, never hard-code.

## Wiring (idempotent steps, each with status pending/running/done/failed/manual)

Read API keys from each app's config on disk (catalog `api.keyFrom`/`keyPath`), wait for
health, then:

- **Sonarr/Radarr/Lidarr**: set Forms auth (username `admin`, password from secrets.json,
  `DisabledForLocalAddresses`), root folder `/data/media/<x>`, qBittorrent download client
  (`internalUrl`, category = folder name, e.g. `tv`), import preset: quality definitions,
  custom formats (match by name), quality profiles (map `formatItems[].name` to new CF ids),
  naming, media management, delay profile, tags, release profiles.
- **Prowlarr**: FlareSolverr indexer proxy tagged `flaresolverr`; apps (Sonarr, Radarr,
  Lidarr, LazyLibrarian, Mylar3) with fullSync; preset indexers from `/indexer/schema` by
  `definitionName`, tagged flaresolverr when `needsFlareSolverr`.
- **qBittorrent**: preferences from preset, categories with save paths.
- **Bazarr**: Sonarr/Radarr connection, English language profile as default, providers,
  subsync settings.
- **Jellyfin**: complete startup wizard, create libraries per media folder.
- **Plex / Seerr / Tautulli**: `manual` steps with instructions (need the user's account).
- **LazyLibrarian / Mylar3**: enable API, set folders and qBittorrent.

A failed step does not block others that do not depend on it. Retry button per step.

## Monitoring + notifications (moving to jovi)

Poll every 60 s: container state (`restarting`, exited, unhealthy), each app's health path,
*arr `/api/vX/health` warnings, disk usage of `/data` and the install dir's filesystem,
gluetun `/v1/vpn/status` and `/v1/publicip/ip`, qBittorrent stalled/errored torrents.

**VPN watchdog**: when gluetun's container id or start time changes, recreate every
`boxset.vpn=true` container (`docker compose up -d --force-recreate <ids>`). Stops the
"Prowlarr/qBit lose network after gluetun restarts" failure seen on the reference stack.

Events go to an `events` table (SQLite) and, by severity, to channels the user configured:
Telegram (bot token + chat id), Discord webhook, ntfy (server + topic). One notification per
problem per cooldown (default 6 h), plus a "resolved" message.

## Dashboard API (being replaced by jovi; kept for reference)

Auth: single password, session cookie (`boxset_session`, httpOnly, SameSite=Lax). Everything
except `/api/auth/*` and `/api/health` returns 401 without it.

```
POST /api/auth/login        {password} -> {ok:true} | 401
POST /api/auth/logout
GET  /api/auth/me           -> {authed:boolean}
GET  /api/health            -> {ok:true, version}

GET  /api/overview          -> {
       apps: AppStatus[], disk: Disk[], vpn: VpnStatus|null,
       setup: {done:number,total:number,failed:number}, events: Event[] (latest 10),
       rules: {diskPercent:number} }
GET  /api/apps              -> AppStatus[]
POST /api/apps/:id/:action  action in start|stop|restart|update -> {ok, message}
GET  /api/apps/:id/logs?lines=200 -> {lines:string[]}
GET  /api/catalog           -> {apps: AppDef-lite[], installed: string[]}   (for add/remove)
       AppDef-lite = {id, name, category, description, homepage, port, default, vpnCapable,
                      requires?, exclusiveGroup?, manualSteps?}
PUT  /api/apps              {apps:string[]} -> {ok, added:[], removed:[]}  regenerate + compose up

GET  /api/disk              -> Disk[]
GET  /api/vpn               -> {config:{provider,type,countries,fields:{key:{set:boolean}}}, status:VpnStatus|null, providers: VpnProvider[]}
PUT  /api/vpn               {provider,type,countries,values:{KEY:value}} -> {ok}  (blank value = keep existing)
POST /api/vpn/test          -> VpnStatus

GET  /api/setup             -> {steps: SetupStep[]}
POST /api/setup/:stepId/retry

GET  /api/notifications     -> {channels: Channel[], rules:{diskPercent:number, cooldownHours:number}}
PUT  /api/notifications     same shape (secrets: blank = keep)
POST /api/notifications/test {channelId} -> {ok, message}
GET  /api/events?limit=50&before=<id> -> Event[]

GET  /api/credentials       -> [{app, url, username, password}]  passwords boxset set itself
```

```ts
AppStatus = { id, name, category, url /* http://<host>:<port> as seen by the browser */,
  state: 'running'|'stopped'|'restarting'|'missing'|'unhealthy',
  healthy: boolean|null, version: string|null, viaVpn: boolean,
  cpuPercent: number|null, memMB: number|null, uptimeSeconds: number|null,
  warnings: string[], manualSteps?: string }
Disk = { path, label /* "Media" | "System" */, totalBytes, usedBytes, freeBytes, percent,
  breakdown?: {name, bytes}[] /* media/tv, media/movies... updated hourly */ }
VpnStatus = { connected: boolean, publicIp: string|null, country: string|null, provider, checkedAt }
SetupStep = { id, app, title, status: 'pending'|'running'|'done'|'failed'|'manual', detail?: string, updatedAt }
Event = { id, at, severity: 'info'|'warning'|'error', app: string|null, title, detail?, resolvedAt?: string|null }
Channel = { id, type: 'telegram'|'discord'|'ntfy', enabled, name,
  settings: Record<string,string>, minSeverity, secretSet: boolean }
```

Contract details settled while building the UI and server:

1. Channel settings keys: telegram `{botToken, chatId}`, discord `{webhookUrl}`, ntfy
   `{server, topic, token?}`. Secrets (`botToken`, `webhookUrl`, ntfy `token`) always come
   back as `''`; `secretSet` on the channel says one is stored. A blank secret on PUT keeps
   the stored value.
2. New channel ids are made by the client (`crypto.randomUUID()`); an unknown id on PUT is a
   new channel. A missing id gets one from the server.
3. `/api/catalog` app fields as listed above; optional ones are omitted, never null.
4. Every non-2xx response body is JSON with `message` (or `error` for 401/404); show it.
5. `POST /api/notifications/test` returns `{ok, message}`.
6. `/api/apps` and `overview.apps` include `gluetun` (category `system`) when the VPN is on.
7. Every non-`/api` GET serves `ui/dist`, falling back to `index.html` (SPA routing).
8. `overview.rules.diskPercent` is the user's disk warning threshold (default 90).
9. In the setup progress, `manual` steps count towards `done`.

The UI's browser URL for an app is `http://<window.location.hostname>:<port>`.

## Not in v1

Windows, remote access/reverse proxy, Usenet, multiple disks/mergerfs, port forwarding
automation for qBittorrent, automatic updates (manual "update" button only).
