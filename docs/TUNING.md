# Tuning backlog

From a read-only comparison (2026-12-03) of the reference stack against a fresh boxset install
with every app and the preferences imported. "Always" = set on every install; "prefs" = part
of the optional preferences zip.

## Broken or risky on a fresh install (fix first)

- [x] **qbit_manage does nothing**: no `commands:` section. Add commands (tag_update,
      rem_unregistered, tag_tracker_error, rem_orphaned), `skip_qb_version_check`,
      `tracker: other`, recycle bin and orphan cleanup after 7 days, orphan min age 1440 min,
      excludes for `*.!qB`, `*_unpackerred`, `.RecycleBin/**`, `orphaned_data/**`; mount
      qBittorrent's BT_backup read-only. (always)
- [x] **Mylar3 never searches**: seed `[Torrents] enable_torrent_search = True`,
      `[Torznab] enable_torznab = True`. (always)
- [x] **Tautulli has a hidden login** (user `tautulli`, password only in its logs): seed
      config.ini before first start with the admin login and `first_run_complete`. (always)
- [x] **Prowlarr minimum seeders 1** on every synced indexer: set the app profile to 5. (always)
- [ ] **Tdarr**: worker limits all 0, login on with no user: set `seededApiKey`/`apiKey`,
      1 transcode CPU worker. (always) Done: cpus 2, render group, no auto-update.
- [x] **Audiobookshelf runs as root**: run as PUID:PGID. (always)
- [x] **qBittorrent preset stops torrents at ratio 0** (the reference stack does not seed).
      Decided 2026-12-03: keep it. It is in the optional preferences only; declining them
      leaves qBittorrent's own default (keep seeding).
- [x] `RENDER_GID` is written but unused: `group_add` for non-linuxserver images (Tdarr).

## First-run screens boxset should complete (same admin login everywhere)

- [x] Audiobookshelf: `POST /init`, then Audiobooks and Podcasts libraries (wiring/readers.ts).
- [x] Kavita: `POST /api/account/register`, then Comics and Books libraries with folder watching.
      Kavita 0.9 requires `metadataProvider` (no "none": 4 for comics, 2 for books).
- [ ] Wizarr: `/setup/` form (CSRF), then connect the media server.
- [ ] Tdarr: admin via seeded API key.
- [x] Pinchflat: basic-auth login via env; the installer makes a "Media center (Plex, Jellyfin)"
      media profile through `pinchflat rpc` when it has none.
- [ ] Seerr: needs a Plex (or Jellyfin) sign-in, see below.

## Plex sign-in during install (unlocks most of the rest)

Built and tested with a real Plex account on the VM 2026-12-04: `plex_sign_in` (PIN link, polls up to 10 min,
Enter skips; answers `plexSignIn`), claims the server (PLEX_CLAIM before first start, or
/myplex/claim when already running), then `plex-setup` (libraries + scan prefs), `<arr>-plex`
(Plex connection), `seerr-setup` (Plex admin, Plex + libraries, Sonarr/Radarr, initialize),
`seerr-preferences` (preset profiles, minimumAvailability announced), and `tautulli_link_plex`
(config.ini while stopped). One token: once linked, PLEX_TOKEN becomes the server's own
PlexOnlineToken, which local Plex, the apps and plex.tv (so Seerr's /auth/plex) all accept; a
freshly issued sign-in token is 401 on the server until it refreshes. Seerr validates query
strings (no Overseerr-style ?sync/?enable): POST /settings/plex/library/sync, then PUT each library.
Still to do with the token: Wizarr, Kometa, Plex prefs (LAN without
login, transcoder).

Decided 2026-12-03: do it. Replace the claim-code prompt with Plex's PIN sign-in: show a link, the owner signs in,
the installer receives a token and claims the server. With the token boxset can:
create the TV and Movies libraries, set server preferences, add "Update Plex" connections
to Sonarr/Radarr, set up Tautulli, Seerr (first admin + Sonarr/Radarr services), Wizarr,
Kometa and Plex Auto Languages.

Plex preferences (always): library updates on file change, scheduled scans every 12 h,
low-priority scanner, refresh libraries task, transcoder temp dir. (prefs): prefer speed
when converting, hardware device, LAN without login.

## Preferences zip additions

- [ ] Tdarr "Audio levelling (recipe D)" flow + on-demand library (exportable as JSON).
- [ ] Kometa collections and overlays (needs the owner's own TMDb key).
- [ ] Seerr: default profiles, `minimumAvailability: announced`, streaming region from time zone.
- [x] Pinchflat media profile: done in the installer (always), see above.
- [x] Recyclarr `custom_formats` block (prefs): `recyclarr.json` (TRaSH ids from our own
      Recyclarr) scored -10000 in every profile. Recyclarr adopts the formats the preset made
      ("already existed ... replaced", unchanged), tested 2026-12-04.
- [x] Day-first dates (all but the US) for Sonarr/Radarr/Lidarr and Radarr film ratings from the
      time zone (always: `<app>-regional`).
- [x] Remove the stock arr quality profiles that are not in the preset and not in use (prefs);
      the preset itself keeps only the profiles our library uses (Radarr 21 -> 8, Sonarr 8 -> 7).
      Lidarr root folder now defaults to the preset's Standard profiles.
- [x] qBittorrent: automatic management on category/path change and incomplete folder (always);
      slow torrents not counted, 2 checking at once, programs (*.exe etc.) never downloaded (prefs).
- [x] LazyLibrarian Torznab minimum seeders 5 (comes from Prowlarr's app profile).

## With the VPN (paused)

- [ ] Port forwarding for Proton/PIA (`VPN_PORT_FORWARDING` + push the port into qBittorrent),
      bind qBittorrent to tun0, UPnP off, `BLOCK_MALICIOUS=off`.

## Checked and already matching

Arr quality, formats, profiles, naming, media management, RSS, retention, completed download
handling, backups, Prowlarr app sync; Bazarr providers, scores, subsync, language profile;
FlareSolverr; MeTube; Plex Auto Languages env; Unpackerr.

## Notes

- qbit_manage: a `commands:` section in config.yml overrides the QBT_* env (its log says
  so), which is why dry_run lives in the file. Dry run is confirmed in the config, not yet
  watched acting on real torrents.
- Tautulli: seed `http_hashed_password = 0` with a plain password; its config upgrade
  hashes it on first start. Without that flag it assumes a hash and no login ever matches.

## Tested end to end 2026-12-04 (VM, qBittorrent set to add torrents stopped)

- LazyLibrarian: book found through Prowlarr, sent to qBittorrent (`books`), a test epub imported
  to `media/books/Author/Title/`. Audiobook search took a 23 MB ebook pack until
  `reject_minaudio = 50` (MB) and the reject word lists were seeded (always).
- Kavita and Audiobookshelf: set up by the installer; a test comic and the imported book show up.
- Lidarr: searches reach the indexers with music categories; qBittorrent test passes.
- MeTube: downloads to `media/youtube`, owned by the box user.
- Mylar3: indexers and qBittorrent in place, 139 comic results for a test query through Prowlarr;
  adding a series needs the owner's own ComicVine key (still a to-do). Mylar tweaks from our own
  stack seeded (always): ignore junk words, ignore cover-only releases, want upcoming issues.

## Found testing on spud 2026-12-04 (fixed in boxset, and on spud)

- **Kavita never scans a library with an empty folder** (it assumes an unplugged disk). spud's
  Kavita had never completed a scan. Boxset now puts a hidden `.keep` in every media folder.
- **Mylar cannot tell when a torrent finishes**: it only imports from a watched folder. Boxset
  seeds `enable_check_folder` on `/data/torrents/comics` with `file_opts = hardlink` (keeps seeding).
- **LazyLibrarian imported a book a third of the way through downloading** because qBittorrent wrote
  unfinished files into the category folder. Boxset now always keeps unfinished downloads in
  `torrents/incomplete` (it used to be in the optional preferences only).

## Comics end to end 2026-12-04 (VM, with a ComicVine key)

Mylar: Saga (2012) found on ComicVine and added (72 issues, all Skipped, folder made); queueing #1
searched Prowlarr and sent a release to qBittorrent (category comics); a finished file in
torrents/comics was imported by the folder monitor in under a minute (hard link, status
Downloaded) and not re-processed on the next scan. **Kavita only noticed new files once its
server-wide `enableFolderWatching` was on** (off by default; the per-library flag alone does
nothing); boxset now switches it on, and it was switched on for our own Kavita too.
