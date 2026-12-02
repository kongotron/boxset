# boxset

Turn one Linux PC into a complete media box with one script: download apps, a media server,
your media folders and permissions, all set up and wired together.

> **Status: work in progress.** The installer checks the PC, asks its questions, sets up the
> media disk and saves the settings. Installing Docker and the apps comes next. To see what
> it would do on your PC without changing anything:
>
> ```bash
> curl -fsSL https://raw.githubusercontent.com/kongotron/boxset/main/install.sh | sudo bash -s -- --dry-run
> ```

## What it will do

1. You install Ubuntu (22.04 or 24.04) or Debian 12 on a PC or laptop.
2. You run one command:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/kongotron/boxset/main/install.sh | sudo bash
   ```

3. It checks your hardware, finds the best disk for your media (you can pick another), asks a
   few questions with sensible defaults, installs Docker and the apps, and connects them.
4. At the end it asks whether you want to import a set of tried-and-tested preferences:
   quality profiles, naming, subtitle languages, download settings and more.

## Apps

Sonarr, Radarr, Lidarr, Prowlarr, FlareSolverr, Bazarr, qBittorrent behind a VPN (gluetun),
Plex or Jellyfin, Seerr, Tautulli, LazyLibrarian, Mylar3, MeTube, Tdarr, Unpackerr,
Recyclarr, qbit_manage, plex-auto-languages, Kometa, Wizarr, Audiobookshelf, Kavita and
Pinchflat. You choose which ones you want.

## Hardware

| | Minimum | Recommended |
|---|---|---|
| CPU | 4-core x86-64, about 2017 or newer | Intel 8th gen or newer with built-in graphics |
| Memory | 8 GB | 16 GB |
| System disk | 64 GB SSD | 250 GB SSD |
| Media disk | 1 TB | 4 TB or more, formatted ext4 |
| Network | Wired | Gigabit wired |

Built-in Intel graphics lets Plex (with Plex Pass) or Jellyfin convert video while you watch,
including 4K. Without it, plan on playback without conversion. Downloads and the media library
must be on the same disk so files are not stored twice.

## Development

See [DESIGN.md](DESIGN.md) and [docs/answers.md](docs/answers.md) for unattended installs.
`npm ci && npm test` runs the tests (needs bash and jq); `npm run embed` refreshes the app list
inside install.sh after catalog changes; `scripts/vm-test.sh` makes
throwaway test VMs (fresh OS plus a blank media disk) on a libvirt host.
